import type { NativePort, KnownNativeEvent, NativeMessage, NativeMessagePage, NativeContactRequest } from '../contract/native.ts';
import type { StorePort, PanelStorePort, EventConverter, PreparedInbound, StoreBinding, MessageMapRow } from '../contract/store.ts';
import type { EndpointConfig } from '../contract/config.ts';
import type { MessageEvent, MessageInfo, OneBotEvent } from '../contract/onebot.ts';
import { buildSender, classifyConversation, classifyMessageKind, convertInboundMessageSegments, formatMessageContent, isGroupThreadId, isMentioningSelf, isSystemPromptMessage, isSkippedSystemMessage } from '../message/index.ts';

import { friendRequestFlag } from '../message/friend-request.ts';
import type { MediaService } from '../media/service.ts';
import type { MessageSegment } from '../contract/onebot.ts';
const PUSHED_ORIGINS = new Set(['live', 'catchup', 'local_send']);

interface PreparedText extends PreparedInbound { friendRequest?: NativeContactRequest; recalled?: MessageMapRow; quotedMessage?: NativeMessage; mediaSegments?: MessageSegment[] }

export class TextEventConverter implements EventConverter {
  readonly native: NativePort; readonly store: StorePort & Pick<PanelStorePort, 'conversations'>; readonly binding: StoreBinding;
  readonly media?: MediaService;
  constructor(native: NativePort, store: StorePort & Pick<PanelStorePort, 'conversations'>, binding: StoreBinding, media?: MediaService) { this.media = media; this.native = native; this.store = store; this.binding = binding; }
  async prepare(event: KnownNativeEvent): Promise<PreparedText> {
    if (event.kind === 'friend_request.updated') return { event, friendRequest: await this.native.contactRequest(event.data.requestId) };
    if (event.kind === 'message.recalled') {
      const recalled = this.store.findMessage(this.binding.accountId, event.data.messageId ? { native: event.data.messageId } : { threadId: event.data.threadId, serverId: event.data.serverId });
      if (!recalled) return { event };
      // Upstream may answer 410 message_recalled for the original; the notice must not depend on it.
      const original = await this.native.message(recalled.native).catch(() => undefined);
      const operator = typeof event.data.operatorId === 'string' && event.data.operatorId ? event.data.operatorId : null;
      return { event, recalled, message: original ?? ({ id: recalled.native, threadId: event.data.threadId || recalled.thread_id,
        serverId: event.data.serverId, senderId: operator, direction: 'incoming' } as unknown as NativeMessage) };
    }
    if (event.kind !== 'message.committed' && event.kind !== 'message.updated') return { event };
    return this.prepareMessage(await this.native.message(event.data.messageId), event);
  }
  async prepareMessage(message: NativeMessage, event: KnownNativeEvent): Promise<PreparedText> {
    const mediaSegments = await this.media?.inbound(message);
    const sender = message.senderId ?? message.threadId;
    let quotedMessage: NativeMessage | undefined;
    if (message.quote?.serverId) {
      let cursor: string | null = null;
      do {
        const page: NativeMessagePage | undefined = await this.native.history(message.threadId, { cursor }).catch(() => undefined);
        if (!page) break;
        quotedMessage = page.items.find((item): item is NativeMessage => 'serverId' in item && item.serverId === message.quote!.serverId);
        cursor = page.nextCursor;
      } while (!quotedMessage && cursor);
    }
    const contact = await this.native.contact(sender).catch(() => undefined);
    if (!isGroupThreadId(message.threadId)) return { event, message, contact, quotedMessage, mediaSegments };
    const [group, lookup] = await Promise.all([
      this.native.group(message.threadId).catch(() => undefined),
      this.native.member(message.threadId, sender).catch(() => undefined),
    ]);
    return { event, message, contact, quotedMessage, mediaSegments, group, member: lookup?.member ?? undefined };
  }
  view(prepared: PreparedText, format: EndpointConfig['messageFormat'], voiceFormat?: EndpointConfig['compat']['voiceFormat']): MessageInfo {
    if (voiceFormat && voiceFormat !== 'inherit' && this.media && prepared.mediaSegments) prepared = { ...prepared, mediaSegments: prepared.mediaSegments.map(segment => {
      if (segment.type !== 'record') return segment;
      const url = this.media!.link({ ...this.media!.reference(segment.data.file), format: voiceFormat });
      return { type: 'record' as const, data: { file: url, url } };
    }) };
    const m = prepared.message!;
    const group = isGroupThreadId(m.threadId);
    const senderId = m.senderId ?? (m.direction === 'outgoing' ? this.binding.ownUsername : m.threadId);
    const senderNum = this.store.peer('user', senderId).num;
    const { sender, roleKnown } = buildSender({ senderId, senderNum, isGroup: group, threadId: m.threadId, ...prepared });
    sender.wechat.role_known = roleKnown ?? false;
    const content = convertInboundMessageSegments(m, {
      mediaSegments: prepared.mediaSegments, isGroup: group, resolveUserId: native => this.store.peer('user', native).num,
      resolveQuotedMessageId: () => prepared.quotedMessage ? this.store.message(this.binding.accountId, prepared.quotedMessage.id, { serverId: prepared.quotedMessage.serverId, threadId: m.threadId }).num : undefined,
    });
    return {
      time: Math.floor(Date.parse(m.createdAt ?? prepared.event.createdAt) / 1000),
      message_type: group ? 'group' : 'private',
      message_id: this.store.message(this.binding.accountId, m.id, { serverId: m.serverId, threadId: m.threadId }).num,
      real_id: m.id, sender, message: formatMessageContent(content.segments, content.rawMessage, format), raw_message: content.rawMessage,
      ...(group ? { group_id: this.store.peer('group', m.threadId).num } : {}),
      wechat: { platform: 'wechat', user: senderId, ...(group ? { group: m.threadId } : {}), message_id: m.id, server_id: m.serverId, thread_id: m.threadId, role_known: roleKnown ?? false },
    };
  }
  convert(prepared: PreparedText, endpoint: EndpointConfig): OneBotEvent[] {
    const { event, message: m } = prepared;
    if (event.kind === 'friend_request.updated') {
      const request = prepared.friendRequest, policy = endpoint.policy.inbound;
      if (policy.forwardFriendRequests === false || !request || request.direction !== 'incoming' || !request.actionable || !policy.privateEnabled || policy.userBlocklist.includes(request.peerId)) return [];
      return [{ time: Math.floor(Date.parse(event.createdAt) / 1000), self_id: this.store.peer('user', this.binding.ownUsername).num,
        post_type: 'request', request_type: 'friend', user_id: this.store.peer('user', request.peerId).num,
        comment: request.message, flag: friendRequestFlag(request.id, request.version), wechat: { platform: 'wechat', user: request.peerId } }];
    }
    const forward = m ? this.store.conversations().find(row => row.native === m.threadId)?.forward : undefined;
    if (forward === 'off') return [];
    if (event.kind === 'message.recalled') {
      if (!prepared.recalled || !m) return [];
      const group = isGroupThreadId(m.threadId), policy = endpoint.policy.inbound;
      if (policy.forwardRecalls === false) return [];
      const sender = m.senderId ?? (m.direction === 'outgoing' ? this.binding.ownUsername : m.threadId);
      if (policy.userBlocklist.includes(sender)) return [];
      if (forward !== 'on' && (group ? policy.groupMode === 'none' || policy.groupMode === 'allowlist' && !policy.groupAllowlist.includes(m.threadId) || policy.groupMode === 'blocklist' && policy.groupBlocklist.includes(m.threadId) : !policy.privateEnabled || policy.privateAllowlist.length > 0 && !policy.privateAllowlist.includes(m.threadId))) return [];
      const base = { time: Math.floor(Date.parse(event.createdAt) / 1000), self_id: this.store.peer('user', this.binding.ownUsername).num,
        post_type: 'notice' as const, user_id: this.store.peer('user', sender).num, message_id: prepared.recalled.num,
        wechat: { platform: 'wechat' as const, user: sender, thread_id: m.threadId, message_id: m.id, server_id: event.data.serverId } };
      const operator = typeof event.data.operatorId === 'string' && event.data.operatorId ? event.data.operatorId : sender;
      return group ? [{ ...base, notice_type: 'group_recall', group_id: this.store.peer('group', m.threadId).num, operator_id: this.store.peer('user', operator).num }]
        : [{ ...base, notice_type: 'friend_recall' }];
    }
    // README 签收决定 §9: live, catchup (missed while disconnected) and local_send are new messages;
    // other origins (e.g. history backfill) are not pushed.
    if (event.kind !== 'message.committed' || !PUSHED_ORIGINS.has(event.data.origin) || !m) return [];
    const outgoing = m.direction === 'outgoing';
    if (m.direction !== 'incoming' && !outgoing || outgoing && !endpoint.reportSelfMessage) return [];
    const p = endpoint.policy.inbound;
    const group = isGroupThreadId(m.threadId);
    if (p.userBlocklist.includes(m.senderId ?? '')) return [];
    const category = classifyConversation(m.threadId, prepared.contact, prepared.group);
    const allowedByNoticeSwitch = (category === 'T04' && p.officialAccountAsNotice) || (category === 'T05' && p.systemAsNotice);
    if (forward !== 'on' && !allowedByNoticeSwitch && !p.conversationTypes.includes(category)) return [];
    if (Array.isArray(p.messageTypes) && !p.messageTypes.includes(classifyMessageKind(m))) return [];
    if (group) {
      if (forward !== 'on' && (p.groupMode === 'none' || p.groupMode === 'allowlist' && !p.groupAllowlist.includes(m.threadId) || p.groupMode === 'blocklist' && p.groupBlocklist.includes(m.threadId))) return [];
      if (p.groupAtSelfOnly && !isMentioningSelf(m, this.binding.ownUsername)) return [];
    } else if (category === 'T01' && forward !== 'on' && (!p.privateEnabled || p.privateAllowlist.length > 0 && !p.privateAllowlist.includes(m.threadId))) return [];
    if (isSkippedSystemMessage(m)) return [];
    const noticeType = category === 'T04' ? 'wechat_official_message' : category === 'T05' || isSystemPromptMessage(m) ? 'wechat_system' : undefined;
    if (forward !== 'on' && (category === 'T04' && !p.officialAccountAsNotice || category === 'T05' && !p.systemAsNotice)) return [];
    const view = this.view(prepared, endpoint.messageFormat, endpoint.compat.voiceFormat);
    if (noticeType) return [{ ...view, self_id: this.store.peer('user', this.binding.ownUsername).num, user_id: view.sender.user_id, post_type: 'notice', notice_type: noticeType }];
    const base = { ...view, self_id: this.store.peer('user', this.binding.ownUsername).num, user_id: view.sender.user_id, post_type: outgoing ? 'message_sent' as const : 'message' as const, font: 0 };
    const result: MessageEvent = group ? { ...base, message_type: 'group', sub_type: 'normal', group_id: view.group_id!, anonymous: null } : { ...base, message_type: 'private', sub_type: prepared.contact?.relation === 'friend' ? 'friend' : 'other' };
    return [result];
  }
}
