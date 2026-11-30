/** Panel DTOs follow frozen frontend declaration shapes; no runtime dependency on web/. */
import type { ConfigValues, ConfigKey, ObservableSnapshot } from './config.ts';
import type { ActionName, ActionRequest, ActionResponse, OneBotEvent, SendStatusResult } from './onebot.ts';

export interface Account {
  wxid: string;
  selfId: number;
  nickname: string;
  alias: string;
  /** Unlike mock: unavailable daemon makes account state unknown, never signed_out. */
  state: "online" | "connecting" | "offline" | "signed_out" | "unknown";
  loginState: string | null;
  daemon: {
    version: string;
    serverId: string;
    url: string;
    mode: "managed" | "headless";
    /** Unlike mock: these are absent in headless mode or before process start. */
    pid?: number;
    startedAt?: string;
    restarts24h?: number;
    dataDir?: string;
  };
  scopes: string[];
  /** When this login began: first observed authenticated + online after a signed-out or first-run
   * state. Persisted in store metadata (survives restarts), cleared on logout; "" when not logged in. */
  since: string;
  cursor: { current: string; acked: string; newest: string; retainedFrom: string };
  /** SSE 事件流连接本身（与游标分开：落后 0 但长时间无事件也要能看出来） */
  stream: { state: "connected" | "reconnecting"; connectedAt: string; reconnects24h: number; lastEventAt: string };
  /** Daemon/maintenance pause is separate from account state; requires C's catalog label. */
  pipeline: "running" | "backpressure" | "cursor_expired" | "identity_mismatch" | "paused";
}

/** Panel DTO names differ from config keys; map explicitly at the panel boundary:
 * kind http-server/http-post/ws-server/ws-reverse ↔ endpoints[].type httpServer/httpPost/wsServer/wsClient;
 * role API ↔ Api (Universal/Event unchanged); policy.groupMode denylist ↔ blocklist. */
export type EndpointKind = "http-server" | "http-post" | "ws-server" | "ws-reverse";

export interface Endpoint {
  id: string;
  name: string;
  kind: EndpointKind;
  enabled: boolean;
  target: string;
  backend: string;
  state: string;
  role: "Universal" | "API" | "Event";
  format: "array" | "string";
  reportSelf: boolean;
  heartbeatMs: number;
  /** Only limit is disk usage (endpoints[].outbox.maxMB); no count limit. */
  outbox: { pending: number; bytes: number; limitBytes: number };
  stats: { eventsOut24h: number; actions24h: number; failed24h: number; lastEventAt: string | null };
  clients: number;
  policy: {
    privateChats: boolean;
    groupMode: "all" | "allowlist" | "denylist" | "none";
    /** Native IDs, unlike numeric-looking mock group values. */
    groups: string[];
    mentionOnly: boolean;
    officialAsNotice: boolean;
    outboundScope: "mapped" | "replied";
    actions: { send: boolean; recall: boolean; groupAdmin: boolean; friendRequest: boolean };
    rate: { perChatPerMin: number; globalPerMin: number };
    unsupportedSegment: "reject" | "drop";
    identity: "solwind" | "snowluma" | "napcat";
  };
}

export interface Delivery {
  endpoint: string;
  state: "pending" | "delivered" | "filtered" | "unknown";
  reason?: string;
}

export interface Message {
  id: string;
  num: number;
  at: string;
  kind: string; // M01…
  thread: { id: string; num: number; name: string; kind: string; peer: string };
  sender: { id: string; num: number; name: string; card?: string; role?: string; peer: string } | null;
  direction: "incoming" | "outgoing" | null;
  body: string;
  mentionsSelf?: boolean;
  media?: { kind?: "image" | "voice" | "video" | "file"; url?: string; state: string; size?: string; name?: string; duration?: string };
  link?: { title: string; desc: string; source: string };
  quote?: { name: string; text: string };
  forward?: { title: string; lines: string[] };
  location?: { name: string; address: string; lat: number; lng: number };
  unsupported?: { type: string; app?: string };
  /** Recalled in WeChat. The row keeps the content stored at receive time (body empty when
   * messageLog.includeBody was off or nothing was stored); the panel only marks it. */
  recalled?: boolean;
  /** ISO time of the recall (upstream recalledAt, else when it was observed). */
  recalledAt?: string;
  /** Native ID of who recalled it (the sender, or a group admin). */
  recalledBy?: string;
  deliveries: Delivery[];
  /** Outgoing message sent through solwind: the OneBot endpoint (by its current name) or the
   * panel debug page. Absent for messages sent from the phone or other devices. */
  source?: { kind: "endpoint" | "panel"; endpoint?: string; name: string };
}

