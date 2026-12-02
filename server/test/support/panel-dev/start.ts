// Dev-only harness: runs the real panel backend (startPanel) on fakes so the frozen web
// panel can be clicked through with `vite`. Not imported by production code or tests.
// No real daemon, login or message: every port below is a synthetic in-memory fake.
//
//   node test/support/panel-dev/start.ts            # panel API on 127.0.0.1:5181
//   SOLWIND_PANEL_URL=http://127.0.0.1:5181 npx vite  (in web/)
//
// Type a scenario on stdin to drive upstream-derived state (see HELP below).
// Throttled latency: SOLWIND_PANEL_DELAY_MS=800 (or `delay 800` on stdin) holds every API
// request except the SSE streams that long before forwarding it to the panel.
// Message-type showcase (README screenshot): SOLWIND_PANEL_SHOWCASE=1 adds one group conversation that
// carries every renderable message type (text, @mention, card, location, sticker, image, voice, video, file,
// channels, link, quote, forward, announcement, system notices, recall, unsupported, endpoint/panel replies).
// Realistic chat load (C8 flash reproduction): SOLWIND_PANEL_REALISTIC=1 adds a busy group with 24
// members and 240 messages, gives every id an avatar (none 404) and serves avatars after
// SOLWIND_PANEL_AVATAR_DELAY_MS (default 120 ms) the first time; `members` on stdin re-arms
// member avatars as not cached upstream (refresh → available) to exercise the refresh queue.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createServer, request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { startPanel } from '../../../src/panel/server.ts';
import { ConfigStore } from '../../../src/config/store.ts';
import { UpstreamCallRecorder, traceNativePort } from '../../../src/panel/debug-actions.ts';
import type { NativePort } from '../../../src/contract/native.ts';
import type { Account, ClientState, Daemon, Message, Metrics, Session } from '../../../src/contract/panel-api.ts';
import type { OneBotEvent } from '../../../src/contract/onebot.ts';
import type { SendIntentRow } from '../../../src/contract/store.ts';
import { toSendDtos, toEndpointDto } from '../../../src/panel/dto-mapper.ts';

const port = Number(process.env.SOLWIND_PANEL_PORT ?? 5181);
let delayMs = Number(process.env.SOLWIND_PANEL_DELAY_MS ?? 0);
const realistic = process.env.SOLWIND_PANEL_REALISTIC === '1';
const showcase = process.env.SOLWIND_PANEL_SHOWCASE === '1';
const avatarDelayMs = Number(process.env.SOLWIND_PANEL_AVATAR_DELAY_MS ?? 120);
const bootstrapToken = 'fixture_bootstrap_token_dev';
const dir = mkdtempSync(join(tmpdir(), 'solwind-panel-dev-'));
const now = () => new Date().toISOString();

// 1×1 white PNG stands in for the login QR; never a real upstream QR.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');

const threads = [
  { id: 'wxid_fixture_peer01', peerId: 'wxid_fixture_peer01', displayName: '示例好友 A', kind: 'direct', classification: null, lastMessage: { createdAt: now() } },
  { id: 'wxid_fixture_peer02', peerId: 'wxid_fixture_peer02', displayName: '示例好友 B', kind: 'direct', classification: null, lastMessage: null },
  { id: '1000000001@chatroom', peerId: '1000000001@chatroom', displayName: '示例群 1', kind: 'group', classification: null, lastMessage: { createdAt: now() } },
  { id: '1000000002@chatroom', peerId: '1000000002@chatroom', displayName: '示例群 2', kind: 'group', classification: null, lastMessage: null },
  { id: 'gh_fixture_news', peerId: 'gh_fixture_news', displayName: '示例公众号', kind: 'direct', classification: 'official_account', lastMessage: null },
  ...Array.from({ length: 30 }, (_, i) => ({ id: `wxid_fixture_more${String(i).padStart(2, '0')}`, peerId: `wxid_fixture_more${String(i).padStart(2, '0')}`, displayName: `示例联系人 ${i + 1}`, kind: 'direct', classification: null, lastMessage: null })),
];

let op = { accountId: 'fixture', createdAt: now(), id: 'op_fixture_1', kind: 'login', result: { qrGeneration: 1, expiresAt: Math.floor(Date.now() / 1000) + 300 } as Record<string, unknown>, state: 'awaiting_scan', updatedAt: now() };
let opSeq = 1;
// `slow-qr` makes the next QR take 4 s (spinner + "正在获取二维码…"); `syncing` is the initial
// contact sync after a successful login (runtime.syncing hook).
let slowQr = false, syncing = false;
const newOp = async () => {
  opSeq++;
  if (slowQr) await new Promise((r) => setTimeout(r, 4000));
  op = { ...op, id: `op_fixture_${opSeq}`, state: 'awaiting_scan', result: { qrGeneration: 1, qrAvailable: true, expiresAt: Math.floor(Date.now() / 1000) + 300 } };
  return op;
};

