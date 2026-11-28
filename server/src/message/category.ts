// Shared source classification for management display and incoming OneBot filtering.
// Classification is about the conversation source, NOT text/image/native message type.
const SYSTEM_PEERS = new Set(['filehelper', 'weixin', 'weibo', 'fmessage', 'floatbottle', 'medianote',
  'qmessage', 'tmessage', 'masssendapp', 'newsapp', 'blogapp', 'qqmail', 'qqsync', 'lbsapp', 'shakeapp',
  'brandsessionholder', 'brandservicesessionholder', 'appbrandcustomerservicemsg', 'service_officialaccounts',
  'notifymessage', 'notification_messages', '@placeholder_foldgroup', '@opencustomerservicemsg', 'wa_app_kefu_message', 'wxzhifu']);

export function messageCategory(threadId: unknown, contact: { classification?: { category?: string | null } } | null = null) {
  if (typeof threadId !== 'string' || !threadId) return { category: 'other', categorySource: 'unknown' };
  if (threadId.endsWith('@chatroom') || threadId.endsWith('@im.chatroom') || threadId.endsWith('@qy_g')) {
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