export interface Send {
  id: string;
  key: string;
  at: string;
  endpoint: string;
  action: string;
  thread: string;
  summary: string;
  parts: number;
  state: "queued" | "submitting" | "accepted" | "failed" | "needs_review" | "cancelled";
  detail?: string;
}

export interface Chat {
  id: string;
  num: number;
  name: string;
  kind: string;
  peer: string;
  lastMessage?: { at: string; sender?: string; text: string };
  members?: number;
  myRole?: string;
  lastAt: string;
  in24h: number;
  forward: "default" | "on" | "off";
}

export interface LogLine {
  at: string;
  level: "debug" | "info" | "warn" | "error";
  source: "native" | "pipeline" | "endpoint" | "media" | "manager" | "panel-debug";
  text: string;
}

export interface UpstreamStorage {
  fileBytes: number;
  freeBytes: number;
  retiredKeys: number;
  unresolved: Record<string, number>;
  blockedControls: { messageType: number | null; systemKind: string | null; peerKind: string | null; reason: string | null; commands: number; batches: number }[];
  skippedControls: { classification: string | null; messageType: number | null; peerKind: string | null; reason: string | null; commands: number; batches: number }[];
  tables: { name: string; rows: number; bytes: number }[];
  checkedAt: string;
}

export interface EndpointLog {
  at: string;
  kind: "event" | "action" | "conn";
  name: string;
  summary: string;
  result: "ok" | "filtered" | "pending" | "unknown" | "failed" | "info";
  detail?: string;
  ms?: number;
}

/** Upstream login operation states mapped once in panel/client.ts:
 * starting = queued/starting/submitting or no QR yet; authenticating = authenticating/resuming/running
 * (phone confirmed); syncing = login succeeded, initial contact/group sync not done yet;
 * expired = expired/failed/rejected/cancelled/needs_login (see LoginAttempt.reason). */
export type LoginStep = "starting" | "awaiting_scan" | "awaiting_approval" | "authenticating" | "syncing" | "expired";

export type SignOutReason = "auth_required" | "panel_logout" | "external_logout";

export type Session =
  | { kind: "online"; firstLoginDone?: boolean }
  | { kind: "first_run"; step: LoginStep }
  | { kind: "signed_out"; reason: SignOutReason; at: string; source?: string; serviceCode?: number; by?: string; step: LoginStep }
  | { kind: "disconnected"; at: string }
  | { kind: "reconnecting"; since: string; attempt: number; nextRetrySec: number };

export type Daemon =
  | { kind: "ready" }
  | { kind: "starting" }
  | { kind: "restarting"; at: string; exitCode: number; attempt: number; maxAttempts: number; nextRetrySec: number }
  | { kind: "stopped"; at: string; exitCode: number; attempts: number };

export type ParamRole = "group_id" | "user_id" | "member_id" | "message_id" | "file" | "image" | "record" | "video";

export interface ActionParam {
  name: string;
  type: "number" | "string" | "boolean" | "message" | "enum";
  required: boolean;
  desc?: string;
  values?: string[];
  default?: unknown;
  role?: ParamRole;
}

export type Support = "full" | "partial" | "ext";

export interface ActionDoc {
  name: string;
  aliases: string[];
  category: string;
  summary: string;
  readOnly: boolean;
  destructive?: boolean;
  /** 发送类：调用后跟踪 send.updated / job.updated。 */
  tracksSend?: boolean;
  support: Support;
  note?: string;
  upstream?: string;
  phase: "P1" | "P2" | "P3";
  /** MVP 示例：标为未实现的动作在测试台不可执行。 */
  implemented: boolean;
  params: ActionParam[];
  returns?: string;
}

export interface Identity {
  value: string;
  label: string;
  sub: string;
}

export interface UpstreamCall {
  method: string;
  path: string;
  status: number;
  ms: number;
  key?: string;
}

export interface InvokeResult {
  response: ActionResponse;
  upstream: UpstreamCall[];
  ms: number;
  /** 发送类动作：后续的发送状态阶段。 */
  sendStages?: { state: string; at: number; progress?: number }[];
}