const account = (): Account => ({
  wxid: 'wxid_fixture_self', selfId: 1234567890, nickname: '示例机器人', alias: 'fixture_bot', state: 'online', loginState: null,
  daemon: { version: 'wx 3.2.1', serverId: 'srv_fixture', url: 'http://127.0.0.1:6174', mode: 'managed', pid: 4242, startedAt: now(), restarts24h: 0, dataDir: '/srv/fixture/agent-wechat' },
  scopes: ['read', 'send', 'media'], since: new Date(Date.now() - 192 * 60000).toISOString(),
  cursor: { current: '120', acked: '118', newest: '120', retainedFrom: '1' },
  stream: { state: 'connected', connectedAt: now(), reconnects24h: 0, lastEventAt: now() },
  pipeline: 'running',
});
const state: ClientState = { account: null, session: { kind: 'first_run', step: 'awaiting_scan' }, daemon: { kind: 'ready' }, login: null };

// —— Synthetic message projections, OneBot events and send intents (C2 pages) ——
const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
const numOf = (id: string) => 1000000000 + [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 1000000000, 7);
const T = {
  a: { id: 'wxid_fixture_peer01', name: '示例好友 A', kind: 'T01', peer: 'P01' },
  g: { id: '1000000001@chatroom', name: '示例群 1', kind: 'T02', peer: 'P04' },
  oa: { id: 'gh_fixture_news', name: '示例公众号', kind: 'T04', peer: 'P07' },
};
const S = {
  a: { id: 'wxid_fixture_peer01', name: '示例好友 A', peer: 'P01' },
  b: { id: 'wxid_fixture_peer02', name: '示例好友 B', card: '群名片 B', role: 'admin', peer: 'P01' },
};
const thread = (t: typeof T.a) => ({ ...t, num: numOf(t.id) });
const sender = (x: typeof S.a | typeof S.b) => ({ ...x, num: numOf(x.id) });
const deliveriesFor = (i: number): Message['deliveries'] => [
  { endpoint: 'fixture', state: (['delivered', 'delivered', 'pending', 'filtered', 'unknown'] as const)[i % 5], ...(i % 5 === 3 ? { reason: '不在白名单' } : {}) },
];
const messages: Message[] = [];
const add = (m: Omit<Message, 'num' | 'deliveries'> & { deliveries?: Message['deliveries'] }) => messages.push({ ...m, num: numOf(m.id), deliveries: m.deliveries ?? deliveriesFor(messages.length) });
for (let i = 0; i < 60; i++) add({ id: `msg_fixture_${String(i).padStart(3, '0')}`, at: ago(240 - i * 3), kind: 'M01', thread: thread(i % 2 ? T.g : T.a), sender: sender(i % 2 ? S.b : S.a), direction: 'incoming', body: `示例文本消息 #${i + 1}${i % 7 === 0 ? ' @示例机器人 ' : ''}`, ...(i % 7 === 0 && i % 2 ? { mentionsSelf: true } : {}) });
add({ id: 'msg_fixture_img', at: ago(20), kind: 'M02', thread: thread(T.g), sender: sender(S.b), direction: 'incoming', body: '[图片]', media: { kind: 'image', state: 'available', size: '184320 B' } });
add({ id: 'msg_fixture_voice', at: ago(18), kind: 'M03', thread: thread(T.a), sender: sender(S.a), direction: 'incoming', body: '[语音]', media: { state: 'pending', duration: '4.2 s' } }); // no kind → no minted url: detail falls back to the retained payload
add({ id: 'msg_fixture_file', at: ago(16), kind: 'M10', thread: thread(T.g), sender: sender(S.a), direction: 'incoming', body: '[文件] 示例.pdf', media: { kind: 'file', state: 'expired', name: '示例.pdf', size: '1258291 B' } });
add({ id: 'msg_fixture_video', at: ago(15), kind: 'M05', thread: thread(T.a), sender: sender(S.a), direction: 'incoming', body: '[视频]', media: { kind: 'video', state: 'unknown', size: '5242880 B', duration: '75 s' } });
add({ id: 'msg_fixture_fwd', at: ago(13), kind: 'M13', thread: thread(T.g), sender: sender(S.b), direction: 'incoming', body: '群聊的聊天记录', forward: { title: '群聊的聊天记录', lines: ['示例好友 A：第一行', '群名片 B：第二行'] } });
add({ id: 'msg_fixture_quote', at: ago(14), kind: 'M16', thread: thread(T.g), sender: sender(S.a), direction: 'incoming', body: '同意', quote: { name: '群名片 B', text: '示例文本消息 #2' } });
add({ id: 'msg_fixture_link', at: ago(12), kind: 'M09', thread: thread(T.oa), sender: sender({ id: 'gh_fixture_news', name: '示例公众号', peer: 'P07' }), direction: 'incoming', body: '示例文章', link: { title: '示例文章', desc: '一段合成摘要', source: '示例公众号' }, deliveries: [] });
add({ id: 'msg_fixture_sys', at: ago(10), kind: 'M19', thread: thread(T.g), sender: null, direction: null, body: '“示例好友 B”修改群名为“示例群 1”' });
add({ id: 'msg_fixture_recall', at: ago(8), kind: 'M21', thread: thread(T.g), sender: sender(S.b), direction: 'incoming', body: '', recalledBy: 'wxid_fixture_peer02' });
add({ id: 'msg_fixture_unsup', at: ago(6), kind: 'M99', thread: thread(T.a), sender: sender(S.a), direction: 'incoming', body: '[未知消息]', unsupported: { type: '49', app: '2000' } });
add({ id: 'msg_fixture_out', at: ago(4), kind: 'M01', thread: thread(T.a), sender: { id: 'wxid_fixture_self', num: 1234567890, name: '示例机器人', peer: 'P01' }, direction: 'outgoing', body: '这是本账号发出的示例消息', deliveries: [] });
// Outgoing messages sent through solwind (C5 source label): endpoint 'fixture' (named MaiBot) or the panel debug page.
const self = { id: 'wxid_fixture_self', num: 1234567890, name: '示例机器人', peer: 'P01' };
const senders = new Map<number, string>();
add({ id: 'msg_fixture_out_bot', at: ago(3), kind: 'M01', thread: thread(T.g), sender: self, direction: 'outgoing', body: '这是 MaiBot 经 OneBot 端点发出的示例回复', deliveries: [] });
add({ id: 'msg_fixture_out_panel', at: ago(2), kind: 'M01', thread: thread(T.g), sender: self, direction: 'outgoing', body: '这是面板调试页发出的示例消息', deliveries: [] });
senders.set(numOf('msg_fixture_out_bot'), 'fixture'); senders.set(numOf('msg_fixture_out_panel'), 'panel');
if (showcase) {
  const g = thread(T.g), ok = (): Message['deliveries'] => [{ endpoint: 'fixture', state: 'delivered' }];
  const show = (name: string, min: number, m: Partial<Message> & { kind: string; body: string }) =>
    add({ id: `msg_fixture_show_${name}`, at: ago(min), thread: g, sender: sender(S.a), direction: 'incoming', deliveries: ok(), ...m });
  show('hello', 34, { kind: 'M01', sender: sender(S.b), body: '大家好，今天演示一下各种消息类型～' });
  show('at', 32, { kind: 'M01', body: '@示例机器人 帮忙整理一下今天的待办', mentionsSelf: true });
  show('card', 30, { kind: 'M04', sender: sender(S.b), body: '[名片] 示例联系人' });
  show('location', 28, { kind: 'M07', body: '[位置] 示例大厦', location: { name: '示例大厦', address: '示例市示例区示例路 1 号', lat: 31.23, lng: 121.47 } });
  show('sticker', 26, { kind: 'M06', sender: sender(S.b), body: '[动画表情]', media: { kind: 'image', state: 'available', size: '40960 B' } });
  show('voice', 24, { kind: 'M03', body: '[语音]', media: { kind: 'voice', state: 'available', duration: '6 s' } });
  show('video', 22, { kind: 'M05', sender: sender(S.b), body: '[视频]', media: { kind: 'video', state: 'available', size: '5242880 B', duration: '38 s' } });
  show('channels', 17, { kind: 'M15', body: '[视频号] 示例视频号动态', link: { title: '示例视频号动态', desc: '1.2 万次播放', source: '示例视频号' } });
  show('link', 16, { kind: 'M09', sender: sender(S.b), body: '示例文章：如何接入后端', link: { title: '示例文章：如何接入后端', desc: '一段合成摘要', source: '示例公众号' } });
  show('notice12', 11, { kind: 'M12', sender: null, direction: null, body: '“示例好友 A”发起了位置共享', deliveries: [] });
  show('announce', 9.5, { kind: 'M18', sender: null, direction: null, body: '本周六 10:00 示例活动，请大家准时参加。', deliveries: [] });
  show('unsup', 6.5, { kind: 'M99', sender: sender(S.b), body: '[未知消息]', unsupported: { type: '49', app: '2000' }, deliveries: [{ endpoint: 'fixture', state: 'filtered', reason: '暂不支持转发' }] });
  show('out_img', 2.5, { kind: 'M02', sender: self, direction: 'outgoing', body: '[图片]', media: { kind: 'image', state: 'available', size: '98304 B' }, deliveries: [] });
  senders.set(numOf('msg_fixture_show_out_img'), 'fixture');
}
// Realistic load: a busy group whose 24 members all have avatars.
const busy = { id: '1000000003@chatroom', name: '示例大群', kind: 'T02', peer: 'P04' };
if (realistic) {
  threads.splice(3, 0, { id: busy.id, peerId: busy.id, displayName: busy.name, kind: 'group', classification: null, lastMessage: { createdAt: now() } });
  for (let i = 0; i < 240; i++) {
    const n = i * 7 % 24;
    add({ id: `msg_fixture_busy_${String(i).padStart(3, '0')}`, at: ago(240 - i), kind: 'M01', thread: thread(busy), sender: { id: `wxid_fixture_busy${String(n).padStart(2, '0')}`, num: numOf(`wxid_fixture_busy${String(n).padStart(2, '0')}`), name: `群成员 ${n + 1}`, peer: 'P01' }, direction: 'incoming',
      body: i % 5 ? `第 ${i + 1} 条：${'这是一段比较长的群聊消息，'.repeat(1 + i % 4)}` : `短消息 ${i + 1}` });
  }
}
let liveSeq = 0;
// Retained OneBot payloads: only some messages still have one (others: outbox already settled/cleaned).
const events = new Map<string, OneBotEvent>();
for (const m of messages) {
  if (m.kind === 'M19' || m.kind === 'M21' || m.kind === 'M99' || m.id.endsWith('_000')) continue;
  if (Number(m.id.slice(-3)) % 3 === 0) continue;
  const group = m.thread.kind === 'T02';
  const segment = m.kind === 'M02' ? [{ type: 'image', data: { file: 'fixture.jpg', url: `http://127.0.0.1:${port}/media/fixture_token_img` } }]
    : m.kind === 'M03' ? [{ type: 'record', data: { file: 'fixture.amr', url: `http://127.0.0.1:${port}/media/fixture_token_voice` } }]
    : m.kind === 'M10' ? [{ type: 'file', data: { file: 'fixture.pdf', name: '示例.pdf', url: `http://127.0.0.1:${port}/media/fixture_token_file` } }]
    : [{ type: 'text', data: { text: m.body } }];
  events.set(m.id, { time: Math.floor(Date.parse(m.at) / 1000), self_id: 1234567890, post_type: 'message', message_type: group ? 'group' : 'private', sub_type: group ? 'normal' : 'friend', message_id: m.num, ...(group ? { group_id: m.thread.num } : {}), user_id: m.sender?.num ?? 0, message: segment, raw_message: m.body, font: 0, sender: { user_id: m.sender?.num ?? 0, nickname: m.sender?.name ?? '' }, wechat: { message_id: m.id } } as unknown as OneBotEvent);
}

