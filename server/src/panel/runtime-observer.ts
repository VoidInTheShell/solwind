/** Panel-side observation of runtime parts the panel only reads: endpoint connection state and
 * connection logs, sanitised activity payloads, and send progress for debug-page invocations. */
import type { EndpointConfig } from '../contract/config.ts';
import type { EndpointLogRow } from '../contract/store.ts';
import type { SendStatusResult } from '../contract/onebot.ts';
import type { LogLine } from '../contract/panel-api.ts';

/** What `startEndpointDelivery().inspect()` reports; absent for httpPost and disabled endpoints. */
export interface TransportInspect {
  listening: boolean;
  eventConnections: number;
  inboundConnections: number;
  reverseState: string;
}
export interface EndpointProbe {
  config: EndpointConfig | undefined;
  /** Delivery started for the current config. */
  running: boolean;
  inspect: TransportInspect | undefined;
}
type Conn = { state: string; clients: number; everConnected: boolean };

/**
 * Endpoint runtime state for the panel (catalog `endpoint` states):
 * disabled · error (delivery not started) · connecting / reconnecting / connected (wsClient) ·
 * listening / connected (servers) · running / connected / reconnecting (httpPost, by last POST) ·
 * auth_failed (the last connection attempt was rejected for its token, until one connects).
 */
export class EndpointObserver {
  #conn = new Map<string, Conn>();
  #lastPost = new Map<string, string>();
  #authFailed = new Set<string>();
  #lastCode = new Map<string, string>();
  private readonly options: {
    appendLog: (row: Omit<EndpointLogRow, 'id'>) => void;
    log: (text: string, level: LogLine['level']) => void;
  };
  constructor(options: EndpointObserver['options']) { this.options = options; }