export interface Metrics {
  inbound24h: number; forwarded24h: number; filtered24h: number; outbound24h: number;
  needsReview: number; failed24h: number;
  idMap: { users: number; groups: number; messages: number };
  storage: { dbMB: number; mediaCacheMB: number; mediaCacheLimitMB: number };
  lagEvents: number;
  /** Messages per hour, the last 24 hourly buckets oldest first (zero-filled; `at` = bucket start).
   * Counted from message.committed at intake commit by direction (incoming / outgoing, which
   * includes messages sent by solwind and by the phone). */
  hourly: MessageBucket[];
}
export interface MessageBucket { at: string; inbound: number; outbound: number }
/** Session DTO describes WeChat login, PanelSession describes the administrator cookie. */
export interface PanelSession {
  initialized: boolean; authenticated: boolean; managed: boolean;
  csrfToken?: string;
}
export interface PanelError {
  error: { code: string; wording: string; message?: string; fields?: Record<string, string>; requestId?: string };
}
/** Common failures: 400 input, 401 expired session, 403 CSRF/policy/scope,
 * 404 missing item, 409 config revision/id-map conflict, 413 upload size,
 * 429 login throttle, 502 native failure, 503 daemon unavailable.
 * HTTP success for debug invocation can contain a failed OneBot response.
 */
export interface PageQuery {
  page?: number; pageSize?: 10 | 20 | 50 | 100; q?: string;
  sort?: string; order?: 'asc' | 'desc';
}
export interface Page<T> { items: T[]; total: number; page: number; pageSize: number }
export type EndpointKey = Extract<ConfigKey, `endpoints[].${string}`>;
export type PreferenceKey = Extract<ConfigKey, `preferences.${string}`>;
export type GlobalKey = Exclude<ConfigKey, EndpointKey | PreferenceKey>;
export type SecretKey = 'upstream.tokenFile' | 'idMapping.salt' | 'manager.password'
  | 'endpoints[].accessToken' | 'endpoints[].post.secret';
/** Secret read replaces raw value, including configured token-file path. */
export interface SecretState { configured: boolean }
export type PublicValues<K extends ConfigKey> = { [P in K]: P extends SecretKey ? SecretState : ConfigValues[P] };
/** Omit or send empty string to retain a secret, matching frozen SecretInput.
 * Clearing secrets is not a general setting; password changes use their auth route.
 */
export type ValuePatch<K extends ConfigKey> = Partial<Pick<ConfigValues, K>>;
export interface ConfigSnapshot {
  revision: number; effectiveRevision: number;
  values: PublicValues<GlobalKey>;
  restartRequired: GlobalKey[];
  applyErrors: { key?: ConfigKey; code: string; wording: string }[];
  /** publicBaseUrl is stored as automatic when omitted from overrides; UI gets derived value. */
  automatic: Partial<Record<GlobalKey, { value: string }>>;
  observables: ObservableSnapshot;
}
export interface EndpointEditor {
  endpoint: Endpoint; revision: number; values: PublicValues<EndpointKey>;
  restartRequired: EndpointKey[]; applyErrors: ConfigSnapshot['applyErrors'];
}
export interface LoginAttempt {
  id: string; generation: number; expiresAt: string | null; step: LoginStep;
  /** step=expired only: upstream reason code (e.g. operation_expired, attempt_deadline,
   * login_poll_failed) or the terminal state itself (expired/failed/rejected/cancelled/needs_login). */
  reason?: string;
  /** Panel-local URL, never the upstream bearer URL. */
  qrUrl: string; session: Session;
}
export interface ClientState {
  account: Account | null; session: Session | null; daemon: Daemon;
  /** Null session/account means daemon unavailable or identity not yet read, not logout. */
  login: LoginAttempt | null;
  /** Omitted on 3.2.1: storage route is unreleased; frontend must hide its card. */
  storage?: UpstreamStorage;
}
export interface Overview {
  client: ClientState; endpoints: Endpoint[]; metrics: Metrics; needsReview: Send[];
}
export interface MessageQuery extends PageQuery {
  thread?: string; kind?: string; endpoint?: string; direction?: 'incoming' | 'outgoing';
  delivery?: Delivery['state']; category?: 'chat' | 'system' | 'unsupported';
}
/** GET /api/chats/:id/messages: one conversation's history from agent-wechat, newest first.
 * `cursor` is the opaque `nextCursor` of the previous page; the MessageQuery filters apply to the
 * converted rows (thread is the path id; page/pageSize/sort are not used). */
export interface HistoryQuery extends Omit<MessageQuery, 'thread' | 'page' | 'pageSize' | 'sort' | 'order'> {
  cursor?: string; limit?: number;
}
/** Rows carry the same overlay as GET /api/messages (deliveries, source, includeBody). A page can
 * hold fewer than `limit` rows while `nextCursor` is non-null (filters, removed messages). */