const intents: SendIntentRow[] = [];
const intent = (callerKey: string, part: number, state: string, min: number, extra: Partial<SendIntentRow> = {}) => intents.push({
  endpoint_id: 'fixture', key: `${callerKey}#${part}`, caller_key: callerKey, part_index: part, upstream_key: `fixture:${callerKey}#${part}`,
  payload_hash: 'fixture', payload: JSON.stringify(part === 1 ? { kind: 'image' } : { text: `示例发送内容（${callerKey}）` }), action: 'send_group_msg', thread_id: '1000000001@chatroom', state,
  native_send_id: state === 'accepted' ? `ns_fixture_${callerKey}_${part}` : null, native_job_id: null, message_num: null, server_id: null,
  error_code: null, failure_detail: null, created_at: ago(min), updated_at: ago(min), expires_at: null, ...extra,
});
intent('k-accepted', 0, 'accepted', 50);
intent('k-multi', 0, 'accepted', 40, { native_job_id: 'job_fixture_1' });
intent('k-multi', 1, 'needs_review', 40, { failure_detail: '第 2 条提交后连接中断，结果未知' });
intent('k-failed', 0, 'failed', 35, { action: 'send_private_msg', thread_id: 'wxid_fixture_peer01', error_code: 'rate_limited', failure_detail: '上游拒绝：rate_limited' });
intent('k-queued', 0, 'queued', 3);
intent('k-inflight', 0, 'inflight', 2, { native_job_id: 'job_fixture_2' });
intent('k-review', 0, 'needs_review', 30, { action: 'send_private_msg', thread_id: 'wxid_fixture_peer01', failure_detail: '提交超时，结果未知' });
const reviews = new Map<string, 'sent' | 'not_sent'>();
let lastDebugKey: string | undefined, endpointState = 'connected', dropped = 0;
const intentRows = () => intents.map((r) => { const v = reviews.get(r.caller_key); return v ? { ...r, failure_detail: `Manual review: ${v}${r.failure_detail ? '; ' + r.failure_detail : ''}` } : r; });
const threadNames = new Map([['1000000001@chatroom', '示例群 1'], ['wxid_fixture_peer01', '示例好友 A']]);
const needsReviewSends = () => toSendDtos(intentRows().filter((r) => !reviews.has(r.caller_key)), threadNames).filter((s) => s.state === 'needs_review');

