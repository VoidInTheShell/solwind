import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { openapi, validate } from './schema.ts';
import type { JsonObject } from './schema.ts';
import { contact, group, member, message, now, fixtureAccountId, fixtureSelfId, fixturePng, wav } from './fixtures.ts';

export type Scope = 'read' | 'send' | 'media' | 'admin' | 'login';
export interface FakeOptions {
  port?: number;
  accountId?: string;
  selfId?: string;
  token?: string;
  tokens?: Record<string, Scope[] | { scopes: Scope[]; accounts?: string[] }>;
  eventLogLimit?: number;
  loginExpiryMs?: number;
  accountExists?: boolean;
  dataDir?: string;
  nativeLogin?: boolean;
  /** How long an avatar refresh operation runs before it succeeds (default 20 ms). */
  avatarRefreshMs?: number;
}
export interface RequestRecord {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
  body: any;
  unknownRoute: boolean;
}
export interface Fault {
  method?: string;
  /** Account-relative path or full /v1 path; * matches any characters. */
  path?: string;
  times?: number;
  latencyMs?: number;
  status?: number;
  code?: string;
  body?: any;
  disconnect?: boolean;
  sendState?: string;
}
export interface Seed {
  contacts?: JsonObject[];
  groups?: JsonObject[];
  members?: Record<string, JsonObject[]>;
  messages?: JsonObject[];
  contactRequests?: JsonObject[];
  media?: (JsonObject & { bytes?: string; encoding?: BufferEncoding })[];
  /** `cached`: GET /avatars/{id} serves a PNG. `refreshable`: 404 media_not_cached until a
   * POST /avatars/{id}/refresh operation succeeds (after `avatarRefreshMs`), like a group member. */
  avatars?: Record<string, 'cached' | 'refreshable'>;
}
class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) { super(code); this.status = status; this.code = code; }
}
const fail = (status: number, code: string): never => { throw new HttpError(status, code); };
const copy = <T>(value: T): T => structuredClone(value);
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const canonical = (v: any): string => JSON.stringify(v && typeof v === 'object' ? Array.isArray(v) ? v.map(x => JSON.parse(canonical(x))) : Object.fromEntries(Object.keys(v).sort().map(k => [k, JSON.parse(canonical(v[k]))])) : v);
const decimal = (v: string | null | undefined): bigint => {
  const s = v ?? '0';
  if (!/^\d{1,19}$/.test(s) || BigInt(s) > 9223372036854775807n) fail(400, 'invalid_cursor');
  return BigInt(s);
};
type Context = { req: IncomingMessage; res: ServerResponse; p: Record<string, string>; q: URLSearchParams; body: JsonObject; require: (scope: Scope) => void };
type Route = { method: string; path: string; scope?: Scope; status: number; handle: (c: Context) => any; regex: RegExp; keys: string[] };

