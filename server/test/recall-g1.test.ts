import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startSolwind } from '../src/runtime/solwind.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { fixturePeerId } from './support/fake-agent-wechat/fixtures.ts';
import type { Message } from '../src/contract/panel-api.ts';
import type { MessageInfo } from '../src/contract/onebot.ts';

// G1: a message recalled in WeChat stays visible with its original content, only marked recalled.

type Fake = Awaited<ReturnType<typeof createFakeAgentWechat>>;
async function start(dir: string, fake: Fake, overrides: Record<string, unknown> = {}) {
  const tokenFile = join(dir, 'token'); writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  const runtime = await startSolwind({ dataDir: dir, allowEphemeralPorts: true, bootstrapToken: 'fixture_bootstrap', initialOverrides: {
    'upstream.mode': 'headless', 'upstream.url': fake.url, 'upstream.accountId': fake.accountId, 'upstream.tokenFile': tokenFile,
    'manager.host': '127.0.0.1', 'manager.port': 0, 'upstream.sendTimeoutMs': 1000, 'upstream.statusIntervalMs': 1000,
    'reliability.initialCursor': 'zero', ...overrides } });
  // Events are fed by hand so every step is deterministic.
  await runtime.intake.stop();
  const base = `http://127.0.0.1:${runtime.panel.port}`;
  const login = await fetch(base + '/api/session/bootstrap', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bootstrapToken: 'fixture_bootstrap', password: 'fixture_password_123' }) }).then(async r => r.ok ? r : fetch(base + '/api/session/login',
    { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'fixture_password_123' }) }));
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const get = async (path: string) => (await fetch(base + path, { headers: { Cookie: cookie, Origin: base } })).json();
  const getMsg = (id: string) => runtime.dispatcher.invoke({ action: 'get_msg', params: { message_id: runtime.store.findMessage(fake.accountId, { native: id })!.num } }, { kind: 'panel' });
  return { runtime, get, getMsg };
}
const committed = (cursor: string, messageId: string) => ({ cursor, kind: 'message.committed' as const, createdAt: new Date().toISOString(), data: { messageId, threadId: fixturePeerId, origin: 'live', direction: 'incoming' } });
const recalledEvent = (cursor: string, messageId: string, recalledAt: string) => ({ cursor, kind: 'message.recalled' as const, createdAt: new Date().toISOString(),
  data: { messageId, threadId: fixturePeerId, serverId: '18446744073709551001', observedAt: recalledAt, recalledAt, origin: 'live', operatorId: fixturePeerId } });
const recallStub = (fake: Fake, id: string, at: string) => fake.control.updateMessage(id, { recall: { observedAt: at, recalledAt: at }, body: '[Message recalled]' });

