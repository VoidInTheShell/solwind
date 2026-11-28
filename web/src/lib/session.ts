// 微信账号连接状态（前端视角）。真实环境由 agent-wechat 的 account.connection / account.updated /
// login.progress 事件驱动；MVP 用“示例数据 → 模拟场景”菜单触发。
import * as React from "react";

export type LoginStep = "awaiting_scan" | "awaiting_approval" | "expired";

/** 退出原因。auth_required 对应上游 account 事件里的 auth_required（带 source 与 serviceCode）。 */
export type SignOutReason = "auth_required" | "panel_logout" | "external_logout";

export const REASON: Record<SignOutReason, { title: string; summary: string; causes?: string[] }> = {
  auth_required: {
    title: "微信要求重新登录",
    summary: "微信服务器拒绝了当前会话，agent-wechat 已在本地退出并停止自动重连。",
    causes: ["在手机微信“设置 → 设备”里移除了这台设备", "同一个微信号在别的电脑或平板上登录，把这里挤下线", "长时间离线后登录凭证失效", "微信安全策略要求重新验证"],
  },
  panel_logout: { title: "在管理面板中退出了登录", summary: "有人在管理面板里点了退出登录。自动登录已关闭，扫码后恢复。" },
  external_logout: { title: "在其他地方执行了退出", summary: "通过 agent-wechat 命令行（wx auth logout）或其他客户端退出了登录。" },
};

export type Session =
  | { kind: "online"; firstLoginDone?: boolean }
  | { kind: "first_run"; step: LoginStep }
  | { kind: "signed_out"; reason: SignOutReason; at: string; source?: string; serviceCode?: number; by?: string; step: LoginStep }
  | { kind: "disconnected"; at: string }
  | { kind: "reconnecting"; since: string; attempt: number; nextRetrySec: number };

let state: Session = { kind: "online" };
const subs = new Set<() => void>();
export const getSession = () => state;
export function setSession(next: Session) {
  state = next;
  subs.forEach((f) => f());
}
export function useSession() {
  return React.useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => state,
  );
}

/**
 * 内置 daemon（agent-wechat 进程）状态，与账号会话是两层：daemon 不可用时账号状态未知。
 * 真实环境由 solwind 的进程监管 + GET /health 驱动。
 */
export type Daemon =
  | { kind: "ready" }
  | { kind: "starting" }
  | { kind: "restarting"; at: string; exitCode: number; attempt: number; maxAttempts: number; nextRetrySec: number }
  | { kind: "stopped"; at: string; exitCode: number; attempts: number };

let daemon: Daemon = { kind: "ready" };
const dsubs = new Set<() => void>();
export const getDaemon = () => daemon;
export function setDaemon(next: Daemon) {
  daemon = next;
  dsubs.forEach((f) => f());
}
export function useDaemon() {
  return React.useSyncExternalStore(
    (f) => (dsubs.add(f), () => dsubs.delete(f)),
    () => daemon,
  );
}
export const daemonUp = (d: Daemon) => d.kind === "ready";

const now = () => new Date().toISOString();

/** 演示场景 */
export const SCENARIOS: { id: string; label: string; group: "账号" | "登录过程" | "内置 daemon"; run: () => void }[] = [
  { id: "online", label: "在线（正常）", group: "账号", run: () => (setDaemon({ kind: "ready" }), setSession({ kind: "online" })) },
  { id: "first", label: "首次安装，从未登录", group: "账号", run: () => setSession({ kind: "first_run", step: "awaiting_scan" }) },
  { id: "kicked", label: "被微信要求重新登录", group: "账号", run: () => setSession({ kind: "signed_out", reason: "auth_required", at: now(), source: "heartbeat", serviceCode: -13, step: "awaiting_scan" }) },
  { id: "external", label: "在命令行里被退出", group: "账号", run: () => setSession({ kind: "signed_out", reason: "external_logout", at: now(), step: "awaiting_scan" }) },
  { id: "disconnected", label: "手动断开连接", group: "账号", run: () => setSession({ kind: "disconnected", at: now() }) },
  { id: "reconnecting", label: "网络中断，自动重连中", group: "账号", run: () => setSession({ kind: "reconnecting", since: now(), attempt: 3, nextRetrySec: 8 }) },
  { id: "scanned", label: "手机已扫码", group: "登录过程", run: () => advance("awaiting_approval") },
  { id: "approved", label: "手机已确认登录", group: "登录过程", run: () => finishLogin() },
  { id: "expired", label: "二维码过期", group: "登录过程", run: () => advance("expired") },
  { id: "d-ready", label: "运行中（正常）", group: "内置 daemon", run: () => setDaemon({ kind: "ready" }) },
  { id: "d-restart", label: "进程退出，自动重启中", group: "内置 daemon", run: () => setDaemon({ kind: "restarting", at: now(), exitCode: 137, attempt: 2, maxAttempts: 5, nextRetrySec: 6 }) },
  { id: "d-stopped", label: "多次重启失败，已停止", group: "内置 daemon", run: () => setDaemon({ kind: "stopped", at: now(), exitCode: 1, attempts: 5 }) },
];

export function advance(step: LoginStep) {
  const s = getSession();
  if (s.kind === "first_run" || s.kind === "signed_out") setSession({ ...s, step });
}
export function finishLogin() {
  const s = getSession();
  setSession({ kind: "online", firstLoginDone: s.kind === "first_run" });
}
export const isLoggingIn = (s: Session) => s.kind === "first_run" || s.kind === "signed_out";
