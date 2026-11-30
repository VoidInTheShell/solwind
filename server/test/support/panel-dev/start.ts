// Dev-only harness: runs the real panel backend (startPanel) on fakes so the frozen web
// panel can be clicked through with `vite`. Not imported by production code or tests.
// No real daemon, login or message: every port below is a synthetic in-memory fake.
//
//   node test/support/panel-dev/start.ts            # panel API on 127.0.0.1:5181
//   SOLWIND_PANEL_URL=http://127.0.0.1:5181 npx vite  (in web/)
//
// Type a scenario on stdin to drive upstream-derived state (see HELP below).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { startPanel } from '../../../src/panel/server.ts';
import { ConfigStore } from '../../../src/config/store.ts';
import { UpstreamCallRecorder, traceNativePort } from '../../../src/panel/debug-actions.ts';
import type { NativePort } from '../../../src/contract/native.ts';
import type { Account, ClientState, Daemon, Metrics, Send, Session } from '../../../src/contract/panel-api.ts';

const port = Number(process.env.SOLWIND_PANEL_PORT ?? 5181);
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
const newOp = () => {
  opSeq++;
  op = { ...op, id: `op_fixture_${opSeq}`, state: 'awaiting_scan', result: { qrGeneration: 1, expiresAt: Math.floor(Date.now() / 1000) + 300 } };
  return op;
};

const account = (): Account => ({
  wxid: 'wxid_fixture_self', selfId: 1234567890, nickname: '示例机器人', alias: 'fixture_bot', state: 'online', loginState: null,
  daemon: { version: 'wx 3.2.1', serverId: 'srv_fixture', url: 'http://127.0.0.1:6174', mode: 'managed', pid: 4242, startedAt: now(), restarts24h: 0, dataDir: '/srv/fixture/agent-wechat' },
  scopes: ['read', 'send', 'media'], since: now(),
  cursor: { current: '120', acked: '118', newest: '120', retainedFrom: '1' },
  stream: { state: 'connected', connectedAt: now(), reconnects24h: 0, lastEventAt: now() },
  pipeline: 'running',
});
const state: ClientState = { account: null, session: { kind: 'first_run', step: 'awaiting_scan' }, daemon: { kind: 'ready' }, login: null };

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
  syncContacts: async () => ({ ...op, id: 'op_fixture_contacts', kind: 'contact-sync' }),
  syncGroups: async () => ({ ...op, id: 'op_fixture_groups', kind: 'group-sync' }),
  threads: async () => ({ items: threads, nextCursor: null }),
} as unknown as NativePort, recorder);

const config = new ConfigStore({ dataDir: dir });
const conversations: { native: string; forward: 'default' | 'on' | 'off'; last_inbound_at: null }[] = [];
const metrics = (): Metrics => ({ inbound24h: 12, forwarded24h: 9, filtered24h: 3, outbound24h: 4, needsReview: needsReview.length, failed24h: 0, idMap: { users: 31, groups: 2, messages: 12 }, storage: { dbMB: 1.2, mediaCacheMB: 0, mediaCacheLimitMB: 2048 }, lagEvents: 2 });
const needsReview: Send[] = [];