// Sync operations: running for a few polls, then succeed (or fail with a code after `sync-fail`).
let syncFails = false;
const syncOps = new Map<string, { polls: number; fail: boolean }>();
const startSync = (part: 'contacts' | 'groups') => {
  const id = `op_fixture_${part}_${syncOps.size + 1}`;
  syncOps.set(id, { polls: 0, fail: syncFails && part === 'groups' });
  return { accountId: 'fixture', createdAt: now(), updatedAt: now(), id, kind: part === 'contacts' ? 'contact-sync' : 'group-sync', state: 'running', result: null };
};
const syncOperation = (id: string) => {
  const s = syncOps.get(id); if (!s) throw Object.assign(new Error('missing'), { status: 404, code: 'operation_expired' });
  s.polls++;
  const done = s.polls >= (id.includes('groups') ? 3 : 2);
  return { accountId: 'fixture', createdAt: now(), updatedAt: now(), id, kind: 'sync', state: !done ? 'running' : s.fail ? 'failed' : 'succeeded', result: done && s.fail ? { code: 'rate_limited' } : null };
};

const recorder = new UpstreamCallRecorder();
const native = traceNativePort({
  status: async () => ({}),
  account: async () => ({ id: 'fixture', ownUsername: 'wxid_fixture_self', alias: 'fixture_bot', authenticated: state.session?.kind === 'online', connection: 'online', autoConnect: true }),
  capabilities: async () => ({ mediaUploadMaxBytes: 25 * 1024 * 1024 }),
  login: async () => newOp(), loginAttempt: async () => op,
  cancelLogin: async () => ({ ...(op = { ...op, state: 'cancelled' }) }), loginQr: async () => PNG,
  connect: async () => { setSession({ kind: 'online' }); return op; },
  disconnect: async () => { setSession({ kind: 'disconnected', at: now() }); },
  logoutLocal: async () => { setSession({ kind: 'signed_out', reason: 'panel_logout', at: now(), step: 'awaiting_scan' }); state.account = null; },
  syncContacts: async () => startSync('contacts'),
  syncGroups: async () => startSync('groups'),
  contact: async (id: string) => ({ id, username: id, alias: null, nickname: null, displayName: null, remark: null, relation: id.startsWith('gh_') ? 'none' : 'friend' }),
  threads: async () => ({ items: threads, nextCursor: null }),
  group: async (id: string) => ({ id, ownerId: id === '1000000001@chatroom' ? 'wxid_fixture_self' : 'wxid_fixture_peer01', administratorIds: [], isInGroup: true }),
  members: async (id: string) => ({ items: Array.from({ length: id === '1000000001@chatroom' ? 37 : 5 }, (_, i) => ({ username: `wxid_fixture_member${i}` })), nextCursor: null }),
  operation: async (id: string) => syncOperation(id),
  message: async (id: string) => { const m = messages.find((x) => x.id === id); return m ? { body: m.body, recall: m.kind === 'M21' } : undefined; },
  // Upstream history stands in for the projection rows (newest first, offset cursor); the panel
  // overlays the projection row for every id, so only identity fields are needed here.
  history: async (threadId: string, q?: { cursor?: string | null; limit?: number | null }) => {
    const rows = messages.filter((m) => m.thread.id === threadId).sort((a, b) => b.at.localeCompare(a.at));
    const offset = Number(q?.cursor ?? 0), limit = q?.limit ?? 50;
    return { items: rows.slice(offset, offset + limit).map((m) => ({ id: m.id, accountId: 'fixture', threadId, createdAt: m.at, recall: m.kind === 'M21' ? { observedAt: m.at } : null })), nextCursor: offset + limit < rows.length ? String(offset + limit) : null };
  },
} as unknown as NativePort, recorder);