export interface HistoryPage { items: Message[]; nextCursor: string | null }
export interface LogQuery extends PageQuery { level?: LogLine['level']; source?: LogLine['source']; after?: string }
export interface EndpointLogQuery extends PageQuery { kind?: EndpointLog['kind']; result?: EndpointLog['result'] }
export interface SendQuery extends PageQuery { state?: Send['state']; endpoint?: string }
export interface DebugInvoke {
  action: ActionName; params: ActionRequest['params']; as_endpoint?: string;
}
export interface DebugUpload {
  /** Browser sends multipart/form-data with a single `file` part; streamed to staging. */
  file: AsyncIterable<Uint8Array>; filename: string; contentType: string;
}
export interface BinaryResponse { bytes: Uint8Array; contentType: string }
/** Route-map key encodes method and path. :id/:native are percent-encoded path parameters.
 * All /api routes except GET /api/session and POST bootstrap/login require the panel cookie.
 * All authenticated mutations require X-CSRF-Token plus the prototype's host/origin checks.
 * Cookie: HttpOnly, SameSite=Strict, Path=/, Secure over HTTPS, bounded idle/absolute expiry.
 * SSE uses same-origin cookie auth; never put a token in its URL. No CORS expansion.
 * Mutations return saved/effective revisions; saves never silently imply restart succeeded.
 */
export interface Route<Q, B, R, S extends number = 200> {
  query: Q; body: B; response: R; status: S; error: PanelError;
}
type None = Record<string, never>;
export interface PanelRoutes {
  'GET /api/session': Route<None, never, PanelSession>;
  'POST /api/session/bootstrap': Route<None, { bootstrapToken: string; password: string }, PanelSession>;
  'POST /api/session/login': Route<None, { password: string }, PanelSession>;
  'POST /api/session/logout': Route<None, None, { authenticated: false }>;
  'POST /api/session/password': Route<None, { currentPassword: string; newPassword: string }, { authenticated: false }>;
  'GET /api/overview': Route<None, never, Overview>;
  'GET /api/client': Route<None, never, ClientState>;
  'POST /api/client/login': Route<None, { strategy?: 'auto' | 'saved-device' | 'qr' }, LoginAttempt, 202>;
  'POST /api/client/connect': Route<None, None, ClientState, 202>;
  'POST /api/client/disconnect': Route<None, None, ClientState>;
  'POST /api/client/logout': Route<None, None, ClientState>;
  /** Recovery from pipeline=cursor_expired: skip the gap and resume from the newest upstream
   * cursor. The skipped range is logged; the panel's two-step confirm is the only gate. */
  'POST /api/client/skip-to-latest': Route<None, None, ClientState>;
  'POST /api/client/restart': Route<None, None, ClientState, 202>;
  'POST /api/client/login/refresh': Route<None, { attemptId: string }, LoginAttempt, 202>;
  'POST /api/client/login/cancel': Route<None, { attemptId: string }, ClientState>;
  'GET /api/client/login/qr': Route<{ attemptId: string; generation: number }, never, BinaryResponse>;
  'GET /api/client/avatar': Route<{ native?: string }, never, BinaryResponse>;
  /** Cached avatar of any contact or group (own account included). Same-origin, panel cookie,
   * Cache-Control + ETag (If-None-Match → 304). `room` = group context for a member avatar.
   * 404 avatar_unavailable: no picture (the panel shows the initial). 404 avatar_refreshing: an
   * upstream refresh is in flight; retry shortly. */
  'GET /api/avatars/:native': Route<{ room?: string }, never, BinaryResponse, 200 | 304>;
  'GET /api/endpoints': Route<None, never, Endpoint[]>;
  'GET /api/endpoints/:id': Route<None, never, EndpointEditor>;
  'POST /api/endpoints': Route<None, { values: ValuePatch<EndpointKey> }, EndpointEditor, 201>;
  'PATCH /api/endpoints/:id': Route<None, { revision: number; values: ValuePatch<EndpointKey> }, EndpointEditor>;
  'DELETE /api/endpoints/:id': Route<None, { revision: number }, { deleted: true }>;
  'GET /api/endpoints/:id/logs': Route<EndpointLogQuery, never, Page<EndpointLog>>;
  'GET /api/config': Route<None, never, ConfigSnapshot>;
  'PATCH /api/config': Route<None, { revision: number; values: ValuePatch<GlobalKey> }, ConfigSnapshot>;
  'POST /api/config/apply': Route<None, None, ConfigSnapshot>;
  'GET /api/chats': Route<PageQuery & { kind?: string }, never, Page<Chat>>;
  'PATCH /api/chats/:native': Route<None, { forward: Chat['forward'] }, Chat>;
  'GET /api/chats/sync/:id': Route<None, never, { state: 'running' | 'succeeded' | 'failed'; contacts: { state: string; code?: string }; groups: { state: string; code?: string } }>;
  'POST /api/chats/sync': Route<None, None, { operationId: string }, 202>;
  'GET /api/messages': Route<MessageQuery, never, Page<Message>>;
  'GET /api/chats/:id/messages': Route<HistoryQuery, never, HistoryPage>;
  'GET /api/messages/:id': Route<{ endpoint?: string }, never, { message: Message; onebot: OneBotEvent | null }>;
  'GET /api/sends': Route<SendQuery, never, Page<Send>>;
  'GET /api/sends/:id': Route<None, never, { send: Send; status: SendStatusResult }>;
  'POST /api/sends/:id/reconcile': Route<None, None, { send: Send; status: SendStatusResult }>;
  /** Cancel a send upstream has not sent yet; a later cancel returns the upstream error. */
  'POST /api/sends/:id/cancel': Route<None, None, Send>;
  'POST /api/sends/:id/review': Route<None, { resolution: 'sent' | 'not_sent' }, Send>;
  'GET /api/logs': Route<LogQuery, never, Page<LogLine>>;
  'GET /api/about': Route<None, never, { version: string; node: string; uptimeSeconds: number; platform: string }>;
  'GET /api/debug/actions': Route<None, never, ActionDoc[]>;
  'POST /api/debug/invoke': Route<None, DebugInvoke, InvokeResult>;
  'POST /api/debug/upload': Route<None, DebugUpload, { file: string }, 201>;
  'GET /api/debug/stream': Route<{ endpoint?: string; kind?: ActivityKind }, never, DebugStreamEvent>;
  'GET /api/logs/stream': Route<LogQuery, never, LogStreamEvent>;
  'GET /api/state/stream': Route<None, never, StateStreamEvent>;
}
/** SSE responses have Content-Type text/event-stream. `id` is an opaque resume hint.
 * On reconnect ready supplies a snapshot (or a fresh list fetch); stale history never
 * gets invented. Pause/continue/follow/pagination are browser-only, subscription stays live.
 */
