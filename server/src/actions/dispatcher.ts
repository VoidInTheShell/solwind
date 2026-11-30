import type { NativeClient, Entity } from '../native/client.ts';
import type { Store, SendRecord, SendPayload } from '../store/sqlite.ts';
export type ActionResponse = { status: string; retcode: number; data: unknown; message?: string; wording?: string; echo?: unknown };
type Receipt = { message_id: number | null; idempotency_key?: string; state?: string; wechat: { idempotency_key?: string; state?: string; native_send_id?: string | null; recipient_delivery_confirmed?: boolean; pending?: boolean } };
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (v: object, k: string) => Object.hasOwn(v, k);
export class ActionError extends Error {
  code: string; retcode: number; data: unknown;
  constructor(code: string, retcode = 1400, data: unknown = null) { super(code); this.code = code; this.retcode = retcode; this.data = data; }
}
function fail(code: string, retcode?: number, data?: unknown): never { throw new ActionError(code, retcode, data); }
function id(value: unknown) {
  if (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value)) value = Number(value);
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) fail('invalid_id');
  return value;
}
export function timestamp(value: unknown) {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000);
}
export function textContent(message: unknown, autoEscape: unknown = false) {
  if (autoEscape === 'true' || autoEscape === '1') autoEscape = true;
  if (autoEscape === 'false' || autoEscape === '0') autoEscape = false;
  if (autoEscape !== false && autoEscape !== true) fail('invalid_auto_escape');
  let text;
  if (typeof message === 'string') {
    if (!autoEscape && message.includes('[CQ:')) fail('unsupported_message_segment', 1400);
    text = autoEscape ? message : message.replaceAll('&#91;', '[').replaceAll('&#93;', ']').replaceAll('&amp;', '&');
  } else if (Array.isArray(message)) {
    if (message.length > 1024 || message.some(s => !object(s) || s.type !== 'text' || !object(s.data)
      || typeof s.data.text !== 'string' || Object.keys(s).some(k => !['type', 'data'].includes(k))
      || Object.keys(s.data).some(k => k !== 'text'))) fail('unsupported_message_segment');
    text = message.map(s => s.data.text).join('');
  } else fail('invalid_message');
  if (!text || !text.isWellFormed() || text.includes('\0') || Buffer.byteLength(text) > 65536) fail('invalid_text');
  return text;
}
export const escapeCQ = (text: string) => text.replaceAll('&', '&amp;').replaceAll('[', '&#91;').replaceAll(']', '&#93;');

