// 微信账号、内置 daemon、端点和指标的实时状态：GET /api/state/stream 的 ready 快照 + 增量事件。
// 状态完全由后端事件决定，界面不提供手动切换。daemon 不可用或身份未读出时 session/account 为 null，
// 表示“未知”，不是“已退出”。
import * as React from "react";
import { toast } from "sonner";
import { api, errorText } from "@/lib/api";
import { openStream, type StreamStatus } from "@/lib/sse";
import type { Account, ClientState, Daemon, Endpoint, LoginAttempt, Message, Metrics, Overview, Send, SendStatusResult, Session, SignOutReason } from "@/lib/types";

export type { LoginStep, Session, SignOutReason, Daemon } from "@/lib/types";

export const REASON: Record<SignOutReason, { title: string; summary: string; causes?: string[] }> = {
  auth_required: {
    title: "微信要求重新登录",
    summary: "微信服务器拒绝了当前会话，agent-wechat 已在本地退出并停止自动重连。",
    causes: ["在手机微信“设置 → 设备”里移除了这台设备", "同一个微信号在别的电脑或平板上登录，把这里挤下线", "长时间离线后登录凭证失效", "微信安全策略要求重新验证"],
  },
  panel_logout: { title: "在管理面板中退出了登录", summary: "有人在管理面板里点了退出登录。自动登录已关闭，扫码后恢复。" },
  external_logout: { title: "在其他地方执行了退出", summary: "通过 agent-wechat 命令行（wx auth logout）或其他客户端退出了登录。" },
};

interface Live {
  overview: Overview | null;
  stream: StreamStatus;
  /** 正在发起扫码登录 */
  loginStarting: boolean;
}
let live: Live = { overview: null, stream: "connecting", loginStarting: false };
const subs = new Set<() => void>();
function set(next: Partial<Live>) {
  live = { ...live, ...next };
  subs.forEach((f) => f());
}
function patchOverview(fn: (o: Overview) => Overview) {
  if (live.overview) set({ overview: fn(live.overview) });
}
const patchClient = (fn: (c: ClientState) => ClientState) => patchOverview((o) => ({ ...o, client: fn(o.client) }));

export function useLive() {
  return React.useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => live,
  );
}
export const useOverview = () => useLive().overview;
export const useSession = (): Session | null => useLive().overview?.client.session ?? null;
/** 快照到达前按“启动中”处理。 */
export const useDaemon = (): Daemon => useLive().overview?.client.daemon ?? { kind: "starting" };
export const useAccount = (): Account | null => useLive().overview?.client.account ?? null;
export const useLogin = (): LoginAttempt | null => useLive().overview?.client.login ?? null;
export const useEndpoints = (): Endpoint[] => useLive().overview?.endpoints ?? [];

/** 后端返回的 ClientState（connect/disconnect/login/cancel…）立即并入。 */
export const applyClient = (c: ClientState) => {
  if (c.session?.kind === "online") autoTried = false;
  patchClient(() => c);
};
export const applyLogin = (l: LoginAttempt | null) => patchClient((c) => ({ ...c, login: l }));
export const applyEndpoint = (e: Endpoint) =>
  patchOverview((o) => ({ ...o, endpoints: o.endpoints.some((x) => x.id === e.id) ? o.endpoints.map((x) => (x.id === e.id ? e : x)) : [...o.endpoints, e] }));
/**
 * 端点增删改接口返回的 DTO 不带运行时快照（state/clients/outbox/stats 是默认值），
 * 只并入配置字段；运行时字段以状态流为准。
 */
export const applyEndpointConfig = (e: Endpoint) =>
  patchOverview((o) => {
    const cur = o.endpoints.find((x) => x.id === e.id);
    if (!cur) return { ...o, endpoints: [...o.endpoints, e] };
    const merged: Endpoint = { ...e, state: e.enabled === cur.enabled ? cur.state : e.state, clients: cur.clients, outbox: { ...e.outbox, pending: cur.outbox.pending, bytes: cur.outbox.bytes }, stats: cur.stats, backend: cur.backend };
    return { ...o, endpoints: o.endpoints.map((x) => (x.id === e.id ? merged : x)) };
  });
export const removeEndpoint = (id: string) => patchOverview((o) => ({ ...o, endpoints: o.endpoints.filter((x) => x.id !== id) }));

