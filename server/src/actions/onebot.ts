import { createHash, randomUUID } from 'node:crypto';
import type { NativePort, NativeSendResponse, NativeOperation, NativeMessage } from '../contract/native.ts';
import { NativeError } from '../native/client.ts';
import type { StorePort, PanelStorePort, StoreBinding, InvocationIdentity, ActionDispatcher, SendIntentRow } from '../contract/store.ts';
import type { EndpointConfig, GatewayConfig } from '../contract/config.ts';
import type { ActionRequest, ActionResponse, ActionName, CapabilityResult, SendPendingData, SendStatusResult } from '../contract/onebot.ts';
import { normalizeOutgoingMessage, planOutboundParts, parseOneBotId, MessageValidationError } from '../message/index.ts';
import { SendRateLimiter } from './rate-limit.ts';
import { Resources, allPages } from './resources.ts';
import { MediaService } from '../media/service.ts';
import type { NativeGroupMember } from '../contract/native.ts';
import { parseFriendRequestFlag } from '../message/friend-request.ts';
import { TextEventConverter } from '../inbound/converter.ts';

const groupActions: ActionName[] = ['set_group_name', 'set_group_leave', 'set_group_kick', 'set_group_card'];
const actions: ActionName[] = [...groupActions, 'set_friend_add_request', 'get_friend_list', 'get_stranger_info', 'get_group_list', 'get_group_info', 'get_group_member_list', 'get_group_member_info', 'delete_msg', 'get_image', 'get_record', 'get_file', 'get_group_file_url', 'get_private_file_url', 'can_send_image', 'can_send_record', 'get_group_msg_history', 'get_friend_msg_history', 'wechat_send_share', 'get_login_info', 'get_status', 'get_version_info', 'send_private_msg', 'send_group_msg', 'send_msg', 'get_msg', 'wechat_resolve_id', 'wechat_get_send_status', 'wechat_get_capabilities'];
const unsupported = ['set_group_ban', 'set_group_whole_ban', 'set_group_admin', 'send_group_forward_msg', 'send_private_forward_msg', 'send_poke'];
function fail(wording: string, message: string, retcode: 1400 | 1403 | 1404 | 1500 | 1503 | 1504 = 1400): never { throw new MessageValidationError(wording, message, retcode); }
export interface DispatcherOptions {
  native: NativePort; store: StorePort & Pick<PanelStorePort, 'conversations'>; binding: StoreBinding;
  endpoint: (id: string) => EndpointConfig; panelEndpoint: EndpointConfig;
  config?: () => GatewayConfig;
  media?: MediaService;
  sendTimeoutMs: number; requestTimeoutMs?: number; version?: string;
  /** The copy of a message stored at receive time (panel projection, messageLog.includeBody) and the
   * recall marks the projection knows. get_msg / history answer from it after a recall. */
  stored?: (nativeId: string) => { message: NativeMessage; recalledAt?: string; recalledBy?: string } | undefined;
}
/** Recall details for the wechat extension of get_msg / history results. */
interface RecallView { at?: string; by?: string }
export class OneBotDispatcher implements ActionDispatcher {
  readonly rateLimiter = new SendRateLimiter();
  readonly converter: TextEventConverter;
  readonly media: MediaService;
  readonly resources: Resources;
  readonly active = new Map<string, Promise<unknown>>();
  readonly options: DispatcherOptions;
  constructor(options: DispatcherOptions) { this.options = options; this.media = options.media ?? new MediaService(options.native); this.resources = new Resources(options.native, options.store); this.converter = new TextEventConverter(options.native, options.store, options.binding, this.media); }
  async invoke(request: ActionRequest, identity: InvocationIdentity): Promise<ActionResponse> {
    try {
      const endpoint = identity.kind === 'endpoint' ? this.options.endpoint(identity.endpointId) : {
        ...this.options.panelEndpoint,
        policy: {
          ...this.options.panelEndpoint.policy,
          actions: { ...this.options.panelEndpoint.policy.actions, send: true, recall: true, groupAdmin: true, friendRequest: true, deny: [] },
          outbound: { ...this.options.panelEndpoint.policy.outbound, targetScope: 'mapped_only' as const },
        },
      };
      if (endpoint.policy.actions.deny.includes(request.action)) fail('action_forbidden', 'This action is disabled for this endpoint.', 1403);
      const data = await this.execute(request, endpoint);
      return { status: 'ok', retcode: 0, data, message: '', wording: '', ...('echo' in request ? { echo: request.echo } : {}) };
    } catch (error) {
      const known = error instanceof MessageValidationError;
      return { status: 'failed', retcode: known ? error.retcode : 1500, data: error instanceof PendingSend ? error.data : null, message: known ? error.message : 'The gateway could not complete this action.', wording: known ? error.wording : 'internal_error', ...('echo' in request ? { echo: request.echo } : {}) };
    }
  }
  /** A recall stub from upstream → the copy stored at receive time when there is one, marked recalled. */
  restore(message: NativeMessage): { message: NativeMessage; recall?: RecallView } {
    if (!message.recall) return { message };
    const stored = this.options.stored?.(message.id);
    return { message: stored?.message ?? message, recall: { at: stored?.recalledAt || message.recall.recalledAt || message.recall.observedAt, by: stored?.recalledBy } };
  }
  async messageView({ message, recall }: { message: NativeMessage; recall?: RecallView }, endpoint: EndpointConfig) {
    const prepared = await this.converter.prepareMessage(message, { kind: 'message.updated', createdAt: message.createdAt ?? new Date().toISOString(), cursor: '', data: { messageId: message.id, threadId: message.threadId } });
    const view = this.options.store.transaction(() => this.converter.view(prepared, endpoint.messageFormat, endpoint.compat.voiceFormat));
    if (!recall) return view;
    const at = recall.at ? Math.floor(Date.parse(recall.at) / 1000) : NaN;
    return { ...view, wechat: { ...view.wechat, recalled: true, ...(Number.isFinite(at) ? { recalled_at: at } : {}), ...(recall.by ? { recalled_by: recall.by } : {}) } };
  }
  async execute(request: ActionRequest, endpoint: EndpointConfig): Promise<unknown> {
    const { native, store, binding } = this.options;
    switch (request.action) {
      case 'set_group_name': case 'set_group_leave': case 'set_group_kick': case 'set_group_card': {
        if (this.options.config?.().features.groupAdmin === false) fail('action_forbidden', 'Group administration is disabled globally.', 1403);
        if (!endpoint.policy.actions.groupAdmin) fail('action_forbidden', 'Group administration is disabled for this endpoint.', 1403);
        const group = this.resources.peer('group', request.params.group_id);
        const headers = { 'Idempotency-Key': randomUUID() };
        if (request.action === 'set_group_leave' && request.params.is_dismiss) fail('unsupported_action', 'WeChat can leave a group but cannot dissolve it through this action.', 1404);
        if (request.action === 'set_group_kick' && request.params.reject_add_request) fail('unsupported_action', 'WeChat cannot prevent a removed member from rejoining.', 1404);
        if (request.action === 'set_group_card' && request.params.user_id !== undefined && this.resources.peer('user', request.params.user_id) !== binding.ownUsername)
          fail('own_card_only', 'Only your own group card can be changed.', 1403);
        return this.mutation(() => {
          switch (request.action) {
            case 'set_group_name': return native.renameGroup(group, { name: request.params.group_name }, headers);
            case 'set_group_leave': return native.leaveGroup(group, headers);
            case 'set_group_kick': return native.removeGroupMembers(group, { members: [this.resources.peer('user', request.params.user_id)] }, headers);
            case 'set_group_card': return native.setMyGroupName(group, { displayName: request.params.card ?? '' }, headers);
          }
        });
      }
      case 'set_friend_add_request': {
        if (!endpoint.policy.actions.friendRequest) fail('action_forbidden', 'Friend request approval is disabled for this endpoint.', 1403);
        if (request.params.approve === false) fail('unsupported_action', 'WeChat supports approving friend requests only; rejection is unavailable.', 1404);
        const flag = parseFriendRequestFlag(request.params.flag);
        return this.mutation(() => native.acceptContactRequest(flag.id, { expectedVersion: flag.version }, { 'Idempotency-Key': randomUUID() }));
      }
      case 'get_friend_list': return this.resources.friends();
      case 'get_stranger_info': return this.resources.friend(await native.contact(this.resources.peer('user', request.params.user_id)));
      case 'get_group_list': return this.resources.groups();
      case 'get_group_info': return this.resources.group(await native.group(this.resources.peer('group', request.params.group_id)));
      case 'get_group_member_list': {
        const id = this.resources.peer('group', request.params.group_id), group = await native.group(id);
        return (await allPages(query => native.members(id, query))).filter((m): m is NativeGroupMember => 'username' in m).map(m => this.resources.member(group, m));
      }
      case 'get_group_member_info': {
        const id = this.resources.peer('group', request.params.group_id), user = this.resources.peer('user', request.params.user_id);
        const [group, lookup] = await Promise.all([native.group(id), native.member(id, user)]);
        if (!lookup.member) fail('member_unavailable', 'Member details are unavailable.');
        return this.resources.member(group, lookup.member);
      }
      case 'can_send_image': case 'can_send_record': return { yes: (await native.capabilities()).mediaKinds.includes(request.action === 'can_send_image' ? 'image' : 'voice') };
      case 'get_image': return this.media.result(request.params.file);
      case 'get_record': return this.media.result(request.params.file, request.params.out_format ?? (endpoint.compat.voiceFormat && endpoint.compat.voiceFormat !== 'inherit' ? endpoint.compat.voiceFormat : this.media.config.voice.transcodeFormat), true);
      case 'get_file': return this.media.result(request.params.file_id);
      case 'get_group_file_url': case 'get_private_file_url': return { url: (await this.media.result(request.params.file_id)).url };
      case 'delete_msg': {
        if (!endpoint.policy.actions.recall) fail('action_forbidden', 'Recall is disabled for this endpoint.', 1403);
        const row = store.nativeMessage(parseOneBotId(request.params.message_id));
        if (!row) fail('unknown_id', 'Message does not exist or has expired.');
        const message = await native.message(row.native);
        if (message.direction !== 'outgoing' || !message.serverId) fail('recall_forbidden', 'Only own messages can be recalled.', 1403);
        let operation = await native.recall(message.id, { serverId: message.serverId }, { 'Idempotency-Key': `recall:${message.id}` });
        const deadline = Date.now() + this.options.sendTimeoutMs;
        while (!['completed', 'succeeded', 'failed', 'cancelled', 'expired', 'rejected', 'needs_login', 'needs_review'].includes(operation.state) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 50)); operation = await native.operation(operation.id);
        }
        if (!['completed', 'succeeded'].includes(operation.state)) fail('recall_failed', 'Upstream did not confirm the recall.', 1500);
        return null;
      }
      case 'get_group_msg_history': case 'get_friend_msg_history': {
        const p = request.params, thread = 'group_id' in p ? this.resources.peer('group', p.group_id) : this.resources.peer('user', p.user_id);
        const count = p.count ?? 20;
        if (!Number.isSafeInteger(count) || count < 1) fail('invalid_count', 'Count must be positive.');
        const anchor = p.message_seq ? store.nativeMessage(parseOneBotId(p.message_seq)) : undefined;
        if (p.message_seq && (!anchor || anchor.thread_id !== thread)) fail('unknown_id', 'History anchor does not exist in this conversation.');
        let cursor: string | null = null, found = !anchor;
        const messages = [];
        do {
          const page = await native.history(thread, { cursor }); cursor = page.nextCursor;
          for (const item of page.items) {
            if (!('threadId' in item)) continue;
            if (!found) { if (item.id === anchor!.native) found = true; continue; }
            messages.push(await this.messageView(this.restore(item), endpoint));
            if (messages.length >= count) break;
          }
        } while (cursor && messages.length < count);
        if (!found) fail('history_anchor_unavailable', 'The anchor is no longer available in upstream history.');
        return { messages };
      }
      case 'wechat_send_share': {
        const p = request.params;
        return this.send({ action: 'send_msg', params: { ...('group_id' in p && p.group_id !== undefined ? { group_id: p.group_id } : { user_id: p.user_id! }), idempotency_key: p.idempotency_key, message: [{ type: 'share', data: { url: p.url, title: p.title, content: p.content, image: p.image } }] } }, endpoint);
      }
      case 'get_version_info': return { app_name: { solwind: 'SolWind', snowluma: 'SnowLuma', napcat: 'NapCat' }[endpoint.compat.identity], app_version: this.options.version ?? '0.1.0', protocol_version: 'v11', platform: 'wechat' };
      case 'get_status': { const account = await native.account(); return { online: account.authenticated && account.connection === 'connected', good: account.authenticated && account.connection === 'connected' }; }
      case 'get_login_info': { const account = await native.account(); const id = account.ownUsername ?? binding.ownUsername; const contact = await native.contact(id).catch(() => undefined); return { user_id: store.peer('user', id).num, nickname: contact?.nickname || contact?.displayName || id, wechat: { platform: 'wechat', user: id } }; }
      case 'get_msg': {
        const row = store.nativeMessage(parseOneBotId(request.params.message_id));
        if (!row) fail('unknown_id', 'Message does not exist or has expired.');
        let message: NativeMessage;
        try { message = await native.message(row.native); }
        catch (error) {
          // Upstream refuses a recalled message (410 message_recalled); answer from the stored copy.
          const stored = error instanceof NativeError && error.code === 'message_recalled' ? this.options.stored?.(row.native) : undefined;
          if (!stored) throw error;
          return this.messageView({ message: stored.message, recall: { at: stored.recalledAt, by: stored.recalledBy } }, endpoint);
        }
        return this.messageView(this.restore(message), endpoint);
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
        const result: CapabilityResult = { platform: 'wechat', actions: actions.filter(a => !endpoint.policy.actions.deny.includes(a) && (endpoint.policy.actions.send || !a.startsWith('send_') && a !== 'wechat_send_share') && (a !== 'delete_msg' || endpoint.policy.actions.recall) && (!groupActions.includes(a) || endpoint.policy.actions.groupAdmin && this.options.config?.().features.groupAdmin !== false) && (a !== 'set_friend_add_request' || endpoint.policy.actions.friendRequest)), segments: ['text', 'at', 'reply', 'image', 'record', 'video', 'file', 'share', 'location', 'wechat_forward'], unsupported_actions: unsupported, media: { image: caps.mediaKinds.includes('image'), record: caps.mediaKinds.includes('voice'), video: caps.mediaKinds.includes('video'), file: caps.mediaKinds.includes('file'), upload_max_bytes: caps.mediaUploadMaxBytes, send_max_bytes: caps.mediaSendMaxBytes } };
        return result;
      }
      case 'wechat_get_send_status': return this.inspect(endpoint.id, request.params.idempotency_key);
      case 'send_private_msg': case 'send_group_msg': case 'send_msg': return this.send(request, endpoint);
      default: return fail('unsupported_action', 'WeChat does not support this action in this gateway.', 1404);
    }
  }
  /** Submit once, then only read the operation; timeout never authorizes resubmission. */
  async mutation(submit: () => Promise<NativeOperation>): Promise<null> {
    const deadline = Date.now() + (this.options.requestTimeoutMs ?? this.options.sendTimeoutMs);
    const pending = () => new MessageValidationError('operation_pending', 'Upstream has not confirmed the operation. It may still finish; do not retry this action.', 1504);
    const bounded = async <T>(work: Promise<T>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(pending()), Math.max(0, deadline - Date.now())); })]); }
      finally { clearTimeout(timer); }
    };
    try {
      let operation = await bounded(submit());
      while (true) {
        if (['completed', 'succeeded'].includes(operation.state)) return null;
        if (['failed', 'cancelled', 'expired', 'rejected', 'needs_login', 'needs_review'].includes(operation.state))
          fail('operation_failed', 'Upstream could not complete the operation.', 1500);
        if (Date.now() >= deadline) throw pending();
        await new Promise(resolve => setTimeout(resolve, Math.min(50, Math.max(0, deadline - Date.now()))));
        if (Date.now() >= deadline) throw pending();
        operation = await bounded(this.options.native.operation(operation.id));
      }
    } catch (error) {
      if (error instanceof MessageValidationError) throw error;
      if (nativeStatus(error) === 403) fail('action_forbidden', 'The upstream token requires admin scope for this action.', 1403);
      fail(nativeCode(error) ?? 'operation_uncertain', 'Upstream did not confirm the operation. Check the current state before retrying.', 1500);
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
    if (endpoint.policy.outbound.targetScope === 'replied_only') {
      const at = store.conversations().find(row => row.native === peer.native)?.last_inbound_at;
      if (!at || Date.now() - Date.parse(at) > endpoint.policy.outbound.replyWindowSeconds * 1000)
        fail('target_forbidden', 'This conversation has no inbound message within the reply window.', 1403);
    }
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
    let sentFresh = false;
    for (const [index, part] of plan.parts.entries()) {
      const payload = JSON.stringify(part.request);
      const now = new Date().toISOString();
      const proposed: SendIntentRow = { endpoint_id: endpoint.id, key: `${key}#${index}`, caller_key: key, part_index: index, upstream_key: `${endpoint.id}:${key}#${index}`, payload_hash: createHash('sha256').update(payload).digest('hex'), payload, action: request.action, thread_id: peer.native, state: 'prepared', native_send_id: null, native_job_id: null, message_num: null, server_id: null, error_code: null, failure_detail: null, created_at: now, updated_at: now, expires_at: null };
      const existing = store.send(endpoint.id, key).find(row => row.key === proposed.key);
      const rejectedMode = endpoint.policy.rateLimit.onExceed === 'reject';
      if ((!existing || existing.state === 'prepared' && !this.active.has(`${endpoint.id}:${existing.key}`)) && rejectedMode && this.rateWait(endpoint, peer.native) > 0)
        fail('rate_limit_exceeded', 'The outbound send rate limit has been reached.', 1403);
      const row = store.beginSend(proposed);
      if (row.payload_hash !== proposed.payload_hash || row.state === 'conflict') fail('idempotency_conflict', 'This key already identifies another message.');
      if (row.state === 'accepted' && row.message_num !== null) { ids.push(row.message_num); continue; }
      if (sentFresh) {
        const currentEndpoint = this.options.config?.().endpoints.find(item => item.id === endpoint.id) ?? endpoint;
        const gap = currentEndpoint.policy.rateLimit.minIntervalMs ?? 0;
        if (gap > 0) {
          const remaining = deadline - Date.now();
          if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(gap, remaining)));
        }
      }
      const activeKey = `${endpoint.id}:${row.key}`;
      let work = this.active.get(activeKey);
      if (!work) {
        const fresh = row.state === 'prepared';
        work = (async () => {
          let submitted = !fresh;
          try {
            let queued = false;
            if (fresh && !rejectedMode) {
              let wait = this.rateWait(endpoint, peer.native);
              while (wait > 0) {
                queued = true;
                await new Promise(resolve => setTimeout(resolve, Math.min(wait, 50)));
                const currentEndpoint = this.options.config?.().endpoints.find(item => item.id === endpoint.id) ?? endpoint;
                wait = this.rateWait(currentEndpoint, peer.native);
                if (wait > 0 && currentEndpoint.policy.rateLimit.onExceed === 'reject')
                  fail('rate_limit_exceeded', 'The outbound send rate limit has been reached.', 1403);
              }
            }
            store.updateSend(endpoint.id, row.key, { state: 'inflight' });
            // A queued send keeps processing after its caller receives the pending response.
            const sendDeadline = queued ? Date.now() + this.options.sendTimeoutMs : deadline;
            if (fresh) { const account = await native.account(); if (!account.authenticated || account.connection !== 'connected') { store.updateSend(endpoint.id, row.key, { state: 'failed', error_code: 'account_not_ready' }); return; } }
            const outgoing = fresh ? part.kind === 'text' ? part.request : await this.media.outbound(part.request, peer.native, sendDeadline) : undefined;
            if (fresh && Date.now() >= sendDeadline) throw new MessageValidationError('media_prepare_timeout', 'Media preparation timed out before sending.', 1500);
            submitted = true;
            let response = fresh ? await this.media.retry(() => native.send(outgoing!, { 'Idempotency-Key': row.upstream_key }), sendDeadline) : row.native_job_id ? await native.job(row.native_job_id) : await native.sendByKey(row.upstream_key);
            this.record(row, response);
            while (!['accepted', 'failed', 'cancelled', 'needs_review'].includes(store.send(endpoint.id, key).find(item => item.key === row.key)!.state) && Date.now() < sendDeadline) {
              await new Promise(resolve => setTimeout(resolve, Math.min(50, Math.max(0, sendDeadline - Date.now()))));
              if (Date.now() >= sendDeadline) break;
              response = 'phase' in response ? await native.job(response.id) : await native.sendByKey(row.upstream_key);
              this.record(row, response);
            }
          } catch (error) {
            const code = nativeCode(error);
            const current = store.send(endpoint.id, key).find(item => item.key === row.key)!;
            if (current.native_send_id && !code) return;
            store.updateSend(endpoint.id, row.key, { state: code === 'idempotency_conflict' ? 'conflict' : !submitted || nativeStatus(error) === 503 || nativeStatus(error) === 410 || nativeStatus(error) === 409 || code === 'account_not_ready' || code === 'account_busy' ? 'failed' : 'needs_review', error_code: code ?? (error instanceof MessageValidationError ? error.wording : !submitted ? 'media_prepare_failed' : 'send_uncertain') });
          }
        })();
        this.active.set(activeKey, work);
        void work.finally(() => this.active.delete(activeKey));
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); })]);
      clearTimeout(timer);
      const current = store.send(endpoint.id, key).find(r => r.key === row.key)!;
      if (current.state === 'accepted' && current.message_num !== null) { sentFresh = true; ids.push(current.message_num); continue; }
      if (current.state === 'conflict') fail('idempotency_conflict', 'This key already identifies another message.');
      if (current.state === 'failed' || current.state === 'cancelled') {
        if (current.error_code === 'rate_limit_exceeded') fail(current.error_code, 'The outbound send rate limit has been reached.', 1403);
        fail(current.error_code ?? 'native_send_failed', 'Upstream could not send this message.', ['account_not_ready', 'account_busy'].includes(current.error_code ?? '') ? 1503 : 1500);
      }
      if (current.state === 'prepared') throw new PendingSend(key, 'inflight', ids, 'This send is waiting for the rate limit. Query wechat_get_send_status with this key; do not resend.');
      if (!current.native_send_id) store.updateSend(endpoint.id, row.key, { state: 'needs_review' });
      throw new PendingSend(key, current.state === 'needs_review' || !current.native_send_id ? 'needs_review' : 'inflight', ids);
    }
    return { message_id: ids.at(-1)!, wechat_message_ids: ids, ...(plan.droppedSegments.length ? { dropped_segments: plan.droppedSegments } : {}) };
  }
  rateWait(endpoint: EndpointConfig, thread: string): number {
    const limit = endpoint.policy.rateLimit;
    return this.rateLimiter.take([
      { key: JSON.stringify([endpoint.id, thread]), perMinute: limit.perConversationPerMinute, burst: limit.burst },
      { key: JSON.stringify([endpoint.id]), perMinute: limit.globalPerMinute, burst: limit.burst },
      { key: 'instance', perMinute: this.options.config?.().policy.instanceRateLimitPerMinute ?? 0, burst: limit.burst },
    ]);
  }
  record(row: SendIntentRow, response: NativeSendResponse): void {
    const { store, binding } = this.options;
    const result = 'result' in response && typeof response.result === 'object' && response.result !== null ? response.result : {};
    const local = 'localMessageId' in response ? response.localMessageId : 'messageIds' in result && Array.isArray(result.messageIds) && typeof result.messageIds[0] === 'string' ? result.messageIds[0] : null;
    const responseState = response.state === 'completed' || response.state === 'succeeded' ? 'accepted' : response.state;
    const existing = store.send(row.endpoint_id, row.caller_key).find(item => item.key === row.key)!;
    if (['accepted', 'failed', 'cancelled'].includes(existing.state) && !['accepted', 'failed', 'cancelled'].includes(response.state)) return;
    const state = responseState === 'accepted' && !local ? 'inflight' : ['accepted', 'failed', 'cancelled', 'needs_review'].includes(responseState) ? responseState : 'inflight';
    store.updateSend(row.endpoint_id, row.key, { state, native_send_id: response.id, native_job_id: 'phase' in response ? response.id : null,
      message_num: local ? store.message(binding.accountId, local, { threadId: row.thread_id, serverId: 'serverId' in response ? response.serverId : null }).num : null,
      error_code: 'errorCode' in response ? response.errorCode : response.reason });
  }
  async inspect(endpointId: string, key: string): Promise<SendStatusResult> {
    const { store, native } = this.options;
    const rows = store.send(endpointId, key);
    if (!rows.length) fail('send_not_found', 'No send exists for this key.', 1400);
    await Promise.all(rows.filter(row => row.state === 'inflight' || row.state === 'needs_review').map(async row => { try { this.record(row, row.native_job_id ? await native.job(row.native_job_id) : await native.sendByKey(row.upstream_key)); } catch { /* A failed read cannot prove a send failed. */ } }));
    const current = store.send(endpointId, key);
    const states = current.map(r => r.state === 'prepared' ? 'inflight' : r.state === 'conflict' ? 'failed' : r.state);
    const state = states.find(s => s === 'needs_review') ?? states.find(s => s === 'failed' || s === 'cancelled') ?? states.find(s => s !== 'accepted') ?? 'accepted';
    return { idempotency_key: key, state, needs_review: state === 'needs_review', parts: current.map(r => ({ key: r.key, state: r.state === 'prepared' ? 'inflight' : r.state === 'conflict' ? 'failed' : r.state, ...(r.native_send_id ? { native_send_id: r.native_send_id } : {}), ...(r.native_job_id ? { job_id: r.native_job_id } : {}), ...(r.message_num !== null ? { message_id: r.message_num } : {}), ...(r.error_code ? { error_code: r.error_code } : {}) })) };
  }
}
function nativeStatus(error: unknown): number | undefined { return typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number' ? error.status : undefined; }
function nativeCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('code' in error && typeof error.code === 'string') return error.code;
  if ('body' in error) return nativeCode(error.body);
  if ('error' in error) return nativeCode(error.error);
  return undefined;
}
class PendingSend extends MessageValidationError {
  data: SendPendingData;
  constructor(key: string, state: SendPendingData['state'], ids: number[], message?: string) {
    super(state === 'inflight' ? 'send_pending' : 'send_uncertain', message ?? (state === 'inflight' ? 'Upstream is still processing this send. Query wechat_get_send_status with this key; do not resend.' : 'The send outcome is unknown. Query wechat_get_send_status and review the result; do not resend.'), 1504);
    this.data = { message_id: null, idempotency_key: key, state, wechat_message_ids: ids };
  }
}

async function beforeDeadline<T>(work: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new MessageValidationError('native_read_timeout', 'Upstream lookup timed out before sending. No send was submitted.', 1500)), Math.max(0, deadline - Date.now())); })]); }
  finally { clearTimeout(timer); }
}