export class Actions {
  declare client: NativeClient; declare store: Store; declare accountId: string; declare ownUsername: string; declare selfId: number;
  declare status: () => { good: boolean; online: boolean }; declare verify: () => Promise<unknown>; declare signal: AbortSignal; declare sendTimeoutMs: number;
  inflight: Map<string, Promise<Receipt>>; active: Set<Promise<ActionResponse>>;
  constructor({ client, store, accountId, ownUsername, selfId, status, verify, signal, sendTimeoutMs = 30000 }: { client: NativeClient; store: Store; accountId: string; ownUsername: string; selfId: number; status: () => { good: boolean; online: boolean }; verify: () => Promise<unknown>; signal: AbortSignal; sendTimeoutMs?: number }) {
    Object.assign(this, { client, store, accountId, ownUsername, selfId, status, verify, signal, sendTimeoutMs });
    this.inflight = new Map();
    this.active = new Set();
  }
  peer(kind: string, value: unknown) {
    const native = this.store.nativePeer(kind, id(value));
    if (!native) fail('unknown_id', 1400);
    return native;
  }
  userInfo(contact: Entity) {
    if (typeof contact.id !== 'string' || !contact.id || contact.id.endsWith('@chatroom')) fail('invalid_backend_contact', 1500);
    return { user_id: this.store.peer('user', contact.id), nickname: contact.nickname ?? contact.displayName ?? contact.id,
      remark: contact.remark ?? '', wechat: { native_id: contact.id, relation: contact.relation ?? 'unknown' } };
  }
  groupInfo(group: Entity) {
    if (typeof group.id !== 'string' || !group.id.endsWith('@chatroom')) fail('unsupported_group_namespace', 1400);
    // The native catalog does not provide a guaranteed member count. Do not fabricate one.
    return { group_id: this.store.peer('group', group.id), group_name: group.displayName ?? group.name ?? group.id,
      wechat: { native_id: group.id, member_count_known: false } };
  }
  async sender(message: Entity) {
    const sender: { user_id: number; nickname: string; card?: string } = { user_id: this.store.peer('user', message.senderId), nickname: message.senderId };
    if (message.threadId.endsWith('@chatroom')) {
      // Saved member data is optional enrichment. An incomplete list or failed
      // lookup must not stop intake or hide an otherwise usable text message.
      let member;
      try { member = await this.client.groupMember(message.threadId, message.senderId, this.signal); } catch { /* Use the native ID. */ }
      sender.nickname = member?.nickname || message.senderId;
      sender.card = member?.roomDisplayName || member?.nickname || message.senderId;
    }
    return sender;
  }
  async messageView(message: Entity) {
    if (message.accountId !== this.accountId || typeof message.id !== 'string' || typeof message.threadId !== 'string') fail('backend_identity_mismatch', 1500);
    if (message.recall || message.type !== 1 || typeof message.body !== 'string' || !message.senderId) fail('unsupported_or_recalled_message', 1400);
    const group = message.threadId.endsWith('@chatroom');
    return { time: timestamp(message.createdAt), message_type: group ? 'group' : 'private',
      message_id: this.store.message(message.id), real_id: this.store.message(message.id),
      message: [{ type: 'text', data: { text: message.body } }], raw_message: escapeCQ(message.body),
      sender: await this.sender(message),
      ...(group ? { group_id: this.store.peer('group', message.threadId) } : {}),
      wechat: { native_message_id: message.id, thread_id: message.threadId, server_id: message.serverId } };
  }
  async dispatch(request: unknown) {
    const task = this.execute(request);
    this.active.add(task);
    try { return await task; } finally { this.active.delete(task); }
  }
  async idle() { await Promise.allSettled([...this.active]); }
  async execute(request: unknown): Promise<ActionResponse> {
    let result: ActionResponse;
    try {
      if (!object(request) || typeof request.action !== 'string' || (request.params !== undefined && !object(request.params))) fail('invalid_request');
      const params = request.params ?? {};
      const data = await this.invoke(request.action, params);
      result = { status: 'ok', retcode: 0, data };
    } catch (error) {
      const known = error instanceof ActionError;
      const code = known ? (error as { code: string }).code : (['idempotency_conflict', 'invalid_input'].includes((error as { code: string }).code) ? (error as { code: string }).code : 'backend_unavailable');
      result = { status: 'failed', retcode: known ? error.retcode : code === 'backend_unavailable' ? 1500 : 1400,
        data: known ? error.data : null, message: code === 'send_pending' ? 'Upstream is still processing. Query wechat_get_send_status with this key; do not resend.' : code === 'send_uncertain' ? 'The send outcome is unknown. Query wechat_get_send_status and review; do not resend.' : code, wording: code };
    }
    if (object(request) && own(request, 'echo')) result.echo = request.echo;
    return result;
  }
  async invoke(action: string, p: Record<string, unknown>): Promise<unknown> {
    switch (action) {
      case 'get_status': return this.status();
      case 'get_version_info': return { app_name: 'agent-wechat-onebot', app_version: '0.1.0', protocol_version: 'v11' };
      case 'get_login_info': return { user_id: this.selfId, nickname: this.ownUsername };
      case 'can_send_image': case 'can_send_record': return { yes: false };
      case 'get_friend_list': {
        const contacts = await this.client.list('contacts', this.signal);
        // Native relation does not universally establish friendship; this is a cached contact catalog.
        return contacts.filter(c => !c.id.endsWith('@chatroom')).map(c => this.userInfo(c));
      }
      case 'get_stranger_info': return this.userInfo(await this.client.contact(this.peer('user', p.user_id), this.signal));
      case 'get_group_list': return (await this.client.list('groups', this.signal)).map(g => this.groupInfo(g));
      case 'get_group_info': return this.groupInfo(await this.client.group(this.peer('group', p.group_id), this.signal));
      case 'get_msg': {
        const native = this.store.nativeMessage(id(p.message_id));
        if (!native) fail('unknown_id', 1400);
        return this.messageView(await this.client.message(native, this.signal));
      }
      case 'send_private_msg': case 'send_group_msg': case 'send_msg': return this.sendText(action, p);
      case 'wechat_get_send_status': {
        const key = this.sendKey(p.idempotency_key);
        const record = this.store.send(key)!;
        if (!record) fail('send_not_found', 1404);
        return this.inspect(key, record.payload);
      }
      case 'wechat_get_capabilities': return { text: true, images: false, files: false, voice: false, video: false,
        mentions: false, quoted_replies: false, recall: false, group_management: false,
        cached_contacts_not_verified_friends: true, group_member_counts: false, single_account: true };
      default: fail('unsupported_action', 1404);
    }
  }
  sendKey(value: unknown) {
    if (typeof value !== 'string' || !/^[\x21-\x7e]{1,160}$/.test(value)) fail('invalid_idempotency_key');
    return value;
  }
  async sendText(action: string, p: Record<string, unknown>) {
    let kind;
    if (action === 'send_private_msg') kind = 'user';
    else if (action === 'send_group_msg') kind = 'group';
    else if (p.message_type === 'private') kind = 'user';
    else if (p.message_type === 'group') kind = 'group';
    else if (p.message_type !== undefined) fail('invalid_message_type');
    else if (p.group_id !== undefined && p.user_id === undefined) kind = 'group';
    else if (p.user_id !== undefined && p.group_id === undefined) kind = 'user';
    else fail('ambiguous_message_target');
    // Reject unsupported overrides instead of silently sending a different message.
    const allowed = new Set(['user_id', 'group_id', 'message_type', 'message', 'auto_escape', 'idempotency_key']);
    if (Object.keys(p).some(k => !allowed.has(k)) || (p.message_type !== undefined && p.message_type !== (kind === 'group' ? 'group' : 'private'))
      || (kind === 'group' && p.user_id !== undefined) || (kind === 'user' && p.group_id !== undefined)) fail('invalid_send_parameters');
    const threadId = this.peer(kind, kind === 'group' ? p.group_id : p.user_id);
    const text = textContent(p.message, p.auto_escape);
    const key = p.idempotency_key === undefined ? randomUUID() : this.sendKey(p.idempotency_key);
    const payload = { threadId, text };
    const record = this.store.beginSend(key, payload)!;
    if (this.inflight.has(key)) return this.inflight.get(key)!;
    if (record.state === 'conflict') fail('idempotency_conflict', 1400, { idempotency_key: key });
    if (record.state === 'accepted' && record.messageId) return this.receipt(record!);
    // prepared is definitely unsent: inflight is committed synchronously BEFORE every POST.
    const task = this.perform(key, payload, record.state === 'prepared');

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => {
      const row = this.store.send(key)!;
      const state = row.nativeSendId ? 'inflight' : 'needs_review';
      if (state === 'needs_review') this.store.updateSend(key, { state, errorCode: 'send_uncertain' });
      reject(new ActionError(state === 'inflight' ? 'send_pending' : 'send_uncertain', 1504, { message_id: null, idempotency_key: key, state, wechat_message_ids: [] }));
    }, this.sendTimeoutMs); });
    void task.finally(() => this.inflight.delete(key)).catch(() => {});
    const bounded = Promise.race([task, timeout]);
    this.inflight.set(key, bounded);
    try { return await bounded; } finally { clearTimeout(timer); }
  }
  receipt(record: SendRecord) {
    return { message_id: record.messageId, wechat: { idempotency_key: record.key, state: 'accepted',
      native_send_id: record.nativeSendId, recipient_delivery_confirmed: false } };
  }
  uncertain(key: string, code = 'send_outcome_unknown'): never {
    this.store.updateSend(key, { state: 'needs_review', errorCode: code });
    fail('send_uncertain', 1504, { message_id: null, idempotency_key: key, state: 'needs_review', wechat_message_ids: [] });
  }
  pending(key: string, intent: Entity, code = 'send_pending') {
    if (!['accepted', 'failed', 'cancelled', 'needs_review'].includes(this.store.send(key)!.state)) this.store.updateSend(key, { state: 'inflight', nativeSendId: intent.id, errorCode: code });
    return fail('send_pending', 1504, { message_id: null, idempotency_key: key, state: 'inflight', wechat_message_ids: [] });
  }
  async perform(key: string, payload: SendPayload, fresh: boolean) {
    try { await this.verify(); }
    catch (error) {
      if ((error as { code: string }).code === 'backend_identity_mismatch' || (error as { code: string }).code === 'binding_mismatch') fail('backend_identity_mismatch', 1500, { idempotency_key: key });
      fail('account_not_ready', 1503, { idempotency_key: key });
    }
    if (!this.status().good || !this.status().online) fail('account_not_ready', 1503, { idempotency_key: key });
    let intent;
    if (fresh) {
      this.store.updateSend(key, { state: 'inflight' });
      try { intent = await this.client.sendText(payload.threadId, payload.text, key, this.signal); }
      catch (error) {
        if ((error as { code: string }).code === 'idempotency_conflict') {
          this.store.updateSend(key, { state: 'conflict', errorCode: 'idempotency_conflict' });
          fail('idempotency_conflict', 1400, { idempotency_key: key });
        }
        return this.uncertain(key);
      }
    } else {
      // Recovery is read-only: a crash or lost POST response never triggers a second POST.
      try { intent = await this.client.sendByKey(key, this.signal); }
      catch { return this.uncertain(key); }
    }
    return this.settle(key, payload, intent, true);
  }
  async inspect(key: string, payload: SendPayload) {
    if (!['prepared', 'conflict'].includes(this.store.send(key)!.state)) {
      // Status is a successful read even when reconciliation finds a failed or
      // uncertain send. Keep the durable result that settle/uncertain records.
      try {
        let intent;
        try { intent = await this.client.sendByKey(key, this.signal); }
        catch {
          this.store.updateSend(key, { state: 'needs_review', errorCode: 'send_outcome_unknown' });
          return this.sendStatus(key);
        }
        await this.settle(key, payload, intent, false);
      } catch (error) { if (!(error instanceof ActionError)) throw error; }
    }
    return this.sendStatus(key);
  }
  sendStatus(key: string) {
    const record = this.store.send(key)!;
    return { message_id: record.messageId, idempotency_key: key, state: record.state,
      wechat: { idempotency_key: key, state: record.state, native_send_id: record.nativeSendId,
        recipient_delivery_confirmed: false, pending: record.state === 'inflight' } };
  }
  async settle(key: string, payload: SendPayload, intent: Entity, wait: boolean): Promise<Receipt> {
    const deadline = Date.now() + (wait ? this.sendTimeoutMs : 0);
    const budget = wait ? AbortSignal.timeout(this.sendTimeoutMs) : null;
    const signal = budget ? AbortSignal.any([this.signal, budget].filter(Boolean)) : this.signal;
    while (true) {
      if ((intent.kind === 'send' ? intent.threadId : intent.destination) !== payload.threadId || intent.accountId !== this.accountId) return this.uncertain(key, 'send_identity_mismatch');
      if (['failed', 'cancelled', 'expired', 'unsupported'].includes(intent.state)) {
        this.store.updateSend(key, { state: intent.state, nativeSendId: intent.id, errorCode: 'native_send_failed' });
        fail('native_send_failed', 1500, { idempotency_key: key, state: intent.state });
      }
      if (intent.state === 'needs_review') return this.uncertain(key);
      this.store.updateSend(key, { nativeSendId: intent.id });
      const localMessageId = intent.kind === 'send' ? intent.result?.messageIds?.[0] : intent.localMessageId;
      if (wait && Date.now() >= deadline) return this.pending(key, intent);
      if (intent.state === 'accepted' && typeof localMessageId === 'string' && localMessageId) {
        let projected;
        try { projected = await this.client.message(localMessageId, signal); }
        catch { return this.pending(key, intent, 'send_projection_pending'); }
        if (projected.threadId !== payload.threadId || projected.direction !== 'outgoing'
          || projected.senderId !== this.ownUsername || projected.type !== 1 || projected.body !== payload.text) {
          return this.uncertain(key, 'send_payload_mismatch');
        }
        const record = this.store.updateSend(key, { state: 'accepted', messageId: this.store.message(localMessageId), errorCode: null });
        return this.receipt(record!);
      }
      if (!wait || Date.now() >= deadline) return this.pending(key, intent, intent.state === 'accepted' ? 'send_projection_pending' : 'send_pending');
      await delay(Math.min(200, deadline - Date.now()), undefined, { signal: this.signal });
      if (Date.now() >= deadline) return this.pending(key, intent);
      try { intent = await (intent.kind === 'send' ? this.client.sendJob(intent.id, signal) : this.client.send(intent.id, signal)); }
      catch { return budget?.aborted ? this.pending(key, intent) : this.uncertain(key); }
    }
  }
}