export async function createFakeAgentWechat(options: FakeOptions = {}) {
  const accountId = options.accountId ?? fixtureAccountId;
  const selfId = options.selfId ?? fixtureSelfId;
  let accountExists = options.accountExists ?? true;
  const token = options.token ?? randomBytes(18).toString('hex');
  const tokens = options.tokens ?? { [token]: ['read', 'send', 'media', 'admin', 'login'] as Scope[] };
  const capacity = options.eventLogLimit ?? 10_000;
  if (!Number.isInteger(capacity) || capacity < 1) throw new Error('eventLogLimit must be a positive integer');
  const requests: RequestRecord[] = [];
  const contacts = new Map<string, JsonObject>(), groups = new Map<string, JsonObject>(), members = new Map<string, Map<string, JsonObject>>();
  const messages = new Map<string, JsonObject>(), contactRequests = new Map<string, JsonObject>();
  const avatars = new Map<string, 'cached' | 'refreshable'>();
  const sends = new Map<string, JsonObject>(), jobs = new Map<string, JsonObject>(), operations = new Map<string, JsonObject>();
  const assets = new Map<string, JsonObject>(), bytes = new Map<string, Buffer>(), uploads = new Map<string, JsonObject>();
  const acks = new Map<string, string>(), events: JsonObject[] = [], streams = new Map<ServerResponse, bigint>();
  const faults: Fault[] = [], timers = new Map<NodeJS.Timeout, () => void>(), effects = new Map<string, () => void>();
  const closeListeners = new Set<() => void>();
  const keys = new Map<string, { fingerprint: string; value: JsonObject }>();
  let sequence = 0n, floor = 0n, counter = 0, closed = false;
  const id = (kind: string) => `fixture-${kind}-${++counter}`;
  const account: JsonObject = { id: accountId, ownUsername: selfId, alias: 'Fixture account', storageMode: 'managed', schemaCompatibility: 'compatible', authenticated: true, connection: 'online', incomingTransport: 'native_push', contactSyncReady: true, pendingProjectionBatches: 0, pendingCursorProjection: false, pendingReadProjections: 0, pendingRecallProjections: 0, pendingMessageRecalls: 0, pendingSavedLoginProjection: false, profileRecoveryPending: false, nativeRuntime: true, autoConnect: true };
  const identity = { product: 'agent-wechat', backend: 'native', version: '3.2.1', apiVersion: 1, target: null, capabilities: ['text-send', 'events', 'scoped-tokens', 'media', ...(options.nativeLogin ? ['native-login'] : [])] };
  const schedule = (ms: number, action: () => void) => {
    const timer = setTimeout(() => { timers.delete(timer); if (!closed) action(); }, ms);
    timers.set(timer, action);
    return timer;
  };
  const writeEvent = (res: ServerResponse, event: JsonObject) => res.write(`id: ${event.cursor}\ndata: ${JSON.stringify(event)}\n\n`);
  const expireStreams = () => {
    for (const [res, cursor] of streams) if (cursor < floor) {
      res.end('event: error\ndata: {"error":{"code":"event_cursor_expired"}}\n\n');
      streams.delete(res);
    }
  };
  const emit = (kind: string, data: any = {}) => {
    const event = { cursor: String(++sequence), kind, data: copy(data), createdAt: now() };
    events.push(event);
    while (events.length > capacity) floor = BigInt(events.shift()!.cursor);
    expireStreams();
    for (const [res] of streams) { writeEvent(res, event); streams.set(res, sequence); }
    return copy(event);
  };
  const get = (map: Map<string, JsonObject>, key: string, code = 'not_found') => map.get(key) ?? fail(404, code);
  const check = (value: any, name: string) => { if (validate(value, openapi.components.schemas[name]).length) fail(400, 'invalid_request'); };
  const keyed = (c: Context, domain: string, create: () => JsonObject, required = true) => {
    const raw = c.req.headers['idempotency-key'];
    if (raw === undefined && !required) return create();
    if (raw === undefined) fail(400, 'idempotency_key_required');
    if (typeof raw !== 'string' || !/^[\x20-\x7e]{1,200}$/.test(raw)) fail(400, 'invalid_idempotency_key');
    const key = `${domain}:${raw}`, fingerprint = canonical({ method: c.req.method, path: c.req.url?.split('?')[0], body: c.body });
    const existing = keys.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) fail(409, 'idempotency_conflict');
      return existing.value;
    }
    const value = create(); keys.set(key, { fingerprint, value }); return value;
  };
  const operation = (kind: string, effect?: () => void) => {
    const stamp = now(), op = { id: id('operation'), accountId, kind, state: 'queued', result: {}, createdAt: stamp, updatedAt: stamp };
    operations.set(op.id, op); if (effect) effects.set(op.id, effect); emit('operation.updated', { id: op.id, kind, state: op.state }); return op;
  };
  const createJob = (v: JsonObject) => {
    const stamp = now();
    const job = { id: id('job'), accountId, kind: 'send', state: 'queued', phase: 'queued', attempts: 1, cancelRequested: false, retryable: false, reason: null, assetId: null, sourceId: null, threadId: null, serverMessageId: null, completedBytes: 0, totalBytes: null, result: null, createdAt: stamp, updatedAt: stamp, ...v };
    jobs.set(job.id, job); emit('job.updated', { ...job, jobId: job.id }); return job;
  };
  const setConnection = (connection: string, authenticated = account.authenticated) => {
    Object.assign(account, { connection, authenticated, incomingTransport: connection === 'online' ? 'native_push' : 'disconnected', contactSyncReady: connection === 'online' });
    emit('account.connection', { accountId, connection }); emit('account.updated', account);
    return copy(account);
  };
  const driveOperation = (opId: string, state: string, result?: any) => {
    const op = get(operations, opId); Object.assign(op, { state, updatedAt: now(), ...(result === undefined ? {} : { result }) });
    if (state === 'succeeded') {
      effects.get(opId)?.(); effects.delete(opId);
      if (op.kind === 'login' || op.kind === 'connect') setConnection('online', true);
      if (op.kind === 'logout') setConnection('disconnected', false);
    }
    emit('operation.updated', { id: op.id, kind: op.kind, state }); return copy(op);
  };
  const driveJob = (jobId: string, state: string, patch: JsonObject = {}) => {
    const job = get(jobs, jobId); Object.assign(job, { state, updatedAt: now(), ...patch });
    if (state === 'available' && job.kind === 'download') {
      const asset = get(assets, job.assetId); const content = bytes.get(asset.id)!;
      Object.assign(asset, { state: 'available', actualVariant: asset.variant, contentType: asset.kind === 'voice' ? asset.variant === 'encoded' ? 'application/octet-stream' : 'audio/wav' : asset.contentType ?? 'application/octet-stream', byteLength: content.length, sha256: hash(content), contentUrl: `/v1/accounts/${accountId}/media/${asset.id}/content`, jobId: job.id });
      Object.assign(job, { phase: 'completed', completedBytes: content.length, totalBytes: content.length, result: { assetId: asset.id } });
      emit('media.ready', { assetId: asset.id, jobId: job.id, accountId });
    }
    emit('job.updated', { ...job, jobId: job.id });
    if (job.kind === 'send' && ['accepted', 'failed', 'cancelled', 'needs_review', 'unsupported'].includes(state)) emit('send.updated', { ...job, jobId: job.id });
    return copy(job);
  };
  const driveSend = (sendId: string, state: string, patch: JsonObject = {}) => {
    if (jobs.has(sendId)) return driveJob(sendId, state === 'submitting' ? 'running' : state, { phase: state === 'submitting' ? 'submitting' : state === 'accepted' ? 'completed' : get(jobs, sendId).phase, ...patch });
    const send = get(sends, sendId); Object.assign(send, { state, ...patch }); emit('send.updated', send); return copy(send);
  };
  const seedMedia = (v: JsonObject) => {
    const kind = v.kind ?? 'file', variant = v.variant ?? (kind === 'voice' ? 'normal' : 'original');
    const content = typeof v.bytes === 'string' ? Buffer.from(v.bytes, v.encoding ?? 'utf8') : kind === 'voice' ? variant === 'encoded' ? Buffer.from('FIXTURE_ENCODED_VOICE_NOT_SILK') : wav() : kind === 'image' ? fixturePng : Buffer.from('Fixture media bytes');
    const { bytes: ignoredBytes, encoding: ignoredEncoding, ...input } = v;
    const asset = { id: id('asset'), accountId, messageId: null, kind, variant, actualVariant: null, state: 'pending', contentType: null, byteLength: null, sha256: null, filename: null, expiresAt: null, reason: null, retryable: true, jobId: null, contentUrl: null, animationFrames: null, officialWriteback: 'unsupported', ...input };
    if (asset.state === 'available') Object.assign(asset, { actualVariant: variant, byteLength: content.length, sha256: hash(content), contentType: input.contentType ?? (kind === 'voice' && variant !== 'encoded' ? 'audio/wav' : 'application/octet-stream'), contentUrl: `/v1/accounts/${accountId}/media/${asset.id}/content` });
    check(asset, 'MediaAsset'); assets.set(asset.id, asset); bytes.set(asset.id, content); return copy(asset);
  };
  const seed = (v: Seed) => {
    for (const [items, map, normalize, schema] of [
      [v.contacts, contacts, contact, 'NativeContact'], [v.groups, groups, group, 'NativeGroup'],
      [v.messages, messages, (x: JsonObject) => message(x, accountId), 'NativeMessage'],
      [v.contactRequests, contactRequests, (x: JsonObject) => x, 'NativeContactRequest'],
    ] as const) for (const input of items ?? []) { const row = normalize(copy(input)); check(row, schema); map.set(row.id, row); }
    for (const [room, items] of Object.entries(v.members ?? {})) {
      const map = members.get(room) ?? new Map(); members.set(room, map);
      for (const input of items) { const row = member(copy(input)); check(row, 'NativeGroupMember'); map.set(row.id, row); }
    }
    for (const input of v.media ?? []) seedMedia(input);
    for (const [id, state] of Object.entries(v.avatars ?? {})) avatars.set(id, state);
  };
  const commitMessage = (input: JsonObject, origin = 'live') => {
    seed({ messages: [input] }); const m = get(messages, input.id);
    return emit('message.committed', { messageId: m.id, threadId: m.threadId, origin, direction: m.direction });
  };
  const updateMessage = (messageId: string, patch: JsonObject) => {
    const m: JsonObject = { ...get(messages, messageId), ...copy(patch), version: id('version') };
    check(m, 'NativeMessage'); messages.set(messageId, m);
    return emit('message.updated', { messageId, threadId: m.threadId, direction: m.direction });
  };
  const page = (items: JsonObject[], q: URLSearchParams) => {
    const offset = Number(decimal(q.get('cursor'))), limit = Number(q.get('limit') ?? 100);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail(400, 'invalid_request');
    const search = q.get('search');
    if (search) items = items.filter(v => [v.displayName, v.nickname, v.body, v.id].some(s => s?.includes(search)));
    return { items: items.slice(offset, offset + limit), nextCursor: offset + limit < items.length ? String(offset + limit) : null, coverage: { partial: false, databases: [] }, sourceGeneration: 'fixture-1', asOfEventCursor: String(sequence) };
  };
  const routes: Route[] = [];
  const route = (method: string, path: string, scope: Scope | undefined, handle: Route['handle'], status = 200) => {
    const keys: string[] = [];
    const regex = new RegExp(`^${path.replace(/\{([^}]+)\}/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, path, scope, handle, status, regex, keys });
  };
  const prefix = '/v1/accounts/{a}';
  const r = (method: string, path: string, scope: Scope | undefined, handle: Route['handle'], status = 200) => route(method, prefix + path, scope, handle, status);
  route('GET', '/v1/status', 'read', () => ({ serverId: 'fixture-daemon', dataDir: options.dataDir ?? '<fixture-memory>', pid: process.pid, ownershipGeneration: 'fixture-generation', version: identity, state: 'ready' }));
  route('GET', '/v1/accounts', 'read', () => ({ items: accountExists ? [account] : [] }));
  route('POST', '/v1/accounts', 'login', c => {
    check(c.body, 'CreateAccountRequest');
    if (accountExists) fail(409, 'account_exists');
    if (c.body.id !== accountId) fail(400, 'invalid_request');
    accountExists = true; account.ownUsername = null; account.authenticated = false; account.connection = 'disconnected';
    return account;
  }, 201);
  r('GET', '', 'read', () => account);
  r('GET', '/capabilities', 'read', () => ({ nativeRuntime: true, officialBinaryRequired: false, stickers: false, textMentions: true, inlineTextMentions: true, quotedTextSend: true, quotedTextSendScopes: ['read', 'send'], quotedTextSendLiveValidated: false, mediaUploadMaxBytes: 1073741824, mediaSendMaxBytes: { image: 104857600, file: 1073741824, voice: 104857600, video: 1073741824 }, mediaKinds: ['image', 'file', 'video', 'voice'], downloadQualities: ['best', 'thumbnail', 'standard', 'original', 'normal', 'encoded'], logout: true, savedDeviceLogin: true, profileKeysConfigured: true, groupMutations: ['create', 'rename', 'leave', 'add_members', 'remove_members', 'my_name', 'clear_announcement'], groupMutationScope: 'admin', groupCreateMinSelectedMembers: 2, groupMutationMaxSelectedMembers: 40, incomingGroupUpdates: 'partial' }));
  r('POST', '/login-attempts', 'login', c => {
    check(c.body, 'LoginRequest');
    return keyed(c, 'login', () => {
      const op = operation('login'); driveOperation(op.id, 'awaiting_scan', { qrAvailable: true });
      schedule(options.loginExpiryMs ?? (c.body.timeoutSeconds ?? 300) * 1000, () => { if (['queued', 'running', 'awaiting_scan', 'awaiting_approval'].includes(op.state)) driveOperation(op.id, 'failed', { code: 'operation_expired' }); });
      return op;
    }, false);
  }, 202);
  const operationScope = (c: Context, op: JsonObject) => { c.require(['login', 'logout', 'connect'].includes(op.kind) ? 'login' : op.kind === 'message_recall' ? 'send' : op.kind === 'metadata' ? 'read' : 'admin'); };
  for (const path of ['/operations/{id}', '/login-attempts/{id}']) {
    r('GET', path, undefined, c => { const op = get(operations, c.p.id); operationScope(c, op); return op; });
    r('DELETE', path, undefined, c => { const op = get(operations, c.p.id); operationScope(c, op); return driveOperation(op.id, 'cancelled'); });
    r('GET', path + '/qr', 'login', c => {
      const op = get(operations, c.p.id);
      if (op.result?.code === 'operation_expired') fail(410, 'operation_expired');
      if (!['awaiting_scan', 'awaiting_approval'].includes(op.state)) fail(404, 'login_challenge_unavailable');
      c.res.writeHead(200, { 'content-type': 'image/png' }); c.res.end(fixturePng);
    });
  }
  r('POST', '/login-attempts/{id}/cancel', 'login', c => driveOperation(c.p.id, 'cancelled'));
  r('POST', '/connect', 'login', () => operation('connect'), 202);
  r('POST', '/disconnect', 'login', () => { setConnection('disconnected', false); return { disconnected: true }; });
  r('POST', '/logout', 'login', c => keyed(c, 'logout', () => operation('logout')), 202);
  const eventRoute = (c: Context, stream: boolean) => {
    const newest = c.q.get('newest') === 'true';
    if (newest && c.q.has('after')) fail(400, 'invalid_request');
    const after = decimal(c.q.get('after') ?? (stream ? c.req.headers['last-event-id'] as string : undefined) ?? (stream && newest ? String(sequence) : '0'));
    if ((!newest || stream) && after < floor) fail(410, 'event_cursor_expired');
    if (stream) {
      c.res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }); c.res.write(': connected\n\n');
      let cursor = after;
      for (const event of events) if (BigInt(event.cursor) > after) { writeEvent(c.res, event); cursor = BigInt(event.cursor); }
      streams.set(c.res, cursor); c.res.on('close', () => streams.delete(c.res)); return;
    }
    const limit = Number(c.q.get('limit') ?? 100);
    if (!Number.isInteger(limit) || limit < 0) fail(400, 'invalid_request');
    const items = newest ? limit === 0 ? [] : events.slice(-limit) : events.filter(e => BigInt(e.cursor) > after).slice(0, limit);
    return { items, nextCursor: items.at(-1)?.cursor ?? String(after) };
  };
  for (const path of ['/events', '/event-log']) r('GET', path, 'read', c => eventRoute(c, (c.req.headers.accept ?? '').split(',').some(v => v.trim().split(';')[0] === 'text/event-stream')));
  r('GET', '/events/stream', 'read', c => eventRoute(c, true));
  r('POST', '/consumers/{consumer}/ack', 'read', c => { check(c.body, 'EventAckRequest'); decimal(c.body.cursor); acks.set(c.p.consumer, c.body.cursor); return { cursor: c.body.cursor, messageReadStateChanged: false }; });
  for (const [path, map] of [['contacts', contacts], ['groups', groups], ['messages', messages]] as const) {
    r('GET', `/${path}`, 'read', c => page([...map.values()], c.q));
    r('GET', `/${path}/{id}`, 'read', c => get(map, c.p.id));
  }
  const threads = () => [...new Set([...contacts.keys(), ...groups.keys(), ...[...messages.values()].map(m => m.threadId)])].map(threadId => ({ id: threadId, accountId, peerId: threadId, kind: threadId.endsWith('@chatroom') ? 'group' : 'direct', displayName: contacts.get(threadId)?.displayName ?? groups.get(threadId)?.displayName ?? threadId, unreadCount: 0, muted: false, pinned: false, readStateVersion: 'fixture-1', avatarMembers: [], history: { partial: true, localMessageCount: null }, lastMessage: null }));
  r('GET', '/threads', 'read', c => page(threads(), c.q));
  r('GET', '/threads/{id}', 'read', c => threads().find(t => t.id === c.p.id) ?? fail(404, 'not_found'));
  r('GET', '/threads/{thread}/messages', 'read', c => page([...messages.values()].filter(m => m.threadId === c.p.thread).reverse(), c.q));
  r('GET', '/groups/{room}/members', 'read', c => { get(groups, c.p.room); return page([...(members.get(c.p.room)?.values() ?? [])], c.q); });
  r('GET', '/groups/{id}/members/{username}', 'read', c => {
    get(groups, c.p.id); const m = members.get(c.p.id)?.get(c.p.username);
    return { groupId: c.p.id, username: c.p.username, state: m ? 'present' : 'unconfirmed', member: m ?? null, coverage: 'cached' };
  });
  r('GET', '/contact-requests', 'read', c => ({ ...page([...contactRequests.values()].filter(v => (!c.q.has('direction') || c.q.get('direction') === v.direction) && (!c.q.has('actionable') || (c.q.get('actionable') === 'true') === v.actionable)), c.q), pendingIncomingCount: [...contactRequests.values()].filter(v => v.direction === 'incoming' && v.actionable).length }));
  r('GET', '/contact-requests/{id}', 'read', c => get(contactRequests, c.p.id));
  r('POST', '/contact-requests/{id}/accept', 'admin', c => {
    check(c.body, 'NativeContactRequestAccept');
    return keyed(c, 'contact', () => {
      const request = get(contactRequests, c.p.id);
      if (request.version !== c.body.expectedVersion) fail(412, 'stale_contact_request');
      if (!request.actionable) fail(409, 'contact_request_not_actionable');
      return operation('contact_mutation', () => { Object.assign(request, { state: 'contact', isContact: true, actionable: false, attention: false }); seed({ contacts: [{ id: request.peerId, nickname: request.displayName }] }); emit('contact.updated', { contactId: request.peerId }); });
    });
  }, 202);
  const groupOp = (c: Context, schema: string | null, effect: () => void) => {
    if (schema) check(c.body, schema);
    return keyed(c, 'group', () => operation('group_mutation', () => { effect(); emit('group.updated', { groupId: c.p.id ?? c.p.room }); }));
  };
  r('POST', '/groups', 'admin', c => groupOp(c, 'NativeGroupCreateRequest', () => { const room = `${10000000000 + ++counter}@chatroom`; seed({ groups: [{ id: room, name: c.body.name }], members: { [room]: c.body.members.map((m: string) => ({ id: m })) } }); }), 202);
  r('PATCH', '/groups/{id}', 'admin', c => { const g = get(groups, c.p.id); return groupOp(c, 'NativeGroupNameRequest', () => Object.assign(g, { name: c.body.name, displayName: g.remark || c.body.name })); }, 202);
  r('POST', '/groups/{id}/leave', 'admin', c => { const g = get(groups, c.p.id); return groupOp(c, null, () => { g.isInGroup = false; }); }, 202);
  r('PUT', '/groups/{id}/my-name', 'admin', c => { const g = get(groups, c.p.id); return groupOp(c, 'NativeGroupMyNameRequest', () => { g.myDisplayName = c.body.displayName; const m = members.get(c.p.id)?.get(selfId); if (m) Object.assign(m, member({ ...m, roomDisplayName: c.body.displayName, mentionName: c.body.displayName || m.nickname, displayName: c.body.displayName || m.nickname })); }); }, 202);
  r('DELETE', '/groups/{id}/announcement', 'admin', c => { const g = get(groups, c.p.id); return groupOp(c, null, () => { g.announcement = null; }); }, 202);
  for (const method of ['POST', 'DELETE']) r(method, '/groups/{room}/members', 'admin', c => {
    get(groups, c.p.room);
    return groupOp(c, 'NativeGroupMembersRequest', () => { if (method === 'POST') seed({ members: { [c.p.room]: c.body.members.map((m: string) => ({ id: m })) } }); else for (const m of c.body.members) members.get(c.p.room)?.delete(m); });
  }, 202);
  r('GET', '/group-mutations/by-idempotency-key', 'admin', c => keys.get(`group:${c.q.get('key')}`)?.value ?? fail(404, 'not_found'));
  r('POST', '/messages/{id}/recall', 'send', c => {
    check(c.body, 'NativeRecallRequest');
    return keyed(c, 'recall', () => {
      const m = get(messages, c.p.id);
      if (!/^[1-9]\d*$/.test(c.body.serverId) || BigInt(c.body.serverId) > 18446744073709551615n) fail(400, 'invalid_recall_server_id');
      if (m.serverId !== c.body.serverId) fail(409, 'recall_target_changed');
      if (m.direction !== 'outgoing' || m.senderId !== selfId) fail(409, 'recall_target_unavailable');
      return operation('message_recall', () => { m.body = '[Message recalled]'; m.recall = { observedAt: now() }; emit('message.recalled', { messageId: m.id, threadId: m.threadId, serverId: m.serverId }); });
    });
  }, 202);
  r('POST', '/sends', 'send', c => {
    const media = ['image', 'file', 'video', 'voice'].includes(c.body.kind);
    check(c.body, media ? 'MediaSendRequest' : c.body.kind === 'share' ? 'ShareSendRequest' : 'NativeTextSendRequest');
    if (c.body.quote) c.require('read');
    return keyed(c, 'send', () => {
      if (media) { const source = get(uploads, c.body.sourceId, 'media_source_not_found'); return createJob({ sourceId: source.id, threadId: c.body.threadId, totalBytes: source.byteLength }); }
      const send = { id: id('send'), accountId, destination: c.body.threadId, state: 'queued', clientId: null, serverId: null, errorCode: null, localMessageId: null, createdAt: now() };
      sends.set(send.id, send); emit('send.updated', send); return send;
    });
  }, 202);
  r('GET', '/sends/by-idempotency-key', 'send', c => keys.get(`send:${c.q.get('key')}`)?.value ?? fail(404, 'not_found'));
  r('GET', '/sends/{id}', 'send', c => sends.get(c.p.id) ?? get(jobs, c.p.id));
  r('POST', '/sends/{id}/cancel', 'send', c => {
    const send = sends.get(c.p.id) ?? get(jobs, c.p.id);
    if (send.state !== 'queued') fail(409, 'send_cannot_cancel');
    return driveSend(send.id, 'cancelled');
  });
  r('POST', '/uploads', 'send', c => {
    const input = c.body;
    if (!Buffer.isBuffer(input.data)) fail(400, 'invalid_upload');
    const source = { id: id('source'), name: input.name, mediaType: input.mediaType, byteLength: input.data.length, sha256: hash(input.data), createdAt: now() };
    uploads.set(source.id, source); return source;
  }, 201);
  const messageAssets = (messageId: string) => {
    if (get(messages, messageId).recall) fail(410, 'message_recalled');
    return [...assets.values()].filter(a => a.messageId === messageId);
  };
  r('GET', '/avatars/{id}', 'media', c => {
    if (avatars.get(c.p.id) !== 'cached') fail(404, 'media_not_cached');
    c.res.writeHead(200, { 'content-type': 'image/png' }); c.res.end(fixturePng);
  });
  r('POST', '/avatars/{id}/refresh', 'media', c => {
    const op = operation('avatar_refresh', () => { if (avatars.get(c.p.id) === 'refreshable') avatars.set(c.p.id, 'cached'); });
    schedule(options.avatarRefreshMs ?? 20, () => { op.state = 'running'; driveOperation(op.id, 'succeeded', { representation: 'advertised_small' }); });
    return op;
  }, 202);
  r('GET', '/messages/{id}/media', 'media', c => ({ items: messageAssets(c.p.id) }));
  r('POST', '/messages/{id}/media-transfers', 'media', c => {
    check(c.body, 'MediaTransferRequest');
    if (c.body.messageId !== c.p.id) fail(400, 'message_identity_mismatch');
    const list = messageAssets(c.p.id);
    const asset = (c.body.assetId ? list.find(a => a.id === c.body.assetId) : c.body.quality && c.body.quality !== 'best' ? list.find(a => a.variant === c.body.quality) : list.find(a => a.variant !== 'encoded')) ?? fail(404, 'media_asset_not_found');
    if (asset.state === 'expired') fail(410, 'media_expired');
    if (asset.state === 'unsupported') fail(409, 'unsupported_media');
    const job = createJob({ kind: 'download', assetId: asset.id }); asset.jobId = job.id; return job;
  }, 202);
  r('GET', '/media/{id}', 'media', c => { const a = get(assets, c.p.id, 'media_asset_not_found'); if (a.messageId) messageAssets(a.messageId); return a; });
  r('GET', '/media/{id}/content', 'media', c => {
    const asset = get(assets, c.p.id, 'media_asset_not_found'); if (asset.messageId) messageAssets(asset.messageId);
    if (asset.state === 'expired') fail(410, 'media_expired');
    if (asset.state !== 'available') fail(409, 'media_not_available');
    const content = bytes.get(asset.id)!;
    c.res.writeHead(200, { 'content-type': asset.contentType, 'content-length': content.length, 'cache-control': 'private, no-store' }); c.res.end(content);
  });
  const jobScope = (c: Context) => { const job = get(jobs, c.p.id); c.require(job.kind === 'send' ? 'send' : 'media'); return job; };
  r('GET', '/jobs/{id}', undefined, c => jobScope(c));
  r('POST', '/jobs/{id}/cancel', undefined, c => { const job = jobScope(c); return driveJob(job.id, 'cancelled', { cancelRequested: true }); });
  r('POST', '/jobs/{id}/retry', undefined, c => {
    const job = jobScope(c);
    if (job.state !== 'failed' || !job.retryable || job.attempts >= 3) fail(409, 'media_job_not_retryable');
    return driveJob(job.id, 'queued', { phase: 'queued', attempts: job.attempts + 1, reason: null });
  }, 202);
  const parseBody = async (req: IncomingMessage) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks); if (!raw.length) return {};
    if ((req.headers['content-type'] ?? '').startsWith('multipart/form-data')) {
      const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(req.headers['content-type']!)?.slice(1).find(Boolean);
      if (!boundary) fail(400, 'invalid_upload');
      const parts = raw.toString('latin1').split(`--${boundary}`).slice(1, -1);
      if (parts.length !== 1) fail(400, 'invalid_upload');
      const part = parts[0], split = part.indexOf('\r\n\r\n'), headers = part.slice(0, split);
      if (split < 0 || !/name="file"(?:;|\r\n)/i.test(headers)) fail(400, 'invalid_upload');
      return { name: /filename="([^"]*)"/i.exec(headers)?.[1] ?? 'attachment', mediaType: /content-type: ([^\r\n]+)/i.exec(headers)?.[1] ?? 'application/octet-stream', data: Buffer.from(part.slice(split + 4, -2), 'latin1') };
    }
    try { const value = JSON.parse(raw.toString('utf8')); if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'invalid_request'); return value; } catch { fail(400, 'invalid_request'); }
  };
  const server = createServer(async (req, res) => {
    let record: RequestRecord | undefined;
    try {
      const url = new URL(req.url!, 'http://127.0.0.1');
      const safeHeaders = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !/authorization|cookie|token|secret|api-key/i.test(k)));
      record = { method: req.method!, path: url.pathname, query: Object.fromEntries([...url.searchParams].filter(([k]) => !/token|secret/i.test(k))), headers: safeHeaders, body: null, unknownRoute: false }; requests.push(record);
      const matched = routes.find(r => r.method === req.method && r.regex.test(url.pathname));
      record.unknownRoute = !matched;
      const body = await parseBody(req); record.body = body.data instanceof Buffer ? { ...body, data: { base64: body.data.toString('base64'), byteLength: body.data.length } } : copy(body);
      const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
      const grant = bearer ? tokens[bearer] : undefined; if (!grant) fail(401, 'unauthorized');
      const scopes = Array.isArray(grant) ? grant : grant.scopes;
      const allowedAccounts = Array.isArray(grant) ? ['*'] : grant.accounts ?? ['*'];
      const require = (scope: Scope) => { if (!scopes.includes(scope) || (!allowedAccounts.includes('*') && !allowedAccounts.includes(accountId))) fail(403, 'forbidden'); };
      if (!matched) fail(404, 'not_found');
      const captures = matched.regex.exec(url.pathname)!;
      const p = Object.fromEntries(matched.keys.map((k, i) => [k, decodeURIComponent(captures[i + 1])]));
      if (p.a && !accountExists) fail(404, 'account_not_found');
      if (p.a && p.a !== accountId && p.a !== account.alias) fail(404, 'account_not_found');
      if (matched.scope) require(matched.scope);
      const relativePath = url.pathname.replace(/^\/v1\/accounts\/[^/]+/, '');
      const fault = faults.find(f => (f.times ?? 1) > 0 && (!f.method || f.method === req.method) && (!f.path || [url.pathname, relativePath].some(p => new RegExp('^' + f.path!.split('*').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(p))));
      if (fault) {
        fault.times = (fault.times ?? 1) - 1;
        if (fault.latencyMs) await new Promise<void>(resolve => {
          const finish = () => { closeListeners.delete(finish); resolve(); };
          closeListeners.add(finish); schedule(fault.latencyMs!, finish);
        });
        if (closed) return;
        if (fault.disconnect) { res.destroy(); return; }
        if (fault.status) { res.writeHead(fault.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(fault.body ?? { error: { code: fault.code ?? 'operation_failed' } })); return; }
      }
      const result = await matched.handle({ req, res, p, q: url.searchParams, body, require });
      if (fault?.sendState && req.method === 'POST' && relativePath === '/sends') schedule(0, () => driveSend(result.id, fault.sendState!, { errorCode: fault.sendState === 'needs_review' ? 'send_outcome_unknown' : null }));
      if (!res.headersSent) { res.writeHead(matched.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(result)); }
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      const failure = error instanceof HttpError ? error : new HttpError(500, 'operation_failed');
      res.writeHead(failure.status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: failure.code } }));
    }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port ?? 0, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
  const address = server.address() as { port: number };
  const control = {
    seed, seedMedia, emit, commitMessage, updateMessage, driveSend, driveJob, driveOperation, setConnection,
    /** Patch account resource fields (e.g. contactSyncReady) and emit account.updated. */
    patchAccount: (patch: JsonObject) => { Object.assign(account, patch); emit('account.updated', account); return copy(account); },
    onClose: (listener: () => void) => { closeListeners.add(listener); return () => closeListeners.delete(listener); },
    fault: (fault: Fault) => { faults.push(copy(fault)); },
    clearFaults: () => { faults.length = 0; },
    disconnectSse: () => { for (const [res] of streams) res.end(); streams.clear(); },
    expireCursor: () => { floor = ++sequence; events.length = 0; expireStreams(); },
    delayMessage: (input: JsonObject, settings: { commitMs: number; updateMs?: number; patch?: JsonObject; origin?: string }) => {
      schedule(settings.commitMs, () => commitMessage(input, settings.origin));
      if (settings.updateMs !== undefined) schedule(settings.updateMs, () => updateMessage(input.id, settings.patch ?? {}));
    },
    snapshot: () => copy({ account, events, contacts: [...contacts.values()], groups: [...groups.values()], messages: [...messages.values()], sends: [...sends.values()], jobs: [...jobs.values()], operations: [...operations.values()], acks: Object.fromEntries(acks), streamCount: streams.size }),
  };
  return {
    url: `http://127.0.0.1:${address.port}`, accountId, token, control, requests,
    routes: routes.map(({ method, path }) => ({ method, path })),
    close: async () => {
      closed = true;
      for (const listener of closeListeners) listener(); closeListeners.clear();
      for (const [timer] of timers) clearTimeout(timer); timers.clear();
      control.disconnectSse(); server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
export type FakeAgentWechat = Awaited<ReturnType<typeof createFakeAgentWechat>>;
export { loadScenario, replayScenario } from './scenario.ts';