test('receive → restart → recall: panel, history and get_msg keep the stored content, marked recalled', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-g1-'));
  const fake = await createFakeAgentWechat();
  let current: Awaited<ReturnType<typeof start>> | undefined;
  t.after(async () => { await current?.runtime.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  fake.control.seed({ contacts: [{ id: fixturePeerId, nickname: 'Fixture peer' }] });

  // messageLog.persist defaults on: the content received before a restart survives it.
  current = await start(dir, fake);
  assert.equal(current.runtime.config.getGlobal('messageLog.persist'), true);
  fake.control.commitMessage({ id: 'fixture_g1_text', threadId: fixturePeerId, senderId: fixturePeerId, body: 'Fixture original body' });
  await current.runtime.intake.accept(committed('100', 'fixture_g1_text'));
  await current.runtime.close();
  current = await start(dir, fake);
  const { runtime, get, getMsg } = current;

  const at = '2026-11-30T08:00:00.000Z';
  recallStub(fake, 'fixture_g1_text', at);
  await runtime.intake.accept(recalledEvent('101', 'fixture_g1_text', at));

  // Detail: same kind, original body, recall marks (who, when). The upstream read now returns a stub.
  const detail: Message = (await get('/api/messages/fixture_g1_text')).message;
  assert.equal(detail.kind, 'M01'); assert.equal(detail.body, 'Fixture original body');
  assert.equal(detail.recalled, true); assert.equal(detail.recalledAt, at); assert.equal(detail.recalledBy, fixturePeerId);
  // List ("全部消息") and conversation history (upstream recall stub overlaid with the stored row).
  const listed = (await get('/api/messages')).items.find((m: Message) => m.id === 'fixture_g1_text');
  assert.equal(listed.body, 'Fixture original body'); assert.equal(listed.recalled, true);
  const history = (await get(`/api/chats/${encodeURIComponent(fixturePeerId)}/messages`)).items.find((m: Message) => m.id === 'fixture_g1_text');
  assert.equal(history.body, 'Fixture original body'); assert.equal(history.recalled, true); assert.equal(history.kind, 'M01');
  // A later upstream update of the stub does not wipe the stored content.
  recallStub(fake, 'fixture_g1_text', at);
  await runtime.intake.accept({ cursor: '102', kind: 'message.updated', createdAt: new Date().toISOString(), data: { messageId: 'fixture_g1_text', threadId: fixturePeerId } });
  assert.equal((await get('/api/messages/fixture_g1_text')).message.body, 'Fixture original body');

  // OneBot get_msg: upstream answers with a stub → the stored content, flagged recalled.
  const viaStub = await getMsg('fixture_g1_text');
  assert.equal(viaStub.status, 'ok');
  const info = viaStub.data as MessageInfo;
  assert.equal(info.raw_message, 'Fixture original body');
  assert.equal(info.wechat.recalled, true); assert.equal(info.wechat.recalled_at, Date.parse(at) / 1000); assert.equal(info.wechat.recalled_by, fixturePeerId);
  // Upstream refuses the recalled message outright (410 message_recalled) → still the stored copy.
  fake.control.fault({ method: 'GET', path: '/messages/fixture_g1_text', status: 410, body: { error: { code: 'message_recalled', message: 'Fixture recalled.' } }, times: 1 });
  const viaGone = await getMsg('fixture_g1_text');
  assert.equal(viaGone.status, 'ok'); assert.equal((viaGone.data as MessageInfo).raw_message, 'Fixture original body');
  assert.equal((viaGone.data as MessageInfo).wechat.recalled, true);
  // History action: the recall stub in upstream history is replaced by the stored copy.
  const friend = runtime.store.peer('user', fixturePeerId).num;
  const actionHistory = await runtime.dispatcher.invoke({ action: 'get_friend_msg_history', params: { user_id: friend } }, { kind: 'panel' });
  const row = (actionHistory.data as { messages: MessageInfo[] }).messages.find(m => m.real_id === 'fixture_g1_text')!;
  assert.equal(row.raw_message, 'Fixture original body'); assert.equal(row.wechat.recalled, true);
});

test('messageLog.includeBody off: no body stored, a recall shows the mark only and get_msg keeps the upstream error', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-g1-'));
  const fake = await createFakeAgentWechat();
  const { runtime, get, getMsg } = await start(dir, fake, { 'messageLog.includeBody': false });
  t.after(async () => { await runtime.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  fake.control.commitMessage({ id: 'fixture_g1_private', threadId: fixturePeerId, senderId: fixturePeerId, body: 'Fixture hidden body' });
  await runtime.intake.accept(committed('100', 'fixture_g1_private'));
  assert.equal(runtime.store.panelStoredMessage(fake.accountId, 'fixture_g1_private'), undefined);
  const at = '2026-11-30T09:00:00.000Z';
  recallStub(fake, 'fixture_g1_private', at);
  await runtime.intake.accept(recalledEvent('101', 'fixture_g1_private', at));
  const detail: Message = (await get('/api/messages/fixture_g1_private')).message;
  assert.equal(detail.kind, 'M01'); assert.equal(detail.body, ''); assert.equal(detail.recalled, true); assert.equal(detail.recalledAt, at);
  assert.ok(!JSON.stringify(runtime.store.panelMessages(fake.accountId)).includes('Fixture hidden body'));
  fake.control.fault({ method: 'GET', path: '/messages/fixture_g1_private', status: 410, body: { error: { code: 'message_recalled', message: 'Fixture recalled.' } }, times: 1 });
  const response = await getMsg('fixture_g1_private');
  assert.equal(response.status, 'failed'); assert.equal(response.retcode, 1500);
});

test('turning includeBody off drops the stored copies and bodies', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-g1-'));
  const fake = await createFakeAgentWechat();
  const { runtime } = await start(dir, fake, { 'messageLog.maxEntries': 50 });
  t.after(async () => { await runtime.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  fake.control.commitMessage({ id: 'fixture_g1_stored', threadId: fixturePeerId, senderId: fixturePeerId, body: 'Fixture stored body' });
  await runtime.intake.accept(committed('100', 'fixture_g1_stored'));
  assert.equal(runtime.store.panelStoredMessage(fake.accountId, 'fixture_g1_stored')?.body, 'Fixture stored body');
  // The stored copy is internal: panel rows never carry it.
  assert.ok(!('$stored' in runtime.store.panelMessages(fake.accountId)[0]));
  await runtime.config.patchGlobal(runtime.config.revision, { 'messageLog.includeBody': false }); await runtime.config.apply();
  assert.equal(runtime.store.panelStoredMessage(fake.accountId, 'fixture_g1_stored'), undefined);
  assert.equal(runtime.store.panelMessage(fake.accountId, 'fixture_g1_stored')?.body, '');
});
