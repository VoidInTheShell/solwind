export interface Entity extends Record<string, unknown> {
  id: string; accountId: string; threadId: string; senderId: string; state: string;
  kind?: string; destination?: string; nickname?: string; displayName?: string;
  roomDisplayName?: string; name?: string; remark?: string; relation?: string;
  body?: string; type?: number; createdAt?: string; serverId?: string | null;
  localMessageId?: string; result?: { messageIds?: string[] };
}
// Independent, single-attempt transport for the native v1 API.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const FRAME_LIMIT = 1024 * 1024;
const PAGE_LIMIT = 10000;
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

// Classification only: transport calls, especially sends, remain single-attempt.
// A future media caller can back off before retrying queue admission; 409/410
// never authorize an automatic retry of a job or an uncertain send.
export function nativeErrorPolicy(code: string, status: number) {
  const retryable = status === 503 && code === 'media_queue_full';
  return { retryable, retryWithBackoff: retryable, cancelled: status === 410 && code !== 'event_cursor_expired' };
}

export class NativeError extends Error {
  code: string; status: number; retryable!: boolean; retryWithBackoff!: boolean; cancelled!: boolean;
  readonly upstreamMessage?: string;
  constructor(code: string, status = 0, upstreamMessage?: string) {
    // Keep Error.message safe for logs; only the panel reads upstreamMessage.
    super(`Native API request failed (${status})`);
    this.name = 'NativeError';
    Object.defineProperty(this,'upstreamMessage',{value:upstreamMessage?.slice(0,2048),enumerable:false});
    this.code = code;
    this.status = status;
    Object.assign(this, nativeErrorPolicy(code, status));
  }
}

