import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { waitFor as until } from './support/wait-for.ts';
import WebSocket from 'ws';
import { startSolwind } from '../src/runtime/solwind.ts';
import { AvatarCache } from '../src/panel/avatar.ts';
import type { HistoryPage, Message, Page } from '../src/contract/panel-api.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { fixtureGroupId, fixturePeerId, fixturePng, fixtureSelfId } from './support/fake-agent-wechat/fixtures.ts';

const member = 'wxid_fixture_member1';
const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();

async function composed(t: test.TestContext, extra: Record<string, unknown> = {}, fakeOptions: Parameters<typeof createFakeAgentWechat>[0] = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-c8-'));
  const fake = await createFakeAgentWechat(fakeOptions);
  const tokenFile = join(dir, 'upstream-token'); writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  // Upstream already holds history the gateway never projected (e.g. from before a restart).
  fake.control.seed({ contacts: [{ id: fixturePeerId, nickname: 'Fixture Peer' }, { id: member, nickname: 'Member Nick' }], groups: [{ id: fixtureGroupId, displayName: 'Fixture Room' }],
    members: { [fixtureGroupId]: [{ id: member, nickname: 'Member Nick', roomDisplayName: 'Member Card' }] },
    messages: Array.from({ length: 7 }, (_, i) => ({ id: `fixture_old_${i}`, threadId: fixtureGroupId, senderId: member, serverId: String(18446744073709550000n + BigInt(i)), body: `Old ${i}`, createdAt: at(i) })) });
  const runtime = await startSolwind({ dataDir: dir, allowEphemeralPorts: true, bootstrapToken: 'fixture_bootstrap_token', log: () => {},
    initialOverrides: { 'upstream.mode': 'headless', 'upstream.url': fake.url, 'upstream.accountId': fake.accountId,
      'upstream.tokenFile': tokenFile, 'manager.host': '127.0.0.1', 'manager.port': 0,
      'messageLog.enabled': true, 'messageLog.includeBody': true, 'messageLog.persist': false,
      'reliability.initialCursor': 'zero', 'upstream.statusIntervalMs': 60000, 'upstream.consumerName': '', 'upstream.sse.reconnectBackoffMs': '10,20', ...extra } });
  let ws: WebSocket | undefined;
  t.after(async () => { ws?.terminate(); await runtime.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  await runtime.config.createEndpoint({ 'endpoints[].id': 'fixture_ws', 'endpoints[].name': 'Fixture Bot', 'endpoints[].type': 'wsServer',
    'endpoints[].enabled': true, 'endpoints[].host': '127.0.0.1', 'endpoints[].port': 0, 'endpoints[].heartbeatIntervalMs': 0 });
  const received: Record<string, unknown>[] = [];
  ws = new WebSocket(`ws://127.0.0.1:${(runtime.endpointAddress('fixture_ws') as { port: number }).port}/`);
  ws.on('message', data => received.push(JSON.parse(String(data))));
  await once(ws, 'open');
  const base = `http://127.0.0.1:${runtime.panel.port}`;
  const login = await fetch(base + '/api/session/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ bootstrapToken: 'fixture_bootstrap_token', password: 'fixture_password_12345' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const get = async <T>(path: string) => { const r = await fetch(base + path, { headers: { Cookie: cookie } }); assert.equal(r.status, 200, path); return await r.json() as T; };
  const history = (thread: string, query = '') => get<HistoryPage>(`/api/chats/${encodeURIComponent(thread)}/messages${query}`);
  const sendId = async (key: string) => (await (await fetch(`${fake.url}/v1/accounts/${fake.accountId}/sends/by-idempotency-key?key=${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${fake.token}` } })).json()).id as string;
  return { runtime, fake, ws: ws!, received, base, cookie, get, history, sendId };
}

test('conversation history pages upstream newest first, with live names, deliveries and source overlaid', async t => {
  const c = await composed(t);
  // Live traffic the gateway did see: one inbound (delivered to the WS endpoint), one endpoint send.
  c.fake.control.commitMessage({ id: 'fixture_live_in', threadId: fixtureGroupId, senderId: member, serverId: '18446744073709551100', body: 'Live in', createdAt: at(10) });
  await until(() => c.received.some(r => r.post_type === 'message'), 'inbound delivered to endpoint');
  const groupNum = c.runtime.store.peer('group', fixtureGroupId).num;
  c.ws.send(JSON.stringify({ action: 'send_group_msg', params: { group_id: groupNum, message: 'Bot reply', idempotency_key: 'c8-reply' }, echo: 'r' }));
  await until(() => c.fake.requests.some(r => r.path.endsWith('/sends') && r.method === 'POST'), 'upstream send');
  c.fake.control.driveSend(await c.sendId('fixture_ws:c8-reply#0'), 'accepted', { localMessageId: 'fixture_live_out' });
  await until(() => c.received.some(r => r.echo === 'r'), 'send result');
  c.fake.control.commitMessage({ id: 'fixture_live_out', threadId: fixtureGroupId, senderId: fixtureSelfId, direction: 'outgoing', serverId: '18446744073709551101', body: 'Bot reply', createdAt: at(11) }, 'local_send');
  await until(async () => (await c.history(fixtureGroupId, '?limit=2')).items.some(m => m.id === 'fixture_live_out' && m.source), 'outgoing row with source');

  const first = await c.history(fixtureGroupId, '?limit=4');
  assert.deepEqual(first.items.map(m => m.id), ['fixture_live_out', 'fixture_live_in', 'fixture_old_6', 'fixture_old_5']);
  assert.ok(first.nextCursor, 'older pages remain');
  const [out, liveIn, old] = first.items;
  assert.deepEqual(out.source, { kind: 'endpoint', endpoint: 'fixture_ws', name: 'Fixture Bot' });
  assert.equal(out.direction, 'outgoing');
  assert.deepEqual(liveIn.deliveries.map(d => [d.endpoint, d.state]), [['fixture_ws', 'delivered']]);
  // Rows the gateway never projected get the same names and numbers as live rows.
  assert.equal(old.sender!.name, 'Member Card');
  assert.equal(old.thread.name, 'Fixture Room');
  assert.equal(old.thread.num, groupNum);
  assert.equal(old.sender!.num, c.runtime.store.peer('user', member).num);
  assert.equal(old.body, 'Old 6');
  assert.equal(old.kind, 'M01');
  assert.deepEqual(old.deliveries, []);
  assert.equal(liveIn.sender!.name, old.sender!.name);

  const ids: string[] = first.items.map(m => m.id);
  for (let cursor = first.nextCursor; cursor;) {
    const page = await c.history(fixtureGroupId, `?limit=4&cursor=${encodeURIComponent(cursor)}`);
    ids.push(...page.items.map(m => m.id)); cursor = page.nextCursor;
  }
  assert.deepEqual(ids.slice(2), ['fixture_old_6', 'fixture_old_5', 'fixture_old_4', 'fixture_old_3', 'fixture_old_2', 'fixture_old_1', 'fixture_old_0']);

  // Filters apply to history rows too.
  assert.deepEqual((await c.history(fixtureGroupId, '?direction=outgoing')).items.map(m => m.id), ['fixture_live_out']);
  assert.deepEqual((await c.history(fixtureGroupId, '?endpoint=fixture_ws&delivery=delivered')).items.map(m => m.id), ['fixture_live_in']);

  // Detail of a row only upstream has.
  const detail = await c.get<{ message: Message }>('/api/messages/fixture_old_2');
  assert.equal(detail.message.sender!.name, 'Member Card');
  assert.equal(detail.message.body, 'Old 2');

  // "全部消息" also includes the upstream-only history, newest first.
  const all = await c.get<Page<Message>>('/api/messages?pageSize=100');
  assert.deepEqual(all.items.slice(0, 3).map(m => m.id), ['fixture_live_out', 'fixture_live_in', 'fixture_old_6']);
  assert.equal(all.total, 9);
  assert.ok(all.items.find(m => m.id === 'fixture_live_in')!.deliveries.length === 1);
});

test('history and 全部消息 survive a restart (projection in memory) and respect includeBody=false', async t => {
  const c = await composed(t, { 'messageLog.includeBody': false });
  // Nothing was projected in this process: everything comes from upstream history.
  const page = await c.history(fixtureGroupId);
  assert.equal(page.items.length, 7);
  assert.equal(page.nextCursor, null);
  assert.ok(page.items.every(m => m.body === '' && !m.quote && !m.link), 'no bodies');
  const all = await c.get<Page<Message>>('/api/messages?pageSize=100');
  assert.equal(all.total, 7);
  assert.ok(all.items.every(m => m.body === ''));
  const chats = await c.get<Page<{ id: string; lastMessage?: { text: string } }>>('/api/chats?pageSize=100');
  assert.ok(chats.items.every(chat => !chat.lastMessage?.text), 'no preview text without bodies');
  // A disabled message log serves nothing.
  await c.runtime.config.patchGlobal(c.runtime.config.revision, { 'messageLog.enabled': false });
  assert.deepEqual(await c.history(fixtureGroupId), { items: [], nextCursor: null });
});

test('member avatar: a miss starts one upstream refresh with room context and is served once it completes', async t => {
  const c = await composed(t, {}, { avatarRefreshMs: 30 });
  c.fake.control.seed({ avatars: { [member]: 'refreshable', [fixturePeerId]: 'cached' } });
  const avatar = (id: string, room?: string) => fetch(`${c.base}/api/avatars/${id}${room ? `?room=${encodeURIComponent(room)}` : ''}`, { headers: { Cookie: c.cookie } });
  assert.equal((await avatar(fixturePeerId)).status, 200);
  let first = await avatar(member, fixtureGroupId);
  if (first.status === 404) {
    assert.equal((await first.json()).error.code, 'avatar_refreshing');
    await until(async () => { first = await avatar(member, fixtureGroupId); return first.status === 200; }, 'member avatar refreshed');
  }
  assert.equal(first.status, 200, 'the refreshed avatar is served');
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), fixturePng);
  const refreshes = c.fake.requests.filter(r => r.path.endsWith(`/avatars/${member}/refresh`));
  assert.equal(refreshes.length, 1);
  assert.deepEqual(refreshes[0].body, { roomId: fixtureGroupId });
  assert.equal((await avatar(member, fixtureGroupId)).status, 200);
  assert.equal(c.fake.requests.filter(r => r.path.endsWith(`/avatars/${member}/refresh`)).length, 1, 'served from cache afterwards');
});

