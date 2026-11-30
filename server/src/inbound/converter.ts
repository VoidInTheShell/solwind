import type { NativePort, KnownNativeEvent, NativeMessage, NativeMessagePage } from '../contract/native.ts';
import type { StorePort, EventConverter, PreparedInbound, StoreBinding } from '../contract/store.ts';
import type { EndpointConfig } from '../contract/config.ts';
import type { MessageEvent, MessageInfo, OneBotEvent } from '../contract/onebot.ts';
import { buildSender, classifyConversation, convertInboundMessageSegments, formatMessageContent, isGroupThreadId, isMentioningSelf, isSystemPromptMessage, isSkippedSystemMessage } from '../message/index.ts';

interface PreparedText extends PreparedInbound { quotedMessage?: NativeMessage }

export class TextEventConverter implements EventConverter {
  readonly native: NativePort; readonly store: StorePort; readonly binding: StoreBinding;
  constructor(native: NativePort, store: StorePort, binding: StoreBinding) { this.native = native; this.store = store; this.binding = binding; }
  async prepare(event: KnownNativeEvent): Promise<PreparedText> {
    if (event.kind !== 'message.committed' && event.kind !== 'message.updated') return { event };
    return this.prepareMessage(await this.native.message(event.data.messageId), event);
  }
  async prepareMessage(message: NativeMessage, event: KnownNativeEvent): Promise<PreparedText> {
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
    if (!isGroupThreadId(message.threadId)) return { event, message, contact, quotedMessage };
    const [group, lookup] = await Promise.all([
      this.native.group(message.threadId).catch(() => undefined),
      this.native.member(message.threadId, sender).catch(() => undefined),
    ]);
    return { event, message, contact, quotedMessage, group, member: lookup?.member ?? undefined };
  }
  view(prepared: PreparedText, format: EndpointConfig['messageFormat']): MessageInfo {
    const m = prepared.message!;
    const group = isGroupThreadId(m.threadId);
    const senderId = m.senderId ?? (m.direction === 'outgoing' ? this.binding.ownUsername : m.threadId);
    const senderNum = this.store.peer('user', senderId).num;
    const { sender, roleKnown } = buildSender({ senderId, senderNum, isGroup: group, threadId: m.threadId, ...prepared });
    sender.wechat.role_known = roleKnown ?? false;
    const content = convertInboundMessageSegments(m, {
      isGroup: group, resolveUserId: native => this.store.peer('user', native).num,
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
    if (event.kind !== 'message.committed' || event.data.origin !== 'live' || !m) return [];
    const outgoing = m.direction === 'outgoing';
    if (m.direction !== 'incoming' && !outgoing || outgoing && !endpoint.reportSelfMessage) return [];
    const p = endpoint.policy.inbound;
    const group = isGroupThreadId(m.threadId);
    if (p.userBlocklist.includes(m.senderId ?? '')) return [];
    const category = classifyConversation(m.threadId, prepared.contact, prepared.group);
    if (!p.conversationTypes.includes(category)) return [];
    if (group) {
      if (p.groupMode === 'none' || p.groupMode === 'allowlist' && !p.groupAllowlist.includes(m.threadId) || p.groupMode === 'blocklist' && p.groupBlocklist.includes(m.threadId)) return [];
      if (p.groupAtSelfOnly && !isMentioningSelf(m, this.binding.ownUsername)) return [];
    } else if (!p.privateEnabled) return [];
    if (isSkippedSystemMessage(m)) return [];
    const noticeType = category === 'T04' ? 'wechat_official_message' : category === 'T05' || isSystemPromptMessage(m) ? 'wechat_system' : undefined;
    if (category === 'T04' && !p.officialAccountAsNotice || category === 'T05' && !p.systemAsNotice) return [];
    const view = this.view(prepared, endpoint.messageFormat);
    if (noticeType) return [{ ...view, self_id: this.store.peer('user', this.binding.ownUsername).num, user_id: view.sender.user_id, post_type: 'notice', notice_type: noticeType }];
    const base = { ...view, self_id: this.store.peer('user', this.binding.ownUsername).num, user_id: view.sender.user_id, post_type: outgoing ? 'message_sent' as const : 'message' as const, font: 0 };
    const result: MessageEvent = group ? { ...base, message_type: 'group', sub_type: 'normal', group_id: view.group_id!, anonymous: null } : { ...base, message_type: 'private', sub_type: prepared.contact?.relation === 'friend' ? 'friend' : 'other' };
    return [result];
  }
}
