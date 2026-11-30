import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

export type Obj = Record<string, unknown>;
export function object(value: unknown): Obj {
  assert(value !== null && typeof value === 'object' && !Array.isArray(value), 'expected object');
  return value as Obj;
}
export function string(value: unknown): string { assert.equal(typeof value, 'string'); return value as string; }
export function id(value: unknown): number { assert(typeof value === 'number' && Number.isSafeInteger(value) && value > 0, 'expected mapped integer ID'); return value; }
export function array(value: unknown): unknown[] { assert(Array.isArray(value), 'expected array'); return value; }
export interface Scope { peer: number; group?: number }
export function segments(event: Obj): Obj[] { return array(event.message).map(object); }
export function matches(event: Obj, scope: Scope, since: number, type: string, marker?: string): boolean {
  if (event.post_type !== 'message' || event.user_id !== scope.peer || typeof event.time !== 'number' || event.time * 1000 < since - 2000) return false;
  if (scope.group === undefined ? event.message_type !== 'private' : event.message_type !== 'group' || event.group_id !== scope.group) return false;
  if (!Array.isArray(event.message)) return false;
  return segments(event).some(s => s.type === type && (!marker || string(object(s.data).text).includes(marker)));
}
export function assertMessage(event: Obj, type: string): Obj {
  id(event.message_id); id(event.self_id); id(event.user_id);
  const extension = object(event.wechat);
  assert.equal(extension.platform, 'wechat');
  assert(string(extension.message_id).length > 0);
  if (extension.server_id != null) string(extension.server_id); // never coerce opaque IDs
  assert.equal(object(object(event.sender).wechat).platform, 'wechat');
  const segment = segments(event).find(s => s.type === type);
  assert(segment, `missing ${type} segment`);
  const data = object(segment.data);
  if (type === 'at') assert(data.qq === 'all' || Number.isSafeInteger(Number(data.qq)));
  if (type === 'reply') id(Number(data.id));
  if (['image', 'record', 'video'].includes(type)) assert(string(data.file).length > 0);
  if (type === 'file') assert(string(data.file_id).length > 0);
  if (type === 'share') { new URL(string(data.url)); assert(string(data.title).length > 0); }
  if (type === 'location') { assert.equal(typeof data.lat, 'number'); assert.equal(typeof data.lon, 'number'); }
  if (type === 'wechat_forward') string(data.summary);
  return data;
}
export function pending(response: Obj, key: string): Obj | undefined {
  if (response.retcode !== 1504) return undefined;
  assert.equal(response.status, 'failed');
  const data = object(response.data);
  assert.equal(data.idempotency_key, key);
  assert.equal(data.message_id, null);
  assert(['inflight', 'needs_review'].includes(string(data.state)));
  array(data.wechat_message_ids).forEach(id);
  assert(string(response.message).length > 0);
  return data;
}
export class Client {
  socket: WebSocket;
  events: { received: number; event: Obj }[] = [];
  requests = new Map<string, { resolve: (value: Obj) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  failure?: Error;
  timeout: number;
  constructor(url: string, token: string, timeout: number) {
    this.timeout = timeout;
    this.socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}`, 'X-Client-Role': 'Universal' } });
    this.socket.on('message', raw => {
      try {
        const value = object(JSON.parse(raw.toString()));
        const request = typeof value.echo === 'string' ? this.requests.get(value.echo) : undefined;
        if (request) { clearTimeout(request.timer); this.requests.delete(string(value.echo)); request.resolve(value); }
        else if (typeof value.post_type === 'string') this.events.push({ received: Date.now(), event: value });
      } catch { this.failure = new Error('invalid OneBot JSON frame'); }
    });
    this.socket.on('error', () => { this.failure = new Error('OneBot connection error'); });
    this.socket.on('close', () => {
      this.failure = new Error('OneBot connection closed');
      for (const request of this.requests.values()) { clearTimeout(request.timer); request.reject(this.failure); }
      this.requests.clear();
    });
  }
  async ready(): Promise<void> {
    if (this.socket.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { this.socket.terminate(); reject(new Error('OneBot connect timeout')); }, this.timeout);
      this.socket.once('open', () => { clearTimeout(timer); resolve(); });
      this.socket.once('error', () => { clearTimeout(timer); reject(new Error('OneBot connect error')); });
    });
  }
  async call(action: string, params: Obj = {}): Promise<Obj> {
    if (this.failure) throw this.failure;
    const echo = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.requests.delete(echo); reject(new Error(`action timeout: ${action}`)); }, this.timeout);
      this.requests.set(echo, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ action, params, echo }));
    });
  }
  async ok(action: string, params: Obj = {}): Promise<unknown> {
    const response = await this.call(action, params);
    assert.equal(response.retcode, 0, `${action}: retcode ${response.retcode}`);
    assert.equal(response.status, 'ok', `${action}: status`);
    return response.data;
  }
  async wait(predicate: (event: Obj) => boolean, since: number): Promise<Obj> {
    const deadline = Date.now() + this.timeout;
    while (Date.now() < deadline) {
      if (this.failure) throw this.failure;
      const entry = this.events.find(e => e.received >= since && predicate(e.event));
      if (entry) return entry.event;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error('matching event timeout');
  }
  close(): void { this.socket.terminate(); }
}