test('avatar cache: slow refresh answers refreshing (not cached), dedupes per id and rate-limits refreshes', async () => {
  const cached = new Set<string>(), started: [string, number][] = [];
  const t0 = Date.now();
  const release = Promise.withResolvers<void>();
  const cache = new AvatarCache({ refreshIntervalMs: 60, refreshWaitMs: 40,
    load: async id => { if (!cached.has(id)) throw Object.assign(new Error('not cached'), { status: 404 }); return { bytes: fixturePng, contentType: 'image/png' }; },
    refresh: async (id, room) => { started.push([`${id}@${room}`, Date.now() - t0]); await release.promise; if (id !== 'wxid_fixture_never') cached.add(id); } });
  const results = await Promise.all([cache.get('wxid_fixture_a', 'room'), cache.get('wxid_fixture_a', 'room'), cache.get('wxid_fixture_b', 'room'), cache.get('wxid_fixture_never', 'room')]);
  assert.deepEqual(results, ['refreshing', 'refreshing', 'refreshing', 'refreshing']);
  assert.equal((await cache.get('wxid_fixture_a', 'room')), 'refreshing', 'in-flight refresh: still refreshing, nothing cached');
  await until(() => started.length === 3, 'queued refreshes started');
  assert.deepEqual(started.map(s => s[0]), ['wxid_fixture_a@room', 'wxid_fixture_b@room', 'wxid_fixture_never@room'], 'one refresh per id');
  assert.ok(started[1][1] - started[0][1] >= 50 && started[2][1] - started[1][1] >= 50, `rate limited: ${started.map(s => s[1])}`);
  release.resolve();
  await until(async () => {
    const value = await cache.get('wxid_fixture_a', 'room');
    return value !== null && value !== 'refreshing';
  }, 'avatar cached after refresh');
  await until(async () => await cache.get('wxid_fixture_never', 'room') === null, 'completed refresh miss remembered');
  const a = await cache.get('wxid_fixture_a', 'room');
  assert.ok(a && a !== 'refreshing' && a.contentType === 'image/png');
  assert.equal(await cache.get('wxid_fixture_never', 'room'), null, 'a miss after the refresh is remembered');
  assert.equal(started.length, 3, 'no second refresh');
});
