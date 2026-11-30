import { createHash, randomUUID } from 'node:crypto';
import type { NativePort, NativeSendResponse } from '../contract/native.ts';
import type { StorePort, StoreBinding, InvocationIdentity, ActionDispatcher, SendIntentRow } from '../contract/store.ts';
import type { EndpointConfig } from '../contract/config.ts';
import type { ActionRequest, ActionResponse, ActionName, CapabilityResult, SendPendingData, SendStatusResult } from '../contract/onebot.ts';
import { normalizeOutgoingMessage, planOutboundParts, parseOneBotId, MessageValidationError } from '../message/index.ts';
import { TextEventConverter } from '../inbound/converter.ts';

const actions: ActionName[] = ['get_login_info', 'get_status', 'get_version_info', 'send_private_msg', 'send_group_msg', 'send_msg', 'get_msg', 'wechat_resolve_id', 'wechat_get_send_status', 'wechat_get_capabilities'];
const unsupported = ['set_group_ban', 'set_group_whole_ban', 'set_group_admin', 'send_group_forward_msg', 'send_private_forward_msg', 'send_poke'];
function fail(wording: string, message: string, retcode: 1400 | 1403 | 1404 | 1500 | 1503 | 1504 = 1400): never { throw new MessageValidationError(wording, message, retcode); }
export interface DispatcherOptions {
  native: NativePort; store: StorePort; binding: StoreBinding;
  endpoint: (id: string) => EndpointConfig; panelEndpoint: EndpointConfig;
  sendTimeoutMs: number; version?: string;
}
export class OneBotDispatcher implements ActionDispatcher {
  readonly converter: TextEventConverter;
  readonly active = new Map<string, Promise<unknown>>();
  readonly options: DispatcherOptions;
  constructor(options: DispatcherOptions) { this.options = options; this.converter = new TextEventConverter(options.native, options.store, options.binding); }
  async invoke(request: ActionRequest, identity: InvocationIdentity): Promise<ActionResponse> {
    try {
      const endpoint = identity.kind === 'endpoint' ? this.options.endpoint(identity.endpointId) : this.options.panelEndpoint;
      if (endpoint.policy.actions.deny.includes(request.action)) fail('action_forbidden', 'This action is disabled for this endpoint.', 1403);
      const data = await this.execute(request, endpoint);
      return { status: 'ok', retcode: 0, data, message: '', wording: '', ...('echo' in request ? { echo: request.echo } : {}) };
    } catch (error) {
      const known = error instanceof MessageValidationError;
      return { status: 'failed', retcode: known ? error.retcode : 1500, data: error instanceof PendingSend ? error.data : null, message: known ? error.message : 'The gateway could not complete this action.', wording: known ? error.wording : 'internal_error', ...('echo' in request ? { echo: request.echo } : {}) };
    }
  }
  async execute(request: ActionRequest, endpoint: EndpointConfig): Promise<unknown> {
    const { native, store, binding } = this.options;
    switch (request.action) {
      case 'get_version_info': return { app_name: { solwind: 'SolWind', snowluma: 'SnowLuma', napcat: 'NapCat' }[endpoint.compat.identity], app_version: this.options.version ?? '0.1.0', protocol_version: 'v11', platform: 'wechat' };
      case 'get_status': { const account = await native.account(); return { online: account.authenticated && account.connection === 'connected', good: account.authenticated && account.connection === 'connected' }; }
      case 'get_login_info': { const account = await native.account(); const id = account.ownUsername ?? binding.ownUsername; const contact = await native.contact(id).catch(() => undefined); return { user_id: store.peer('user', id).num, nickname: contact?.nickname || contact?.displayName || id, wechat: { platform: 'wechat', user: id } }; }
      case 'get_msg': {
        const row = store.nativeMessage(parseOneBotId(request.params.message_id));
        if (!row) fail('unknown_id', 'Message does not exist or has expired.');
        const message = await native.message(row.native);
        const prepared = await this.converter.prepareMessage(message, { kind: 'message.updated', createdAt: message.createdAt ?? new Date().toISOString(), cursor: '', data: { messageId: message.id, threadId: message.threadId } });
        return store.transaction(() => this.converter.view(prepared, endpoint.messageFormat));
      }
      case 'wechat_resolve_id': {
        const p = request.params;
        if (p.kind === 'message') {
          if (p.id === undefined) { const message = await native.message(p.wechat_id!); const row = store.message(binding.accountId, message.id, { threadId: message.threadId, serverId: message.serverId }); return { kind: p.kind, id: row.num, wechat_id: row.native }; }
          const row = store.nativeMessage(parseOneBotId(p.id));
          if (!row) fail('unknown_id', 'Unknown message ID.');
          return { kind: p.kind, id: row.num, wechat_id: row.native };
        }
        if (p.id !== undefined) { const row = store.nativePeer(p.kind, parseOneBotId(p.id)); if (!row) fail('unknown_id', 'Unknown mapped ID.'); return { kind: p.kind, id: row.num, wechat_id: row.native }; }
        const resource = p.kind === 'user' ? await native.contact(p.wechat_id!) : await native.group(p.wechat_id!);
        return { kind: p.kind, id: store.peer(p.kind, resource.id).num, wechat_id: resource.id, name: resource.displayName ?? resource.id };
      }
      case 'wechat_get_capabilities': {
        const caps = await native.capabilities();
        const result: CapabilityResult = { platform: 'wechat', actions: actions.filter(a => !endpoint.policy.actions.deny.includes(a) && (endpoint.policy.actions.send || !a.startsWith('send_'))), segments: ['text', 'at', 'reply'], unsupported_actions: unsupported, media: { image: false, record: false, video: false, file: false, upload_max_bytes: caps.mediaUploadMaxBytes, send_max_bytes: caps.mediaSendMaxBytes } };
        return result;
      }
      case 'wechat_get_send_status': return this.inspect(endpoint.id, request.params.idempotency_key);
      case 'send_private_msg': case 'send_group_msg': case 'send_msg': return this.send(request, endpoint);
      default: return fail('unsupported_action', 'WeChat does not support this action in this gateway.', 1404);
    }
  }
  async send(request: Extract<ActionRequest, { action: 'send_msg' | 'send_group_msg' | 'send_private_msg' }>, endpoint: EndpointConfig): Promise<unknown> {
    if (!endpoint.policy.actions.send) fail('action_forbidden', 'Sending is disabled for this endpoint.', 1403);
    const { store, native } = this.options;
    const p = request.params;
    const deadline = Date.now() + this.options.sendTimeoutMs;
    const group = request.action === 'send_group_msg' || request.action === 'send_msg' && ('message_type' in p ? p.message_type === 'group' : 'group_id' in p);
    const kind = group ? 'group' : 'user';
    const target = group && 'group_id' in p ? p.group_id : 'user_id' in p ? p.user_id : undefined;
    const peer = store.nativePeer(kind, parseOneBotId(target));
    if (!peer) fail('unknown_id', 'Unknown target ID; use a mapped contact or conversation.');
    const plan = await beforeDeadline(planOutboundParts(normalizeOutgoingMessage(p.message, p.auto_escape), {
      targetKind: kind, threadId: peer.native, unsupportedPolicy: endpoint.policy.unsupportedSegment,
      resolveUserPeer: id => store.nativePeer('user', id)?.native,
      resolveMessage: id => { const row = store.nativeMessage(id); return row && { native: row.native, serverId: row.server_id, threadId: row.thread_id }; },
      resolveMentionName: async id => {
        if (kind === 'user') { const contact = await native.contact(id).catch(() => undefined); return contact?.nickname || contact?.displayName || undefined; }
        const lookup = await native.member(peer.native, id).catch(() => undefined); return lookup?.member?.mentionName || lookup?.member?.roomDisplayName || lookup?.member?.nickname || undefined;
      },
      log: code => store.appendEndpointLog({ endpoint_id: endpoint.id, at: new Date().toISOString(), kind: 'action', name: request.action, summary: code, result: 'degraded', detail: null, ms: null, cursor: null, send_key: null }),
      canMentionAll: async () => (await native.group(peer.native)).canMentionAll === true,
    }), deadline);
    const key = p.idempotency_key ?? randomUUID();
    if (!key || typeof key !== 'string') fail('invalid_idempotency_key', 'Provide a nonempty idempotency key.');
    const ids: number[] = [];
    for (const [index, part] of plan.parts.entries()) {
      const payload = JSON.stringify(part.request);
      const now = new Date().toISOString();
      const proposed: SendIntentRow = { endpoint_id: endpoint.id, key: `${key}#${index}`, caller_key: key, part_index: index, upstream_key: `${endpoint.id}:${key}#${index}`, payload_hash: createHash('sha256').update(payload).digest('hex'), payload, action: request.action, thread_id: peer.native, state: 'prepared', native_send_id: null, native_job_id: null, message_num: null, server_id: null, error_code: null, failure_detail: null, created_at: now, updated_at: now, expires_at: null };
      const row = store.beginSend(proposed);
      if (row.payload_hash !== proposed.payload_hash || row.state === 'conflict') fail('idempotency_conflict', 'This key already identifies another message.');
      if (row.state === 'accepted' && row.message_num !== null) { ids.push(row.message_num); continue; }
      const activeKey = `${endpoint.id}:${row.key}`;
      let work = this.active.get(activeKey);
      if (!work) {
        const fresh = row.state === 'prepared';
        store.updateSend(endpoint.id, row.key, { state: 'inflight' });
        work = (async () => {
          try {
            if (fresh) { const account = await native.account(); if (!account.authenticated || account.connection !== 'connected') { store.updateSend(endpoint.id, row.key, { state: 'failed', error_code: 'account_not_ready' }); return; } }
            let response = fresh ? await native.send(part.request, { 'Idempotency-Key': row.upstream_key }) : await native.sendByKey(row.upstream_key);
            this.record(row, response);
            while (!['accepted', 'failed', 'cancelled', 'needs_review'].includes(response.state) && Date.now() < deadline) {
              await new Promise(resolve => setTimeout(resolve, Math.min(50, Math.max(0, deadline - Date.now()))));
              if (Date.now() >= deadline) break;
              response = await native.sendByKey(row.upstream_key);
              this.record(row, response);
            }
          } catch (error) {
            const code = nativeCode(error);
            const current = store.send(endpoint.id, key).find(item => item.key === row.key)!;
            if (current.native_send_id && !code) return;
            store.updateSend(endpoint.id, row.key, { state: code === 'idempotency_conflict' ? 'conflict' : code === 'account_not_ready' || code === 'account_busy' ? 'failed' : 'needs_review', error_code: code ?? 'send_uncertain' });
          }
        })();
        this.active.set(activeKey, work);
        void work.finally(() => this.active.delete(activeKey));
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); })]);
      clearTimeout(timer);
      const current = store.send(endpoint.id, key).find(r => r.key === row.key)!;
      if (current.state === 'accepted' && current.message_num !== null) { ids.push(current.message_num); continue; }
      if (current.state === 'conflict') fail('idempotency_conflict', 'This key already identifies another message.');
      if (current.state === 'failed' || current.state === 'cancelled') fail(current.error_code ?? 'native_send_failed', 'Upstream could not send this message.', ['account_not_ready', 'account_busy'].includes(current.error_code ?? '') ? 1503 : 1500);
      if (!current.native_send_id) store.updateSend(endpoint.id, row.key, { state: 'needs_review' });
      throw new PendingSend(key, current.state === 'needs_review' || !current.native_send_id ? 'needs_review' : 'inflight', ids);
    }
    return { message_id: ids.at(-1)!, wechat_message_ids: ids, ...(plan.droppedSegments.length ? { dropped_segments: plan.droppedSegments } : {}) };
  }
  record(row: SendIntentRow, response: NativeSendResponse): void {
    const { store, binding } = this.options;
    const local = 'localMessageId' in response ? response.localMessageId : null;
    const existing = store.send(row.endpoint_id, row.caller_key).find(item => item.key === row.key)!;
    if (['accepted', 'failed', 'cancelled'].includes(existing.state) && !['accepted', 'failed', 'cancelled'].includes(response.state)) return;
    const state = response.state === 'accepted' && !local ? 'inflight' : ['accepted', 'failed', 'cancelled', 'needs_review'].includes(response.state) ? response.state : 'inflight';
    store.updateSend(row.endpoint_id, row.key, { state, native_send_id: response.id, native_job_id: 'phase' in response ? response.id : null,
      message_num: local ? store.message(binding.accountId, local, { threadId: row.thread_id, serverId: 'serverId' in response ? response.serverId : null }).num : null,
      error_code: 'errorCode' in response ? response.errorCode : null });
  }
  async inspect(endpointId: string, key: string): Promise<SendStatusResult> {
    const { store, native } = this.options;
    const rows = store.send(endpointId, key);
    if (!rows.length) fail('send_not_found', 'No send exists for this key.', 1400);
    await Promise.all(rows.filter(row => row.state === 'inflight' || row.state === 'needs_review').map(async row => { try { this.record(row, await native.sendByKey(row.upstream_key)); } catch { /* A failed read cannot prove a send failed. */ } }));
    const current = store.send(endpointId, key);
    const states = current.map(r => r.state === 'prepared' ? 'inflight' : r.state === 'conflict' ? 'failed' : r.state);
    const state = states.find(s => s === 'needs_review') ?? states.find(s => s === 'failed' || s === 'cancelled') ?? states.find(s => s !== 'accepted') ?? 'accepted';
    return { idempotency_key: key, state, needs_review: state === 'needs_review', parts: current.map(r => ({ key: r.key, state: r.state === 'prepared' ? 'inflight' : r.state === 'conflict' ? 'failed' : r.state, ...(r.native_send_id ? { native_send_id: r.native_send_id } : {}), ...(r.native_job_id ? { job_id: r.native_job_id } : {}), ...(r.message_num !== null ? { message_id: r.message_num } : {}), ...(r.error_code ? { error_code: r.error_code } : {}) })) };
  }
}
function nativeCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('code' in error && typeof error.code === 'string') return error.code;
  if ('body' in error) return nativeCode(error.body);
  if ('error' in error) return nativeCode(error.error);
  return undefined;
}
class PendingSend extends MessageValidationError {
  data: SendPendingData;
  constructor(key: string, state: SendPendingData['state'], ids: number[]) {
    super(state === 'inflight' ? 'send_pending' : 'send_uncertain', state === 'inflight' ? 'Upstream is still processing this send. Query wechat_get_send_status with this key; do not resend.' : 'The send outcome is unknown. Query wechat_get_send_status and review the result; do not resend.', 1504);
    this.data = { message_id: null, idempotency_key: key, state, wechat_message_ids: ids };
  }
}

async function beforeDeadline<T>(work: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new MessageValidationError('native_read_timeout', 'Upstream lookup timed out before sending. No send was submitted.', 1500)), Math.max(0, deadline - Date.now())); })]); }
  finally { clearTimeout(timer); }
}
