// Shared source classification for management display and incoming OneBot filtering.
// Classification is about the conversation source, NOT text/image/native message type.
import type { PeerClassification } from '../contract/native.ts';

export type ConversationType = 'T01' | 'T02' | 'T03' | 'T04' | 'T05';

export const SYSTEM_PEERS = new Set(['filehelper', 'weixin', 'weibo', 'fmessage', 'floatbottle', 'medianote',
  'qmessage', 'tmessage', 'masssendapp', 'newsapp', 'blogapp', 'qqmail', 'qqsync', 'lbsapp', 'shakeapp',
  'brandsessionholder', 'brandservicesessionholder', 'appbrandcustomerservicemsg', 'service_officialaccounts',
  'notifymessage', 'notification_messages', '@placeholder_foldgroup', '@opencustomerservicemsg', 'wa_app_kefu_message', 'wxzhifu']);

export function isGroupThreadId(threadId: string): boolean {
  return threadId.endsWith('@chatroom') || threadId.endsWith('@im.chatroom') || threadId.endsWith('@qy_g');
}

export function classifyConversation(
  threadId: string,
  contact?: { classification?: PeerClassification | { category?: string | null; namespace?: string | null } | null } | null,
  group?: { classification?: PeerClassification | { category?: string | null; namespace?: string | null } | null } | null,
): ConversationType {
  const groupNamespace = group?.classification?.namespace;
  if (threadId.endsWith('@im.chatroom') || threadId.endsWith('@qy_g') || groupNamespace === 'im_chatroom' || groupNamespace === 'qy') {
    return 'T03';
  }
  if (threadId.endsWith('@chatroom') || group?.classification?.category === 'group' || contact?.classification?.category === 'group') {
    return 'T02';
  }
  const contactCategory = contact?.classification?.category;
  if (contactCategory === 'business' || threadId.startsWith('gh_')) {
    return 'T04';
  }
  if (contactCategory === 'system' || contactCategory === 'openim_customer_service' || SYSTEM_PEERS.has(threadId) || threadId.endsWith('@kefu.openim')) {
    return 'T05';
  }
  return 'T01';
}

const MESSAGE_TYPES: Record<number, string> = {
  1: 'M01', 3: 'M02', 34: 'M03', 42: 'M04', 43: 'M05', 47: 'M06', 48: 'M07', 10000: 'M19', 10002: 'M20',
};
const APP_MESSAGE_TYPES: Record<number, string> = {
  1: 'M08', 3: 'M09', 4: 'M09', 5: 'M09', 6: 'M10', 8: 'M11', 17: 'M12', 19: 'M13', 40: 'M14', 51: 'M15', 57: 'M16', 74: 'M17', 87: 'M18',
};

export function classifyMessageKind(message: { type: number; appMessageType?: number | null }): string {
  return message.type === 49
    ? (APP_MESSAGE_TYPES[message.appMessageType ?? 0] ?? 'M99')
    : (MESSAGE_TYPES[message.type] ?? 'M99');
}

export function messageCategory(threadId: unknown, contact: { classification?: { category?: string | null } } | null = null) {
  if (typeof threadId !== 'string' || !threadId) return { category: 'other', categorySource: 'unknown' };
  if (isGroupThreadId(threadId)) {
    return { category: 'chat', categorySource: 'identifier' };
  }
  const nativeCategory = contact?.classification?.category;
  if (['business', 'system', 'openim_customer_service'].includes(nativeCategory ?? "")) {
    return { category: 'other', categorySource: 'native' };
  }
  if (['group', 'openim'].includes(nativeCategory ?? "")) return { category: 'chat', categorySource: 'native' };
  if (threadId.startsWith('gh_') || SYSTEM_PEERS.has(threadId) || threadId.endsWith('@kefu.openim')) {
    return { category: 'other', categorySource: 'identifier' };
  }
  // Older native versions omit classification; an unknown private peer is kept
  // as chat for compatibility. Never infer a public account from nickname/body.
  return { category: 'chat', categorySource: 'fallback' };
}
