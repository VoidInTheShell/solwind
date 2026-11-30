// 面板 HTTP 客户端：同源 cookie 鉴权，变更请求带 X-CSRF-Token；错误统一成契约的 PanelError。
// 401 交给 auth 状态处理（跳到面板登录页，登录后回到原路由）。
import * as React from "react";
import type { PanelError, PanelSession } from "@/lib/types";

export class ApiError extends Error {
  status: number;
  code: string;
  wording: string;
  /** 上游自己的说明（如拒绝取消的原因），有就优先显示。 */
  explanation?: string;
  fields?: Record<string, string>;
  constructor(status: number, body: PanelError["error"]) {
    super(body.message || body.wording || body.code);
    this.status = status;
    this.code = body.code;
    this.wording = body.wording || body.code;
    this.explanation = body.message || undefined;
    this.fields = body.fields;
  }
}

/** toast 描述用：接口错误附上上游说明或 wording，再附错误码。 */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const fields = e.fields ? Object.entries(e.fields).map(([k, v]) => `${k}：${v}`).join("；") : "";
    return [e.explanation ?? (e.wording !== e.code ? e.wording : ""), e.code, fields].filter(Boolean).join(" · ");
  }
  return e instanceof Error ? e.message : String(e);
}

// —— 面板会话（管理员 cookie） ——

type Auth = { state: "loading" } | { state: "error"; error: unknown } | { state: "ready"; session: PanelSession };
let auth: Auth = { state: "loading" };
const authSubs = new Set<() => void>();
function setAuth(next: Auth) {
  auth = next;
  authSubs.forEach((f) => f());
}
export function useAuth() {
  return React.useSyncExternalStore(
    (f) => (authSubs.add(f), () => authSubs.delete(f)),
    () => auth,
  );
}
const csrf = () => (auth.state === "ready" ? auth.session.csrfToken : undefined);

export function acceptSession(session: PanelSession) {
  setAuth({ state: "ready", session });
}
/** 会话失效：保留 initialized/managed，回到登录页。 */
function expire() {
  if (auth.state === "ready" && !auth.session.authenticated) return;
  const prev = auth.state === "ready" ? auth.session : { initialized: true, managed: true };
  setAuth({ state: "ready", session: { initialized: prev.initialized, managed: prev.managed, authenticated: false } });
}

/** SSE 断开后确认会话是否还在；失效就回到登录页。返回是否仍已登录。 */
export async function checkSession(): Promise<boolean> {
  try {
    const s = await request<PanelSession>("GET", "/api/session");
    if (!s.authenticated) expire();
    return s.authenticated;
  } catch {
    return true; // 网络问题：保持现状，继续重连
  }
}

export async function loadSession() {
  setAuth({ state: "loading" });
  try {
    acceptSession(await request<PanelSession>("GET", "/api/session"));
  } catch (e) {
    setAuth({ state: "error", error: e });
  }
}

// —— 请求 ——

async function request<T>(method: string, path: string, body?: unknown, raw?: BodyInit): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET") {
    const token = csrf();
    if (token) headers["X-CSRF-Token"] = token;
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(path, { method, headers, credentials: "same-origin", body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  } catch (e) {
    throw new ApiError(0, { code: "network_error", wording: `无法连接管理面板：${e instanceof Error ? e.message : String(e)}` });
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 响应按错误码处理 */
  }
  if (!res.ok) {
    const err = data && typeof data === "object" && "error" in data ? (data as PanelError).error : { code: `http_${res.status}`, wording: `HTTP ${res.status}` };
    if (res.status === 401 && !path.startsWith("/api/session/")) expire();
    throw new ApiError(res.status, err);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, query?: Record<string, string | number | undefined>) => {
    const q = query ? new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])).toString() : "";
    return request<T>("GET", q ? `${path}?${q}` : path);
  },
  post: <T>(path: string, body: unknown = {}) => request<T>("POST", path, body),
  patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body),
  del: <T>(path: string, body: unknown) => request<T>("DELETE", path, body),
  upload: <T>(path: string, form: FormData) => request<T>("POST", path, undefined, form),
};

export async function login(password: string) {
  const s = await request<PanelSession>("POST", "/api/session/login", { password });
  acceptSession(s);
}
export async function bootstrap(bootstrapToken: string, password: string) {
  const s = await request<PanelSession>("POST", "/api/session/bootstrap", { bootstrapToken, password });
  acceptSession(s);
}
export async function logout() {
  try {
    await request("POST", "/api/session/logout", {});
  } finally {
    expire();
  }
}

/** 路径参数按契约百分号编码。 */
export const seg = (v: string) => encodeURIComponent(v);

/**
 * 单张卡片的取数：loading / error / data，加 reload。
 * deps 变化时重新取；失败只影响这张卡片（见规范 §7）。
 */
export function useQuery<T>(load: () => Promise<T>, deps: React.DependencyList) {
  const [state, setState] = React.useState<{ data?: T; error?: unknown; loading: boolean }>({ loading: true });
  const [nonce, setNonce] = React.useState(0);
  React.useEffect(() => {
    let live = true;
    setState((s) => ({ data: s.data, loading: true }));
    load().then(
      (data) => live && setState({ data, loading: false }),
      (error) => live && setState((s) => ({ data: s.data, error, loading: false })),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);
  const reload = React.useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload, setData: (data: T) => setState({ data, loading: false }) };
}