const panel = await startPanel({
  dataDir: dir, config, native, host: '127.0.0.1', port, bootstrapToken, recorder,
  webRoot: fileURLToPath(new URL('../../../../web/dist/', import.meta.url)),
  dispatcher: { invoke: async (req) => { await native.account(); return { status: 'ok', retcode: 0, data: { action: req.action, fixture: true }, message: '', wording: '', echo: null }; } },
  store: {
    peer: (kind, id) => ({ kind, native: id, num: 1000000000 + [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 1000000000, 7), first_seen: now() }),
    endpointLogs: () => ({ items: [], total: 0 }), sendIntents: () => ({ items: [], total: 0 }), deliveries: () => [],
    conversations: () => conversations,
    setConversation: (id, forward) => { const row = conversations.find((c) => c.native === id); if (row) row.forward = forward; else conversations.push({ native: id, forward, last_inbound_at: null }); },
    reviewSend: () => {},
  } as Parameters<typeof startPanel>[0]['store'],
  runtime: {
    state: async () => structuredClone(state),
    restart: async () => { setDaemon({ kind: 'starting' }); setTimeout(() => setDaemon({ kind: 'ready' }), 2000); },
    skipToLatest: async () => { if (state.account) state.account.pipeline = 'running'; publish(); },
    avatar: async () => ({ bytes: PNG, contentType: 'image/png' }),
  },
  metrics, needsReview: () => needsReview,
  endpointRuntime: (id) => ({ state: config.getEndpoint(id)?.['endpoints[].enabled'] ? 'connected' : 'disabled', clients: 1, outbox: { pending: 0, bytes: 0 } }),
});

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
function loginStep(next: string) {
  op = { ...op, state: next, updatedAt: now() };
  panel.streams.state({ event: 'login', data: { ...panel.client.attempt(op), session: state.session ?? { kind: 'first_run', step: 'awaiting_scan' } } });
}

const HELP = `scenarios: online | first_run | signed_out | kicked | disconnected | reconnecting | unknown
  daemon-starting | daemon-restarting | daemon-stopped | daemon-ready
  scan | approve | expire | cursor-expired | review | log | activity | help`;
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
  scan: () => loginStep('awaiting_approval'),
  approve: () => { loginStep('succeeded'); setSession({ kind: 'online', firstLoginDone: true }); panel.streams.state({ event: 'login', data: null }); },
  expire: () => loginStep('expired'),
  'cursor-expired': () => { if (state.account) state.account.pipeline = 'cursor_expired'; publish(); },
  review: () => { const s: Send = { id: `send_fixture_${Date.now()}`, key: 'fixture:key#0', at: now(), endpoint: 'fixture', action: 'send_group_msg', thread: '示例群 1', summary: '示例', parts: 1, state: 'needs_review', detail: '提交后连接中断，结果未知。' }; needsReview.push(s); panel.streams.state({ event: 'send', data: s }); publish(); },
  log: () => panel.streams.log({ at: now(), level: 'warn', source: 'manager', text: 'fixture: manual log line' }),
  activity: () => panel.streams.activity({ at: now(), kind: 'action', endpoint: 'fixture', label: 'get_status', summary: 'fixture 调用 get_status', ok: true, ms: 3, payload: { params: {}, response: { status: 'ok', retcode: 0 } } }),
  help: () => console.log(HELP),
};

let tick = 0;
const timer = setInterval(() => {
  tick++;
  panel.streams.log({ at: now(), level: tick % 5 ? 'info' : 'debug', source: (['pipeline', 'native', 'endpoint', 'media', 'manager'] as const)[tick % 5], text: `fixture: 合成日志 #${tick}` });
  panel.streams.activity({ at: now(), kind: tick % 2 ? 'upstream' : 'event', ...(tick % 2 ? {} : { endpoint: 'fixture' }), label: tick % 2 ? 'message.committed' : 'message.group', summary: `fixture 合成活动 #${tick}`, cursor: String(100 + tick), payload: { fixture: true, tick } });
}, 3000);

for (let i = 0; i < 140; i++) panel.streams.log({ at: new Date(Date.now() - (140 - i) * 60000).toISOString(), level: (['info', 'warn', 'error', 'debug'] as const)[i % 4], source: 'pipeline', text: `fixture: 历史日志 #${i + 1}` });

console.log(`panel API on http://127.0.0.1:${panel.port}  data dir ${dir}`);
console.log(`bootstrap token: ${bootstrapToken}`);
console.log(HELP);
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => { const run = scenarios[line.trim()]; if (run) run(); else if (line.trim()) console.log(`unknown: ${line.trim()}\n${HELP}`); });
const shutdown = async () => { clearInterval(timer); rl.close(); await panel.close(); rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