const config = new ConfigStore({ dataDir: dir });
await config.createEndpoint({ 'endpoints[].id': 'fixture', 'endpoints[].name': 'MaiBot', 'endpoints[].type': 'httpPost', 'endpoints[].url': 'http://127.0.0.1:9/' });

/** Synthetic avatar: a solid 8×8 PNG whose colour derives from the id. Ids ending in an odd digit
 * have no cached avatar (404 → initials), like an upstream contact whose picture was never fetched. */
const refreshable = new Set<string>();
function avatarPng(id: string) {
  if (refreshable.has(id) || (!realistic && /[13579]$/.test(id))) throw Object.assign(new Error('not cached'), { status: 404 });
  const h = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(8, 0); ihdr.writeUInt32BE(8, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: 8 }, () => [h & 255, (h >> 8) & 255, (h >> 16) & 255]).flat())]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array(8).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const conversations: { native: string; forward: 'default' | 'on' | 'off'; last_inbound_at: null }[] = [];
// Synthetic hourly trend (daytime peak, quiet nights); `trend-empty` toggles an all-zero day.
let trendEmpty = false;
const hourly = (): Metrics['hourly'] => {
  const last = Date.now() - (Date.now() % 3600000);
  return Array.from({ length: 24 }, (_, i) => {
    const at = new Date(last - (23 - i) * 3600000), h = at.getHours();
    const wave = h >= 8 && h <= 23 ? Math.round(18 + 14 * Math.sin(((h - 8) / 15) * Math.PI) + ((i * 7) % 5)) : (i % 3);
    return { at: at.toISOString(), inbound: trendEmpty ? 0 : wave, outbound: trendEmpty ? 0 : Math.round(wave * 0.4) };
  });
};
const metrics = (): Metrics => ({ inbound24h: 12, forwarded24h: 9, filtered24h: 3, outbound24h: 4, needsReview: needsReviewSends().length, failed24h: 0, idMap: { users: 31, groups: 2, messages: 12 }, storage: { dbMB: 1.2, mediaCacheMB: 0, mediaCacheLimitMB: 2048 }, lagEvents: 2, hourly: hourly() });