// —— 消息推送（状态流的 message 事件） ——
// 消息页订阅新记录/更新的消息；ready（含重连后）通知它重取最新一页，断线期间漏掉的不靠推送补。
const messageSubs = new Set<(m: Message) => void>();
const readySubs = new Set<() => void>();
export function onStreamMessage(fn: (m: Message) => void) {
  messageSubs.add(fn);
  return () => void messageSubs.delete(fn);
}
// —— 发送状态推送（状态流的 send-status 事件，调试页的发送跟踪用） ——
const sendStatusSubs = new Set<(s: SendStatusResult) => void>();
export function onSendStatus(fn: (s: SendStatusResult) => void) {
  sendStatusSubs.add(fn);
  return () => void sendStatusSubs.delete(fn);
}
export function onStreamReady(fn: () => void) {
  readySubs.add(fn);
  return () => void readySubs.delete(fn);
}

let starting: Promise<void> | null = null;
let autoTried = false;
let stop: (() => void) | null = null;
export function startLive() {
  if (stop) return;
  stop = openStream(
    () => "/api/state/stream",
    {
      ready: (d) => {
        if ((d as Overview).client.session?.kind === "online") autoTried = false;
        set({ overview: d as Overview });
        readySubs.forEach((f) => f());
      },
      message: (d) => messageSubs.forEach((f) => f(d as Message)),
      "send-status": (d) => sendStatusSubs.forEach((f) => f(d as SendStatusResult)),
      session: (d) => {
        if ((d as Session | null)?.kind === "online") autoTried = false;
        patchClient((c) => ({ ...c, session: d as Session | null }));
      },
      daemon: (d) => patchClient((c) => ({ ...c, daemon: d as Daemon })),
      account: (d) => patchClient((c) => ({ ...c, account: d as Account | null })),
      login: (d) => patchClient((c) => ({ ...c, login: d as LoginAttempt | null })),
      endpoint: (d) => applyEndpoint(d as Endpoint),
      metrics: (d) => patchOverview((o) => ({ ...o, metrics: d as Metrics })),
      send: (d) => {
        const s = d as Send;
        patchOverview((o) => {
          const rest = o.needsReview.filter((x) => x.id !== s.id);
          return { ...o, needsReview: s.state === "needs_review" ? [s, ...rest] : rest };
        });
      },
    },
    (stream) => set({ stream }),
  );
}
export function stopLive() {
  stop?.();
  stop = null;
  set({ overview: null, stream: "connecting", loginStarting: false });
}

/** daemon 可用且身份已读出才算“状态已知”。 */
export const daemonUp = (d: Daemon) => d.kind === "ready";
export const isLoggingIn = (s: Session | null) => s?.kind === "first_run" || s?.kind === "signed_out";

// —— 扫码登录 ——


/** 需要显示二维码而还没有登录尝试时，自动发起一次（首次安装直接出二维码）。失败不自动重试。 */
export function ensureLogin(auto = true): Promise<void> {
  if (starting) return starting;
  if (live.overview?.client.login || (auto && autoTried)) return Promise.resolve();
  autoTried = true;
  set({ loginStarting: true });
  starting = api
    .post<LoginAttempt>("/api/client/login", {})
    .then(applyLogin, (e) => {
      toast.error("获取二维码失败", { description: errorText(e) });
    })
    .finally(() => {
      starting = null;
      set({ loginStarting: false });
    });
  return starting;
}

// —— 客户端操作（POST /api/client/*，返回 ClientState） ——

const FAIL: Record<string, string> = {
  connect: "重新连接失败",
  disconnect: "断开失败",
  logout: "退出登录失败",
  restart: "重启微信客户端失败",
  "skip-to-latest": "跳到最新失败",
};
export async function clientAction(path: "connect" | "disconnect" | "logout" | "restart" | "skip-to-latest", ok?: string, okDetail?: string) {
  try {
    applyClient(await api.post<ClientState>(`/api/client/${path}`));
    if (ok) toast.success(ok, okDetail ? { description: okDetail } : undefined);
    return true;
  } catch (e) {
    toast.error(FAIL[path], { description: errorText(e) });
    return false;
  }
}
export async function refreshLogin(attemptId: string) {
  try {
    applyLogin(await api.post<LoginAttempt>("/api/client/login/refresh", { attemptId }));
  } catch (e) {
    toast.error("刷新二维码失败", { description: errorText(e) });
  }
}
export async function cancelLogin(attemptId: string) {
  try {
    applyClient(await api.post<ClientState>("/api/client/login/cancel", { attemptId }));
  } catch (e) {
    toast.error("取消登录失败", { description: errorText(e) });
  }
}
/** 二维码图片加载失败（已被新一代替换）时重新读取客户端状态。 */
export async function reloadClient() {
  try {
    applyClient(await api.get<ClientState>("/api/client"));
  } catch {
    /* 下一次状态事件会带来最新状态 */
  }
}

/** 按钮里的进行中：记住正在执行的那个按钮。 */
export function useBusy() {
  const [busy, setBusy] = React.useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}
