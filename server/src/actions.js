import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (v, k) => Object.hasOwn(v, k);
export class ActionError extends Error {
  constructor(code, retcode = 1400, data = null) { super(code); this.code = code; this.retcode = retcode; this.data = data; }
}
const fail = (code, retcode, data) => { throw new ActionError(code, retcode, data); };
function id(value) {
  if (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value <= 0) fail('invalid_id');
  return value;
}
export function timestamp(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000);
}
export function textContent(message, autoEscape = false) {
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
export const escapeCQ = text => text.replaceAll('&', '&amp;').replaceAll('[', '&#91;').replaceAll(']', '&#93;');

export class Actions {
  constructor({ client, store, accountId, ownUsername, selfId, status, verify, signal, sendTimeoutMs = 30000 }) {
    Object.assign(this, { client, store, accountId, ownUsername, selfId, status, verify, signal, sendTimeoutMs });
    this.inflight = new Map();
    this.active = new Set();
  }
  peer(kind, value) {
    const native = this.store.nativePeer(kind, id(value));
    if (!native) fail('unknown_id_use_list_or_incoming_event', 1404);
    return native;
  }
  userInfo(contact) {
    if (typeof contact.id !== 'string' || !contact.id || contact.id.endsWith('@chatroom')) fail('invalid_backend_contact', 1500);
    return { user_id: this.store.peer('user', contact.id), nickname: contact.nickname ?? contact.displayName ?? contact.id,
      remark: contact.remark ?? '', wechat: { native_id: contact.id, relation: contact.relation ?? 'unknown' } };
  }
  groupInfo(group) {
    if (typeof group.id !== 'string' || !group.id.endsWith('@chatroom')) fail('unsupported_group_namespace', 1400);
    // The native catalog does not provide a guaranteed member count. Do not fabricate one.
    return { group_id: this.store.peer('group', group.id), group_name: group.displayName ?? group.name ?? group.id,
      wechat: { native_id: group.id, member_count_known: false } };
  }
  async sender(message) {
    const sender = { user_id: this.store.peer('user', message.senderId), nickname: message.senderId };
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
  async messageView(message) {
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
  async dispatch(request) {
    const task = this.execute(request);
    this.active.add(task);
    try { return await task; } finally { this.active.delete(task); }
  }
  async idle() { await Promise.allSettled([...this.active]); }
  async execute(request) {
    let result;
    try {
      if (!object(request) || typeof request.action !== 'string' || (request.params !== undefined && !object(request.params))) fail('invalid_request');
      const params = request.params ?? {};
      const data = await this.invoke(request.action, params);
      const pendingSend = ['send_private_msg', 'send_group_msg', 'send_msg'].includes(request.action) && data.wechat?.pending === true;
      result = { status: pendingSend ? 'async' : 'ok', retcode: pendingSend ? 1 : 0, data };
    } catch (error) {
      const known = error instanceof ActionError;
      const code = known ? error.code : (['idempotency_conflict', 'invalid_input'].includes(error.code) ? error.code : 'backend_unavailable');
      result = { status: 'failed', retcode: known ? error.retcode : code === 'backend_unavailable' ? 1500 : 1400,
        data: known ? error.data : null, message: code, wording: code };
    }
    if (object(request) && own(request, 'echo')) result.echo = request.echo;
    return result;
  }
  async invoke(action, p) {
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
        if (!native) fail('message_not_found', 1404);
        return this.messageView(await this.client.message(native, this.signal));
      }
      case 'send_private_msg': case 'send_group_msg': case 'send_msg': return this.sendText(action, p);
      case 'get_wechat_send_status': {
        const key = this.sendKey(p.idempotency_key);
        const record = this.store.send(key);
        if (!record) fail('send_not_found', 1404);
        return this.inspect(key, record.payload);
      }
      case 'get_wechat_capabilities': return { text: true, images: false, files: false, voice: false, video: false,
        mentions: false, quoted_replies: false, recall: false, group_management: false,
        cached_contacts_not_verified_friends: true, group_member_counts: false, single_account: true };
      default: fail('unsupported_action', 1404);
    }
  }
  sendKey(value) {
    if (typeof value !== 'string' || !/^[\x21-\x7e]{1,160}$/.test(value)) fail('invalid_idempotency_key');
    return value;
  }
  async sendText(action, p) {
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
    const record = this.store.beginSend(key, payload);
    if (this.inflight.has(key)) return this.inflight.get(key);
    if (record.state === 'conflict') fail('idempotency_conflict', 1400, { idempotency_key: key });
    if (record.state === 'accepted' && record.messageId) return this.receipt(record);
    // prepared is definitely unsent: inflight is committed synchronously BEFORE every POST.
    const task = this.perform(key, payload, record.state === 'prepared');
    this.inflight.set(key, task);
    try { return await task; } finally { this.inflight.delete(key); }
  }
  receipt(record) {
    return { message_id: record.messageId, wechat: { idempotency_key: record.key, state: 'accepted',
      native_send_id: record.nativeSendId, recipient_delivery_confirmed: false } };
  }
  uncertain(key, code = 'send_outcome_unknown') {
    this.store.updateSend(key, { state: 'needs_review', errorCode: code });
    fail(code, 1504, { idempotency_key: key, needs_review: true });
  }
  pending(key, intent, code = 'send_pending') {
    this.store.updateSend(key, { state: 'inflight', nativeSendId: intent.id, errorCode: code });
    return { message_id: null, idempotency_key: key, state: intent.state, wechat: { pending: true } };
  }
  async perform(key, payload, fresh) {
    try { await this.verify(); }
    catch (error) {
      if (error.code === 'backend_identity_mismatch' || error.code === 'binding_mismatch') fail('backend_identity_mismatch', 1500, { idempotency_key: key });
      fail('account_not_ready', 1503, { idempotency_key: key });
    }
    if (!this.status().good || !this.status().online) fail('account_not_ready', 1503, { idempotency_key: key });
    let intent;
    if (fresh) {
      this.store.updateSend(key, { state: 'inflight' });
      try { intent = await this.client.sendText(payload.threadId, payload.text, key, this.signal); }
      catch (error) {
        if (error.code === 'idempotency_conflict') {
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
  async inspect(key, payload) {
    if (!['prepared', 'conflict'].includes(this.store.send(key).state)) {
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
  sendStatus(key) {
    const record = this.store.send(key);
    return { message_id: record.messageId, idempotency_key: key, state: record.state,
      wechat: { idempotency_key: key, state: record.state, native_send_id: record.nativeSendId,
        recipient_delivery_confirmed: false, pending: record.state === 'inflight' } };
  }
  async settle(key, payload, intent, wait) {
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
        return this.receipt(record);
      }
      if (!wait || Date.now() >= deadline) return this.pending(key, intent, intent.state === 'accepted' ? 'send_projection_pending' : 'send_pending');
      await delay(Math.min(200, deadline - Date.now()), undefined, { signal: this.signal });
      if (Date.now() >= deadline) return this.pending(key, intent);
      try { intent = await (intent.kind === 'send' ? this.client.sendJob(intent.id, signal) : this.client.send(intent.id, signal)); }
      catch { return budget?.aborted ? this.pending(key, intent) : this.uncertain(key); }
    }
  }
}