function invalid(code = 'invalid_input'): never { throw new NativeError(code); }
function identifier(value: unknown) {
  if (!string(value) || value.length > 4096 || CONTROL.test(value) || value === '.' || value === '..') invalid();
  try { return encodeURIComponent(value); } catch { invalid(); }
}
function cursor(value: unknown) {
  if (typeof value !== 'string' || value.length > 128 || !/^\d+$/.test(value)) invalid();
  return value;
}
function keyValue(value: unknown) {
  if (!string(value) || value.length > 200 || /[^\x20-\x7e]/.test(value) || value.trim() !== value) invalid();
  return value;
}
function positive(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 2147483647) invalid();
  return value;
}
function baseURL(input: unknown) {
  if (typeof input !== 'string' || input.trim() !== input || /[\u0000-\u0020\u007f\\?#]/.test(input)) invalid();
  let url;
  try { url = new URL(input); } catch { invalid(); }
  const authority = input.match(/^https?:\/\/([^/]+)/i)?.[1];
  if (!authority || authority.includes('@') || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) invalid();
  // Check the literal host too: WHATWG normalizes 127.1, integer IPs, etc.
  const literalHost = authority.replace(/:\d+$/, '').toLowerCase();
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(literalHost)) invalid();
  if (url.protocol === 'https:' && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') invalid();
  const rawPath = input.slice(input.indexOf('://') + 3 + authority.length);
  for (const segment of rawPath.split('/')) {
    let decoded;
    try { decoded = decodeURIComponent(segment); } catch { invalid(); }
    if (decoded === '.' || decoded === '..' || /[\/\\]/.test(decoded) || CONTROL.test(decoded)) invalid();
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

// Each scope owns exactly one request and removes its external listener/timer.
function scopeFor(external?: AbortSignal) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = () => controller.abort(new NativeError('aborted'));
  if (external) {
    if (typeof external.addEventListener !== 'function') invalid();
    if (external.aborted) abort();
    else external.addEventListener('abort', abort, { once: true });
  }
  return {
    signal: controller.signal,
    deadline(ms: number, code = 'timeout') {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(new NativeError(code)), ms);
      timer.unref?.();
    },
    clear() { clearTimeout(timer); },
    check() { if (controller.signal.aborted) throw controller.signal.reason; },
    error(error: unknown) { return controller.signal.aborted ? controller.signal.reason : error instanceof NativeError ? error : new NativeError('request_failed'); },
    close() { clearTimeout(timer); external?.removeEventListener('abort', abort); controller.abort(new NativeError('aborted')); },
  };
}

export class NativeClient {
  #base: URL;
  #token: string;
  #accountId: string;
  #root: string;
  #timeoutMs: number;
  #maxResponseBytes: number;
  #streamIdleMs: number;

  /** Shared single-attempt transport for the contract adapter, beside prototype helpers. */
  async resource(path: string, options: { method?: string; body?: unknown; headers?: Record<string, string>; binary?: boolean; form?: FormData } = {}, signal?: AbortSignal): Promise<unknown> {
    const scope = scopeFor(signal);
    scope.deadline(this.#timeoutMs);
    try {
      const response = await this.#response(path === '/status' ? 'v1/status' : path === '/accounts' ? 'v1/accounts' : path === '' ? this.#root.slice(0, -1) : this.#root + path.replace(/^\//, ''), {
        method: options.method ?? 'GET',
        headers: { ...options.headers, ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: options.form ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
      }, scope);
      if (options.binary) return new Uint8Array(await response.arrayBuffer());
      const text = await this.#read(response, scope);
      return response.status === 204 ? undefined : JSON.parse(text);
    } catch (error) { throw scope.error(error); }
    finally { scope.close(); }
  }

  setTimeoutMs(ms: number) { this.#timeoutMs = positive(ms); }
  constructor({ url, token, accountId, timeoutMs = 10000, maxResponseBytes = 8 * 1024 * 1024, streamIdleMs = 45000 }: { url: string; token: string; accountId: string; timeoutMs?: number; maxResponseBytes?: number; streamIdleMs?: number }) {
    this.#base = baseURL(url);
    if (!string(token) || CONTROL.test(token) || /[^\x20-\xff]/.test(token) || token.trim() !== token) invalid();
    this.#token = token;
    this.#accountId = accountId;
    this.#root = `v1/accounts/${identifier(accountId)}/`;
    this.#timeoutMs = positive(timeoutMs);
    this.#maxResponseBytes = positive(maxResponseBytes);
    this.#streamIdleMs = positive(streamIdleMs);
  }

  #errorCode(payload: unknown, fallback: string) {
    const code = object(payload) && object(payload.error) ? payload.error.code : undefined;
    return typeof code === 'string' && /^[a-z0-9_]{1,80}$/.test(code) && !code.includes(this.#token) ? code : fallback;
  }

  async #read(response: Response, scope: ReturnType<typeof scopeFor>) {
    const length = response.headers.get('content-length');
    if (length && /^\d+$/.test(length) && BigInt(length) > BigInt(this.#maxResponseBytes)) {
      await response.body?.cancel().catch(() => {});
      throw new NativeError('response_too_large', response.status);
    }
    const reader = response.body?.getReader();
    if (!reader) return '';
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        scope.check();
        const { value, done } = await reader.read();
        scope.check();
        if (done) break;
        size += value.byteLength;
        if (size > this.#maxResponseBytes) throw new NativeError('response_too_large', response.status);
        chunks.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  async #response(path: string, init: RequestInit, scope: ReturnType<typeof scopeFor>) {
    scope.check();
    const response = await fetch(new URL(path, this.#base), {
      ...init,
      headers: { Authorization: `Bearer ${this.#token}`, ...init.headers },
      redirect: 'manual', signal: scope.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw new NativeError('redirect_forbidden', response.status);
    }
    if (!response.ok) {
      let payload: unknown;
      const text = await this.#read(response, scope);
      try { payload = JSON.parse(text); } catch { /* Never expose upstream text. */ }
      const explanation = object(payload) && object(payload.error) && typeof payload.error.message === 'string' ? payload.error.message : undefined;
      throw new NativeError(this.#errorCode(payload, 'request_failed'), response.status, explanation);
    }
    return response;
  }

  async #request(path: string, signal?: AbortSignal, body?: unknown, headers: Record<string, string> = {}): Promise<unknown> {
    const scope = scopeFor(signal);
    scope.deadline(this.#timeoutMs);
    try {
      const response = await this.#response(path, body === undefined ? { headers } : {
        method: 'POST', body: JSON.stringify(body), headers: { ...headers, 'Content-Type': 'application/json' },
      }, scope);
      const text = await this.#read(response, scope);
      if (response.status === 204) return undefined;
      try { return JSON.parse(text); } catch { throw new NativeError('invalid_response', response.status); }
    } catch (error) { throw scope.error(error); }
    finally { scope.close(); }
  }

  async status(signal?: AbortSignal) {
    const result = await this.#request('v1/status', signal);
    if (!object(result)) invalid('invalid_response');
    return result;
  }

  async account(signal?: AbortSignal) {
    const result = await this.#request(this.#root.slice(0, -1), signal);
    if (!object(result) || result.id !== this.#accountId) invalid('invalid_response');
    return result;
  }

  async snapshotCursor(signal?: AbortSignal) {
    const page = await this.#request(`${this.#root}threads?limit=1`, signal);
    if (!object(page) || typeof page.asOfEventCursor !== 'string' || !/^\d{1,19}$/.test(page.asOfEventCursor)) invalid('invalid_response');
    return page.asOfEventCursor;
  }

  async list(resource: string, signal?: AbortSignal) {
    if (resource !== 'contacts' && resource !== 'groups') {
      const match = typeof resource === 'string' && resource.match(/^groups\/([^/]+)\/members$/);
      if (!match) invalid();
      let decoded;
      try { decoded = decodeURIComponent(match[1]); } catch { invalid(); }
      resource = `groups/${identifier(decoded)}/members`;
    }
    const items: Entity[] = [];
    const seen = new Set();
    let next: string | null = null;
    let count = 0;
    for (let page = 0; page < PAGE_LIMIT; page++) {
      // v3 defaults contacts to friends. Preserve the prototype's cached catalog
      // (including non-contacts) and keep the same filters on subsequent pages.
      const query = new URLSearchParams(resource === 'contacts' ? { relation: 'all' } : {});
      if (next !== null) query.set('cursor', next);
      const result = await this.#request(`${this.#root}${resource}${query.size ? `?${query}` : ''}`, signal);
      if (!object(result) || !Array.isArray(result.items) || !(result.nextCursor === null || string(result.nextCursor))) invalid('invalid_response');
      count += result.items.length;
      if (count > PAGE_LIMIT) invalid('pagination_limit');
      for (const item of result.items) {
        if (!object(item) || !string(item.id)) invalid('invalid_response');
        if (item.deleted === true) {
          if (typeof item.version !== 'string') invalid('invalid_response');
        } else items.push(item as Entity);
      }
      if (result.nextCursor === null) return items;
      next = result.nextCursor;
      if (next.length > 8192 || seen.has(next)) invalid('pagination_cursor_repeated');
      seen.add(next);
    }
    invalid('pagination_limit');
  }

  async #entity(resource: string, id: string, signal?: AbortSignal) {
    const result = await this.#request(`${this.#root}${resource}/${identifier(id)}`, signal);
    if (!object(result) || result.id !== id) invalid('invalid_response');
    return result as Entity;
  }
  contact(id: string, signal?: AbortSignal) { return this.#entity('contacts', id, signal); }
  group(id: string, signal?: AbortSignal) { return this.#entity('groups', id, signal); }

  async groupMember(room: string, username: string, signal?: AbortSignal) {
    const result = await this.#request(`${this.#root}groups/${identifier(room)}/members/${identifier(username)}`, signal);
    if (!object(result) || result.groupId !== room || result.username !== username
      || !(result.member === null || (object(result.member) && result.member.id === username && result.member.username === username))) invalid('invalid_response');
    if (result.member && ['nickname', 'roomDisplayName'].some(field => (result.member as Record<string, unknown>)[field] != null && typeof (result.member as Record<string, unknown>)[field] !== 'string')) invalid('invalid_response');
    return result.member as Entity | null;
  }

  async message(id: string, signal?: AbortSignal) {
    const result = await this.#entity('messages', id, signal);
    if (result.accountId !== this.#accountId || !string(result.threadId)
      || !(result.senderId === null || typeof result.senderId === 'string')
      || !(result.serverId === null || typeof result.serverId === 'string')) invalid('invalid_response');
    return result as Entity;
  }

  #validateSend(result: unknown, { id, destination }: { id?: string; destination?: string } = {}) {
    const target = object(result) ? result.kind === 'send' ? result.threadId : result.destination : undefined;
    if (!object(result) || !string(result.id) || result.accountId !== this.#accountId
      || !string(result.state) || !string(target)
      || (id !== undefined && result.id !== id) || (destination !== undefined && target !== destination)) invalid('invalid_response');
    return result as Entity;
  }

  async sendText(threadId: string, text: string, key: string, signal?: AbortSignal) {
    identifier(threadId);
    keyValue(key);
    if (!string(text) || text.includes('\0') || new TextEncoder().encode(text).byteLength > 65536) invalid();
    return this.#validateSend(await this.#request(`${this.#root}sends`, signal, { threadId, text }, { 'Idempotency-Key': key }), { destination: threadId });
  }
  async send(id: string, signal?: AbortSignal) {
    return this.#validateSend(await this.#request(`${this.#root}sends/${identifier(id)}`, signal), { id });
  }
  async sendJob(id: string, signal?: AbortSignal) {
    const result = this.#validateSend(await this.#request(`${this.#root}jobs/${identifier(id)}`, signal), { id });
    if (result.kind !== 'send') invalid('invalid_response');
    return result;
  }
  async sendByKey(key: string, signal?: AbortSignal) {
    return this.#validateSend(await this.#request(`${this.#root}sends/by-idempotency-key?key=${encodeURIComponent(keyValue(key))}`, signal));
  }
  async ack(after: string, signal?: AbortSignal) {
    return this.#request(`${this.#root}consumers/onebot-v11/ack`, signal, { cursor: cursor(after) });
  }

  async *watch(after = '0', signal?: AbortSignal, connected?: () => void) {
    cursor(after);
    const scope = scopeFor(signal);
    let reader;
    let last = BigInt(after);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let line = '';
    let skipLF = false;
    let frameBytes = 0;
    let data: string[] = [];
    let eventId: string | undefined;
    let eventType = '';
    const processLine = () => {
      if (line !== '') {
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'data') data.push(value);
        else if (field === 'id') eventId = value;
        else if (field === 'event') eventType = value;
        line = '';
        return;
      }
      let event;
      if (data.length) {
        let payload: unknown;
        try { payload = JSON.parse(data.join('\n')); } catch { invalid('invalid_response'); }
        if (eventType === 'error') {
          const code = this.#errorCode(payload, 'stream_failed');
          throw new NativeError(code, code === 'event_cursor_expired' ? 410 : 500);
        }
        if (!object(payload) || !string(payload.kind)
          || (['message.committed', 'message.updated'].includes(payload.kind) && !object(payload.data))
          || typeof payload.cursor !== 'string' || !/^\d{1,128}$/.test(payload.cursor)
          || (eventId !== undefined && eventId !== payload.cursor)
          || BigInt(payload.cursor) < last) invalid('invalid_response');
        last = BigInt(payload.cursor);
        event = payload;
      }
      data = []; eventId = undefined; eventType = ''; frameBytes = 0;
      return event;
    };
    try {
      scope.deadline(this.#timeoutMs);
      const response = await this.#response(`${this.#root}events/stream?after=${encodeURIComponent(after)}`, { headers: { Accept: 'text/event-stream' } }, scope);
      if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream' || !response.body) {
        await response.body?.cancel().catch(() => {});
        invalid('invalid_response');
      }
      scope.clear();
      connected?.();
      reader = response.body.getReader();
      while (true) {
        scope.check();
        scope.deadline(this.#streamIdleMs, 'stream_idle_timeout');
        const { value, done } = await reader.read();
        scope.clear();
        scope.check();
        if (done) {
          decoder.decode(); // Reject incomplete UTF-8; incomplete SSE frames are not dispatched.
          break;
        }
        // Count raw bytes, not UTF-16 characters, and include ignored/comment fields.
        // A frame can span arbitrarily many network chunks, but never exceed 1 MiB.
        for (let start = 0; start < value.length;) {
          if (skipLF) {
            skipLF = false;
            if (value[start] === 10) {
              if (frameBytes && ++frameBytes > FRAME_LIMIT) invalid('sse_frame_too_large');
              start++;
              continue;
            }
          }
          let end = start;
          while (end < value.length && value[end] !== 10 && value[end] !== 13) end++;
          const terminated = end < value.length;
          frameBytes += end - start + (terminated ? 1 : 0);
          if (frameBytes > FRAME_LIMIT) invalid('sse_frame_too_large');
          line += decoder.decode(value.subarray(start, end), { stream: true });
          if (terminated) {
            line += decoder.decode();
            const event = processLine();
            skipLF = value[end] === 13;
            if (event) { scope.check(); yield event; }
          }
          start = end + (terminated ? 1 : 0);
        }
      }
    } catch (error) { throw scope.error(error); }
    finally {
      scope.close();
      if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    }
  }
}