export type Sse<E extends string, D> = { event: E; id?: string; data: D };
export type DebugStreamEvent =
  | Sse<'ready', { at: string }>
  | Sse<'upstream', ActivityRow & { kind: 'upstream' }>
  | Sse<'event', ActivityRow & { kind: 'event' }>
  | Sse<'action', ActivityRow & { kind: 'action' }>
  | Sse<'dropped', { count: number }>;
export type LogStreamEvent = Sse<'ready', Page<LogLine>> | Sse<'log', LogLine> | Sse<'dropped', { count: number }>;
export type StateStreamEvent = Sse<'ready', Overview>
  | Sse<'session', Session | null> | Sse<'daemon', Daemon> | Sse<'account', Account | null>
  | Sse<'login', LoginAttempt | null> | Sse<'endpoint', Endpoint> | Sse<'send', Send>
  | Sse<'send-status', SendStatusResult> | Sse<'metrics', Metrics>
  /** A panel message projection was recorded or updated (recall, media ready). Same shape as a
   * GET /api/messages row, so messageLog.includeBody=false strips the body here too. */
  | Sse<'message', Message>;
/** GET/HEAD /media/:token shares the panel listener, uses reusable token auth rather
 * than panel cookie, supports HEAD/Range. It resolves the current asset version when
 * opened, including streaming-voice updates; it never exposes upstream tokens.
 * Token errors are machine-readable PanelError (exact media error codes remain open).
 */
export interface MediaRoutes {
  'GET /media/:token': Route<None, never, BinaryResponse, 200 | 206>;
  'HEAD /media/:token': Route<None, never, { contentType: string; contentLength?: number }, 200 | 206>;
}
/** Existing catalog IDs (M/T/P/E) are display/filter labels, never upstream native IDs.
 * The frontend catalog is retained; these wire fields allow future categories to pass through.
 */
export interface PanelCatalog {
  messages: { id: string; code: string; name: string; render: string; category: string; onebot: string; outbound: string; phase: 'P1' | 'P2' | 'P3' }[];
  peers: { id: string; name: string; badge: string; forward: boolean }[];
  threads: { id: string; name: string; short: string; defaultForward: boolean }[];
  events: { id: string; kind: string }[];
}

export type ActivityKind = "upstream" | "event" | "action";

export interface ActivityRow {
  id: number;
  at: string;
  kind: ActivityKind;
  endpoint?: string;
  label: string;
  summary: string;
  ok?: boolean;
  ms?: number;
  /** 上游事件 cursor，用于关联由它生成的 OneBot 事件。 */
  cursor?: string;
  payload: unknown;
}