const panel = await startPanel({
  dataDir: dir, config, native, host: '127.0.0.1', port: 0, publicOrigin: `http://127.0.0.1:${port}`, bootstrapToken, recorder,
  webRoot: fileURLToPath(new URL('../../../../web/dist/', import.meta.url)),
  dispatcher: { invoke: async (req) => {
    await native.account();
    // Debug sends become an inflight fixture intent; `send-accept` settles the latest one.
    const key = (req.params as { idempotency_key?: unknown } | undefined)?.idempotency_key;
    if (typeof key === 'string') { intent(key, 0, 'inflight', 0); lastDebugKey = key; }
    return { status: 'ok', retcode: 0, data: { action: req.action, fixture: true }, message: '', wording: '', echo: null };
  } },
  store: {
    message: (_account: string, id: string) => ({ account_id: 'fixture', native: id, num: numOf(id), thread_id: '', server_id: null, first_seen: now(), expires_at: '' }),
    peer: (kind, id) => ({ kind, native: id, num: 1000000000 + [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 1000000000, 7), first_seen: now() }),
    endpointLogs: () => ({ items: [], total: 0 }),
    sendIntents: (q: { endpointId?: string }) => { const items = intentRows().filter((r) => !q.endpointId || r.endpoint_id === q.endpointId); return { items, total: items.length }; },
    deliveries: (_account: string, id: string) => (messages.find((m) => m.id === id)?.deliveries ?? []).map((d) => ({ endpoint_id: d.endpoint, account_id: 'fixture', message_native: id, cursor: '1', state: d.state, reason: d.reason ?? null, updated_at: now() })),
    panelMessages: () => messages,
    panelMessageEvent: (_account: string, id: string) => events.get(id) ?? null,
    conversations: () => conversations,
    setConversation: (id, forward) => { const row = conversations.find((c) => c.native === id); if (row) row.forward = forward; else conversations.push({ native: id, forward, last_inbound_at: null }); },
    reviewSend: (_ep: string, key: string, resolution: 'sent' | 'not_sent') => { reviews.set(key, resolution); },
  } as Parameters<typeof startPanel>[0]['store'],
  runtime: {
    state: async () => structuredClone(state),
    restart: async () => { setDaemon({ kind: 'starting' }); setTimeout(() => setDaemon({ kind: 'ready' }), 2000); },
    skipToLatest: async () => { if (state.account) state.account.pipeline = 'running'; publish(); },
    avatar: async (id) => { if (realistic) await new Promise((r) => setTimeout(r, avatarDelayMs)); return { bytes: avatarPng(id ?? 'wxid_fixture_self'), contentType: 'image/png' }; },
    // Like the real daemon: the refresh operation succeeds after a moment and the picture is then cached.
    refreshAvatar: async (id, room) => { console.log(`avatar refresh requested: ${id}${room ? ` (room ${room})` : ''}`); await new Promise((r) => setTimeout(r, 1500)); refreshable.delete(id); },
    syncing: () => syncing,
  },
  metrics, needsReview: () => needsReviewSends(),
  mediaLink: (id, kind) => `http://127.0.0.1:${port}/media/fixture_${kind}_${encodeURIComponent(id)}`,
  sendStatus: async (_ep, key) => {
    const parts = intentRows().filter((r) => r.caller_key === key);
    return { idempotency_key: key, state: parts.some((p) => p.state === 'needs_review') ? 'needs_review' : parts[0]?.state ?? 'unknown', needs_review: parts.some((p) => p.state === 'needs_review'), parts: parts.map((p) => ({ key: p.upstream_key, state: p.state, ...(p.native_send_id ? { native_send_id: p.native_send_id } : {}), ...(p.native_job_id ? { job_id: p.native_job_id } : {}), ...(p.error_code ? { error_code: p.error_code } : {}), ...(p.state === 'inflight' ? { progress: 0.4 } : {}) })) };
  },
  cancelSend: async (_ep, key) => {
    const parts = intents.filter((r) => r.caller_key === key);
    // Upstream refuses anything it already started; only queued intents cancel.
    if (!parts.every((p) => p.state === 'queued')) throw Object.assign(new Error('refused'), { status: 409, code: 'send_not_cancellable', upstreamMessage: '这条发送已经交给微信处理，不能再取消。' });
    for (const p of parts) p.state = 'cancelled';
  },
  messageSenders: (nums) => new Map(nums.flatMap((n) => (senders.has(n) ? [[n, senders.get(n)!] as const] : []))),
  endpointRuntime: (id) => ({ state: config.getEndpoint(id)?.['endpoints[].enabled'] ? endpointState : 'disabled', clients: endpointState === 'connected' ? 1 : 0, outbox: { pending: endpointState === 'connected' ? 0 : 7, bytes: 0 } }),
});
config.setObservables(() => ({ 'endpoints[].outbox.dropped': Object.fromEntries(config.getEndpoints().map((ep) => [ep['endpoints[].id'], dropped])) }));
function setEndpointState(next: string) {
  endpointState = next;
  for (const ep of config.getEndpoints()) panel.streams.state({ event: 'endpoint', data: toEndpointDto(ep, { state: ep['endpoints[].enabled'] ? next : 'disabled', clients: next === 'connected' ? 1 : 0, outbox: { pending: next === 'connected' ? 0 : 7, bytes: 0 } }) });
  console.log(`endpoint state: ${next}`);
}

