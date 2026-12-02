import type { StorePort, PanelStorePort, IdMapRow, MessageMapRow, SendIntentRow } from '../../../src/contract/store.ts';
import type { NativePort, NativeMessage } from '../../../src/contract/native.ts';
import { ALL_MESSAGE_KINDS } from '../../../src/config/store.ts';
import type { EndpointConfig } from '../../../src/contract/config.ts';

export function memoryStore() {
  const peers: IdMapRow[] = [], messages: MessageMapRow[] = [], sends: SendIntentRow[] = [];
  let inTransaction = false;
  const conversations: ReturnType<PanelStorePort['conversations']> = [];
  const store: StorePort & Pick<PanelStorePort, 'conversations'> = {
    conversations: () => conversations,
    bind() {}, transaction(work) { inTransaction = true; try { return work(); } finally { inTransaction = false; } },
    peer(kind, native) { let row = peers.find(r => r.kind === kind && r.native === native); if (!row) { row = { kind, native, num: peers.length + 1000000000, first_seen: '' }; peers.push(row); } return row; },
    nativePeer: (kind, num) => peers.find(r => r.kind === kind && r.num === num),
    message(account_id, native, details) { let row = messages.find(r => r.native === native && r.account_id === account_id); if (!row) { row = { account_id, native, num: messages.length + 1, server_id: details?.serverId ?? null, thread_id: details?.threadId ?? '', first_seen: '', expires_at: '' }; messages.push(row); } return row; },
    findMessage: (account, query) => messages.find(r => r.account_id === account && ('native' in query ? r.native === query.native : r.thread_id === query.threadId && r.server_id === query.serverId)),
    nativeMessage: num => messages.find(r => r.num === num),
    beginSend(intent) { const old = sends.find(r => r.endpoint_id === intent.endpoint_id && r.key === intent.key); if (old) return old; sends.push({ ...intent }); return sends.at(-1)!; },
    send: (endpoint, key) => sends.filter(r => r.endpoint_id === endpoint && r.caller_key === key),
    updateSend(endpoint, key, patch) { Object.assign(sends.find(r => r.endpoint_id === endpoint && r.key === key)!, patch); },
    cursor: consumer => ({ consumer, persisted: '', acked: '', updated_at: '' }), acceptEvent() {}, markAcked() {}, pending: () => [], settleDelivery() {}, claimPost: () => { throw Error('unused'); }, settlePost() {}, appendEndpointLog() {}, close() {},
  };
  return { store, peers, messages, sends, conversations, inTransaction: () => inTransaction };
}
export const binding = { serverId: 'fixture_server', accountId: 'fixture_account', ownUsername: 'wxid_fixture_self' };
export function endpoint(): EndpointConfig {
  // Only fields consumed by B1; other transport/config fields are irrelevant to these port tests.
  return { id: 'fixture_endpoint', messageFormat: 'array', reportSelfMessage: false, compat: { identity: 'solwind' }, policy: {
    inbound: { privateEnabled: true, privateAllowlist: [], groupMode: 'all', groupAllowlist: [], groupBlocklist: [], userBlocklist: [], conversationTypes: ['T01', 'T02', 'T03'], groupAtSelfOnly: false, officialAccountAsNotice: false, systemAsNotice: false, forwardRecalls: true, forwardFriendRequests: true, messageTypes: [...ALL_MESSAGE_KINDS] },
    outbound: { targetScope: 'mapped_only', replyWindowSeconds: 3600 },
    rateLimit: { perConversationPerMinute: 0, globalPerMinute: 0, burst: 5, onExceed: 'queue', minIntervalMs: 0 },
    actions: { send: true, deny: [] }, unsupportedSegment: 'reject',
  } } as EndpointConfig;
}
export function message(patch: Partial<NativeMessage> = {}): NativeMessage {
  return { accountId: binding.accountId, id: 'fixture_message', threadId: 'wxid_fixture_friend', senderId: 'wxid_fixture_friend', serverId: '18446744073709551615', createdAt: '2026-01-01T00:00:00Z', direction: 'incoming', body: 'fixture text', type: 1, appMessageType: null, link: null, media: [], mentions: { state: 'known', all: false, self: false, source: null, userIds: [] }, quote: null, version: '1', ...patch };
}
export function fakeNative(overrides: Partial<NativePort> = {}): NativePort {
  const implemented = {
    account: async () => ({ id: binding.accountId, ownUsername: binding.ownUsername, alias: null, authenticated: true, connection: 'connected', autoConnect: false }),
    capabilities: async () => ({ nativeRuntime: true, officialBinaryRequired: true, textMentions: true, inlineTextMentions: true, quotedTextSend: true, quotedTextSendScopes: [], mediaUploadMaxBytes: 0, mediaSendMaxBytes: {}, mediaKinds: [], downloadQualities: [], groupMutations: [] }),
    message: async () => message(),
    contact: async (id: string) => ({ id, nickname: 'Fixture', displayName: 'Fixture', relation: 'friend' }),
    group: async (id: string) => ({ id, ownerId: null, administratorIds: null, canMentionAll: false }),
    member: async () => ({ member: { id: 'wxid_fixture_friend', username: 'wxid_fixture_friend', nickname: 'Fixture', roomDisplayName: '', mentionName: 'Fixture' } }),
    ...overrides,
  };
  return new Proxy(implemented, { get(target, key) { if (key in target) return Reflect.get(target, key); return () => { throw new Error(`Unexpected native call: ${String(key)}`); }; } }) as NativePort;
}