  /** Record an httpPost outcome (accepted / failed / unknown / not_sent). */
  posted(endpointId: string, outcome: string): void { this.#lastPost.set(endpointId, outcome); }

  /** A transport diagnostic code for this endpoint. Returns true when the state may have changed
   * (the caller then calls observe and publishes). Repeats of the same code are logged once. */
  transport(id: string, code: string): boolean {
    const repeated = this.#lastCode.get(id) === code;
    this.#lastCode.set(id, code);
    if (code === 'transport_connected' || code === 'transport_disconnected') {
      if (code === 'transport_connected') this.#authFailed.delete(id);
      return true;
    }
    if (code === 'transport_auth_failed') {
      if (!repeated) this.options.appendLog({ endpoint_id: id, at: new Date().toISOString(), kind: 'conn', name: 'auth_failed',
        summary: '连接被拒绝：access token 不匹配', result: 'failed', detail: null, ms: null, cursor: null, send_key: null });
      this.#authFailed.add(id);
      return true;
    }
    if (!repeated) this.options.log(`endpoint ${id}: ${code}`, 'warn');
    return false;
  }

  state(id: string, probe: EndpointProbe): string {
    const ep = probe.config;
    if (!ep?.enabled) return 'disabled';
    if (!probe.running) return 'error';
    if (ep.type === 'httpPost') {
      const last = this.#lastPost.get(id);
      return last === undefined ? 'running' : last === 'accepted' ? 'connected' : 'reconnecting';
    }
    const t = probe.inspect;
    if (!t) return 'error';
    if (ep.type === 'wsClient') {
      if (t.reverseState === 'open') return 'connected';
      if (this.#authFailed.has(id)) return 'auth_failed';
      return this.#conn.get(id)?.everConnected ? 'reconnecting' : 'connecting';
    }
    if (!t.listening) return 'error';
    if (t.eventConnections > 0 || t.inboundConnections > 0) return 'connected';
    return this.#authFailed.has(id) ? 'auth_failed' : 'listening';
  }

  /** Compare with the previous observation and write a `conn` endpoint log on each change.
   * Returns true when the state or client count changed. */
  observe(id: string, probe: EndpointProbe): boolean {
    const state = this.state(id, probe);
    const clients = probe.inspect ? Math.max(probe.inspect.eventConnections, probe.inspect.inboundConnections) : 0;
    const prev = this.#conn.get(id);
    const next: Conn = { state, clients, everConnected: (prev?.everConnected ?? false) || state === 'connected' };
    this.#conn.set(id, next);
    if (prev && prev.state === state && prev.clients === clients) return false;
    if (!prev && state === 'disabled') return true;
    // auth_failed already wrote its own row with the reason.
    if (state === 'auth_failed') { if (prev) this.options.log(`endpoint ${id}: ${prev.state} → auth_failed`, 'warn'); return true; }
    const at = new Date().toISOString();
    const ok = state === 'connected' || state === 'listening' || state === 'running';
    const bad = state === 'error' || state === 'reconnecting' || state === 'auth_failed';
    const summary = probe.config?.type === 'wsClient' || probe.config?.type === 'httpPost' ? state
      : `${state}, ${clients} 个连接`;
    this.options.appendLog({ endpoint_id: id, at, kind: 'conn', name: state, summary,
      result: bad ? 'failed' : ok ? 'ok' : 'info', detail: null, ms: null, cursor: null, send_key: null });
    if (prev) this.options.log(`endpoint ${id}: ${prev.state} → ${state}${clients !== prev.clients ? ` (${clients} connections)` : ''}`, bad ? 'warn' : 'info');
    return true;
  }

  forget(id: string): void { this.#conn.delete(id); this.#lastPost.delete(id); this.#authFailed.delete(id); this.#lastCode.delete(id); }
}

// —— Activity payloads ——

const SECRET = /token|secret|password|authorization|cookie|signature|qr/i;
const BODY = /^(text|body|content|raw_message|message|summary|title|desc|description|caption|url|file|path|data_url|nickname|card|remark|displayName|senderName)$/i;

/** Sanitised copy for the activity stream: secrets never, message content only with includeBody.
 * Without body, OneBot segment arrays keep only their types. Depth and array length are bounded so
 * one large action result cannot fill the 300-row ring. */
export function sanitize(value: unknown, includeBody: boolean, depth = 0): unknown {
  if (value === null || typeof value !== 'object') return typeof value === 'string' && value.length > 500 ? value.slice(0, 500) + '…' : value;
  if (depth >= 6) return Array.isArray(value) ? `[${value.length}]` : '{…}';
  if (Array.isArray(value)) {
    const items = value.slice(0, 20).map(item => !includeBody && isSegment(item) ? { type: item.type } : sanitize(item, includeBody, depth + 1));
    return value.length > 20 ? [...items, `… ${value.length - 20} more`] : items;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET.test(key)) continue;
    if (!includeBody && BODY.test(key)) {
      if (Array.isArray(item) && item.every(isSegment)) out[key] = item.map(s => ({ type: s.type }));
      continue;
    }
    out[key] = sanitize(item, includeBody, depth + 1);
  }
  return out;
}
function isSegment(value: unknown): value is { type: string } {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && typeof (value as { type?: unknown }).type === 'string';
}

/** `message.group`, `notice.group_recall`, `meta_event.heartbeat`… for an outbox OneBot event. */
export function oneBotLabel(event: Record<string, unknown>): string {
  const post = typeof event.post_type === 'string' ? event.post_type : 'event';
  const detail = event.message_type ?? event.notice_type ?? event.request_type ?? event.meta_event_type;
  return typeof detail === 'string' ? `${post}.${detail}` : post;
}

// —— Debug-page send tracking ——

const TERMINAL = new Set(['accepted', 'failed', 'cancelled', 'conflict']);
export interface SendStage { state: string; at: number; progress?: number }
/**
 * Follows sends started from the debug page. The invoke response carries the stages seen so far;
 * later changes (upstream send.updated / job.updated) are re-read and pushed as `send-status`.
 * needs_review is kept: a manual review or a late upstream answer can still settle it.
 */
export class DebugSendTracker {
  #tracked = new Map<string, { endpoint: string; key: string; state: string }>();
  private readonly options: {
    status: (endpoint: string, key: string) => Promise<SendStatusResult>;
    publish: (status: SendStatusResult) => void;
    /** Bound on concurrently followed debug sends; oldest are dropped. */
    limit?: number;
  };
  constructor(options: DebugSendTracker['options']) { this.options = options; }

  /** Stages for the invoke response; starts following the send if it is not settled. */
  async begin(endpoint: string, key: string, startedAt: number): Promise<SendStage[] | undefined> {
    let status: SendStatusResult;
    try { status = await this.options.status(endpoint, key); } catch { return undefined; }
    const stages: SendStage[] = [{ state: 'submitting', at: 0 }, { state: status.state, at: Date.now() - startedAt, ...progressOf(status) }];
    if (!TERMINAL.has(status.state)) {
      this.#tracked.delete(endpoint + '\0' + key);
      this.#tracked.set(endpoint + '\0' + key, { endpoint, key, state: status.state });
      while (this.#tracked.size > (this.options.limit ?? 50)) this.#tracked.delete(this.#tracked.keys().next().value!);
    }
    return stages;
  }

  /** Upstream reported a send or job change: re-read every followed send once. */
  async refresh(): Promise<void> {
    for (const [id, row] of [...this.#tracked]) {
      let status: SendStatusResult;
      try { status = await this.options.status(row.endpoint, row.key); } catch { continue; }
      const progress = progressOf(status).progress;
      if (status.state !== row.state || progress !== undefined) { row.state = status.state; this.options.publish(status); }
      if (TERMINAL.has(status.state)) this.#tracked.delete(id);
    }
  }
  get size() { return this.#tracked.size; }
}
function progressOf(status: SendStatusResult): { progress?: number } {
  const values = status.parts.map(p => p.progress).filter((p): p is number => typeof p === 'number');
  return values.length ? { progress: values.reduce((a, b) => a + b, 0) / values.length } : {};
}