// Front proxy on the public port: the panel itself listens on an ephemeral port behind it.
const proxy = createServer((req, res) => {
  const forward = () => {
    const up = request({ host: '127.0.0.1', port: panel.port, method: req.method, path: req.url, headers: req.headers }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  };
  if (delayMs > 0 && req.url?.startsWith('/api/') && !req.url.includes('/stream')) setTimeout(forward, delayMs); else forward();
});
await new Promise<void>((ok) => proxy.listen(port, '127.0.0.1', ok));

function publish() {
  panel.streams.state({ event: 'session', data: state.session });
  panel.streams.state({ event: 'daemon', data: state.daemon });
  panel.streams.state({ event: 'account', data: state.account });
  panel.streams.state({ event: 'metrics', data: metrics() });
}
function setSession(session: Session | null) { state.session = session; if (session?.kind === 'online') state.account ??= account(); publish(); }
function setDaemon(daemon: Daemon) {
  state.daemon = daemon;
  // Daemon unavailable: account state unknown and pipeline paused, never signed_out.
  if (daemon.kind !== 'ready') { state.session = null; if (state.account) state.account.pipeline = 'paused'; }
  else { state.session ??= { kind: 'online' }; if (state.account) state.account.pipeline = 'running'; }
  publish();
}
/** Upstream login state change; the panel's own login watcher (1 s) also re-reads and pushes it. */
function loginStep(next: string, result: Record<string, unknown> = op.result) {
  op = { ...op, state: next, result, updatedAt: now() };
  if (!panel.client.login) return void console.log('no active login attempt: open the QR first');
  void panel.client.poke();
}

const HELP = `scenarios: online | first_run | signed_out | kicked | disconnected | reconnecting | unknown
  daemon-starting | daemon-restarting | daemon-stopped | daemon-ready
  login-starting | scan | approve | login-ok | synced | expire | login-fail | slow-qr
  ep-connected | ep-listening | ep-reconnecting | ep-auth-failed | ep-error | dropped | send-accept
  trend-empty | cursor-expired | review | message | message-a | message-busy | outbound | delivered | recall | log-off | sync-fail | members | log | activity
  delay <ms> (API latency, 0 = off) | help`;
const scenarios: Record<string, () => void> = {
  online: () => { setDaemon({ kind: 'ready' }); setSession({ kind: 'online' }); },
  first_run: () => { state.account = null; setSession({ kind: 'first_run', step: 'awaiting_scan' }); },
  signed_out: () => setSession({ kind: 'signed_out', reason: 'external_logout', at: now(), step: 'awaiting_scan' }),
  kicked: () => setSession({ kind: 'signed_out', reason: 'auth_required', at: now(), source: 'heartbeat', serviceCode: -13, step: 'awaiting_scan' }),
  disconnected: () => setSession({ kind: 'disconnected', at: now() }),
  reconnecting: () => setSession({ kind: 'reconnecting', since: now(), attempt: 3, nextRetrySec: 8 }),
  unknown: () => setSession(null),
  'daemon-starting': () => setDaemon({ kind: 'starting' }),
  'daemon-restarting': () => setDaemon({ kind: 'restarting', at: now(), exitCode: 137, attempt: 2, maxAttempts: 5, nextRetrySec: 6 }),
  'daemon-stopped': () => setDaemon({ kind: 'stopped', at: now(), exitCode: 1, attempts: 5 }),
  'daemon-ready': () => setDaemon({ kind: 'ready' }),
  // Login steps (upstream operation states): queued → awaiting_scan → awaiting_approval →
  // authenticating → succeeded (+ syncing) → online; expired/failed offer the refresh control.
  'login-starting': () => loginStep('queued', { qrGeneration: op.result.qrGeneration, qrAvailable: false }),
  scan: () => loginStep('awaiting_approval'),
  approve: () => loginStep('authenticating', {}),
  'login-ok': () => { syncing = true; state.session = { kind: 'online', firstLoginDone: true }; state.account ??= account(); loginStep('succeeded', {}); },
  synced: () => { syncing = false; void panel.client.poke(); },
  expire: () => loginStep('expired', { ...op.result, reason: 'attempt_deadline' }),
  'login-fail': () => loginStep('failed', { code: 'login_poll_failed' }),
  'slow-qr': () => { slowQr = !slowQr; console.log(`next QR takes 4 s: ${slowQr}`); },
  'trend-empty': () => { trendEmpty = !trendEmpty; publish(); console.log(`trend empty: ${trendEmpty}`); },
  'cursor-expired': () => { if (state.account) state.account.pipeline = 'cursor_expired'; publish(); },
  review: () => { const key = `k-review-${Date.now()}`; intent(key, 0, 'needs_review', 0, { failure_detail: '提交后连接中断，结果未知。' }); const s = needsReviewSends().find((x) => x.id.endsWith(key)); if (s) panel.streams.state({ event: 'send', data: s }); publish(); },
  message: () => { liveSeq++; add({ id: `msg_fixture_live${liveSeq}`, at: now(), kind: 'M01', thread: thread(T.g), sender: sender(S.b), direction: 'incoming', body: `新到的示例消息 ${liveSeq}` }); panel.publishMessage(messages[messages.length - 1]); console.log('added message (pushed)'); },
  'message-busy': () => { liveSeq++; const n = liveSeq % 24; add({ id: `msg_fixture_live${liveSeq}`, at: now(), kind: 'M01', thread: thread(busy), sender: { id: `wxid_fixture_busy${String(n).padStart(2, '0')}`, num: numOf(`wxid_fixture_busy${String(n).padStart(2, '0')}`), name: `群成员 ${n + 1}`, peer: 'P01' }, direction: 'incoming', body: `大群的新消息 ${liveSeq}` }); panel.publishMessage(messages[messages.length - 1]); console.log('added message to 示例大群 (pushed)'); },
  'message-a': () => { liveSeq++; add({ id: `msg_fixture_live${liveSeq}`, at: now(), kind: 'M01', thread: thread(T.a), sender: sender(S.a), direction: 'incoming', body: `示例好友 A 的新消息 ${liveSeq}` }); panel.publishMessage(messages[messages.length - 1]); console.log('added message to 示例好友 A (pushed)'); },
  outbound: () => { liveSeq++; const id = `msg_fixture_live_out${liveSeq}`; add({ id, at: now(), kind: 'M01', thread: thread(T.g), sender: self, direction: 'outgoing', body: `MaiBot 的实时回复 ${liveSeq}`, deliveries: [] }); senders.set(numOf(id), 'fixture'); panel.publishMessage(messages[messages.length - 1]); console.log(`added ${id} from endpoint MaiBot (pushed)`); },
  delivered: () => { const m = messages.findLast((x) => x.deliveries.some((d) => d.state === 'pending')); if (!m) return void console.log('no pending delivery'); m.deliveries = m.deliveries.map((d) => ({ ...d, state: 'delivered' })); panel.publishMessage(m); console.log(`${m.id} delivered (pushed)`); },
  recall: () => { const m = messages.findLast((x) => x.id.startsWith('msg_fixture_live') && x.kind !== 'M21'); if (!m) return void console.log('no live message to recall'); m.kind = 'M21'; m.recalledBy = m.sender?.id; panel.publishMessage(m); console.log(`recalled ${m.id} (pushed)`); },
  'log-off': () => void config.patchGlobal(config.snapshot().revision, { 'messageLog.enabled': false }).then(() => console.log('messageLog.enabled=false')),
  members: () => { for (let i = 0; i < 24; i++) refreshable.add(`wxid_fixture_busy${String(i).padStart(2, '0')}`); console.log('busy-group member avatars: not cached upstream until refreshed (restart the panel API to drop its cache)'); },
  'sync-fail': () => { syncFails = !syncFails; console.log(`next group sync fails: ${syncFails}`); },
  log: () => panel.streams.log({ at: now(), level: 'warn', source: 'manager', text: 'fixture: manual log line' }),
  activity: () => panel.streams.activity({ at: now(), kind: 'action', endpoint: 'fixture', label: 'get_status', summary: 'fixture 调用 get_status', ok: true, ms: 3, payload: { params: {}, response: { status: 'ok', retcode: 0 } } }),
  'ep-connected': () => setEndpointState('connected'),
  'ep-listening': () => setEndpointState('listening'),
  'ep-reconnecting': () => setEndpointState('reconnecting'),
  'ep-auth-failed': () => setEndpointState('auth_failed'),
  'ep-error': () => setEndpointState('error'),
  dropped: () => { dropped += 120; publish(); console.log(`outbox dropped (every endpoint): ${dropped}`); },
  'send-accept': () => {
    const row = intents.find((r) => r.caller_key === lastDebugKey); if (!row) return void console.log('no debug send yet');
    row.state = 'accepted'; void panel.sendEvent().then(() => console.log(`${lastDebugKey} accepted (send-status pushed)`));
  },
  help: () => console.log(HELP),
};

let tick = 0;
const timer = setInterval(() => {
  tick++;
  panel.streams.log({ at: now(), level: tick % 5 ? 'info' : 'debug', source: (['pipeline', 'native', 'endpoint', 'media', 'manager'] as const)[tick % 5], text: `fixture: 合成日志 #${tick}` });
  panel.streams.activity({ at: now(), kind: tick % 2 ? 'upstream' : 'event', ...(tick % 2 ? {} : { endpoint: 'fixture' }), label: tick % 2 ? 'message.committed' : 'message.group', summary: `fixture 合成活动 #${tick}`, cursor: String(100 + tick), payload: { fixture: true, tick } });
}, 3000);

for (let i = 0; i < 140; i++) panel.streams.log({ at: new Date(Date.now() - (140 - i) * 60000).toISOString(), level: (['info', 'warn', 'error', 'debug'] as const)[i % 4], source: 'pipeline', text: `fixture: 历史日志 #${i + 1}` });

console.log(`panel API on http://127.0.0.1:${port}  data dir ${dir}${delayMs > 0 ? `  API delay ${delayMs} ms` : ''}`);
console.log(`bootstrap token: ${bootstrapToken}`);
console.log(HELP);
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const d = /^delay\s+(\d+)$/.exec(line.trim());
  if (d) { delayMs = Number(d[1]); console.log(`API delay ${delayMs} ms`); return; }
  const run = scenarios[line.trim()]; if (run) run(); else if (line.trim()) console.log(`unknown: ${line.trim()}\n${HELP}`); });
const shutdown = async () => { clearInterval(timer); rl.close(); proxy.close(); proxy.closeAllConnections(); await panel.close(); rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
