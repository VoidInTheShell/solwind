import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startManager } from '../src/panel/legacy-server.ts';
import { safeAvatar } from '../src/panel/avatar.ts';
import { startManagerFakeNative, FIXTURE_BOOTSTRAP, FIXTURE_PASSWORD, FIXTURE_NATIVE_TOKEN, FIXTURE_PNG } from './manager-fake-native.ts';

const SELF = 'wxid_fixture_manager';
const contact = (id, nickname, alias = null) => ({ id, username: id, nickname, displayName: 'Local remark, not nickname', alias });
const message = (patch = {}) => ({ id: 'opaque-18446744073709551615', accountId: 'fixture-account', threadId: 'wxid_friend', senderId: 'wxid_friend', direction: 'incoming', type: 1, body: 'synthetic message', createdAt: '2026-11-03T00:00:00Z', ...patch });
async function harness(t, nativeOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'manager-inbox-test-'));
  const fake = await startManagerFakeNative({ online: true, contacts: { [SELF]: contact(SELF, 'Synthetic actual name', 'synthetic_handle'), wxid_friend: contact('wxid_friend', 'Synthetic friend') }, groups: { 'group@chatroom': { id: 'group@chatroom', displayName: 'Synthetic group' } }, ...nativeOptions });
  const tokenFile = join(root, 'token'); writeFileSync(tokenFile, FIXTURE_NATIVE_TOKEN, { mode: 0o600 });
  let time = Date.now();
  const manager = await startManager({ dataRoot: root, host: '127.0.0.1', port: 0, allowEphemeralPorts: true, bootstrapToken: FIXTURE_BOOTSTRAP,
    env: { WECHAT_URL: fake.url, WECHAT_TOKEN_FILE: tokenFile, WECHAT_ACCOUNT_ID: 'fixture-account' }, now: () => time,
    monitorIntervalMs: 60000, startGateway: async () => ({ close: async () => {}, inspect: () => ({}) }) });
  t.after(async () => { await manager.close(); await fake.close(); rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${manager.address().port}`;
  const auth = await fetch(base + '/api/session/bootstrap', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ bootstrapToken: FIXTURE_BOOTSTRAP, password: FIXTURE_PASSWORD }) });
  assert.equal(auth.status, 200); const cookie = auth.headers.get('set-cookie').split(';')[0]; await auth.arrayBuffer();
  async function get(path, { anonymous = false, origin = base, headers = {} } = {}) {
    const response = await fetch(base + path, { headers: { Origin: origin, ...(anonymous ? {} : { Cookie: cookie }), ...headers }, signal: AbortSignal.timeout(10000) });
    const bytes = Buffer.from(await response.arrayBuffer()); let value; try { value = JSON.parse(bytes); } catch { value = null; }
    return { status: response.status, response, bytes, value };
  }
  async function rejectedHost(path) {
    return new Promise((resolve, reject) => {
      const req = http.get(base + path, { headers: { Host: 'evil.invalid' } }, res => { res.resume(); res.once('end', () => resolve(res.statusCode)); });
      req.once('error', reject);
    });
  }
  return { fake, get, rejectedHost, advance: ms => { time += ms; } };
}

test('profile/avatar/inbox require admin session and exact same-origin bounds', async t => {
  const h = await harness(t);
  for (const path of ['/api/client/profile', '/api/client/avatar', '/api/client/messages']) {
    assert.equal((await h.get(path, { anonymous: true })).status, 401);
    assert.equal((await h.get(path, { origin: 'http://evil.invalid' })).status, 403);
    assert.equal(await h.rejectedHost(path), 403);
  }
  assert.equal(h.fake.calls.filter(x => x.method !== 'GET').length, 0);
});

test('profile uses actual nickname/custom handle, caches bounded self lookups and invalidates own identity', async t => {
  const h = await harness(t);
  const p = await h.get('/api/client/profile'); assert.equal(p.status, 200);
  assert.equal(p.value.displayName, 'Synthetic actual name'); assert.equal(p.value.wechatId, 'synthetic_handle');
  assert.equal(p.value.nativeId, SELF); assert.equal(p.value.profileAvailable, true);
  assert.equal(p.value.avatarUrl, '/api/client/avatar'); assert.equal(p.response.headers.get('cache-control'), 'no-store');
  assert.ok(!p.bytes.includes(Buffer.from(FIXTURE_NATIVE_TOKEN))); assert.ok(!p.bytes.includes(Buffer.from(FIXTURE_PASSWORD)));
  await h.get('/api/client/profile');
  const ownCalls = () => h.fake.calls.filter(x => x.path.endsWith('/contacts/' + SELF)).length;
  assert.equal(ownCalls(), 1);
  h.advance(30001); await h.get('/api/client/profile'); assert.equal(ownCalls(), 2);
  h.fake.accounts.get('fixture-account').ownUsername = 'wxid_new_self';
  h.fake.state.contacts.wxid_new_self = contact('wxid_new_self', 'Other actual name', 'other_handle');
  const next = await h.get('/api/client/profile'); assert.equal(next.value.displayName, 'Other actual name'); assert.equal(next.value.nativeId, 'wxid_new_self');
});

test('missing profile/handle and cached avatar remain honestly unavailable without refresh or login effects', async t => {
  const h = await harness(t, { contacts: { [SELF]: contact(SELF, null) } });
  let p = await h.get('/api/client/profile'); assert.equal(p.value.displayName, 'Local remark, not nickname'); assert.equal(p.value.wechatId, null);
  delete h.fake.state.contacts[SELF]; h.advance(30001);
  p = await h.get('/api/client/profile'); assert.equal(p.status, 200); assert.equal(p.value.profileAvailable, false); assert.equal(p.value.displayName, null); assert.equal(p.value.wechatId, null);
  assert.equal((await h.get('/api/client/avatar')).status, 404);
  h.fake.accounts.get('fixture-account').ownUsername = null;
  assert.equal((await h.get('/api/client/profile')).status, 409);
  assert.equal(h.fake.calls.filter(x => x.method !== 'GET').length, 0);
});

test('message snapshots preserve opaque private/group IDs and actual display names, never manufacture live origin', async t => {
  const h = await harness(t, { messages: [message({ body: '<img src=x onerror=alert(1)> & literal' }), message({ id: 'group-message', threadId: 'group@chatroom' })], messageCursor: '999999999999999999' });
  const r = await h.get('/api/client/messages?limit=50'); assert.equal(r.status, 200); assert.equal(r.value.items.length, 2);
  const [p, g] = r.value.items;
  assert.equal(p.id, 'opaque-18446744073709551615'); assert.equal(p.chatType, 'private'); assert.equal(p.groupId, null);
  assert.equal(p.senderName, 'Synthetic friend'); assert.equal(p.text, '<img src=x onerror=alert(1)> & literal'); assert.equal(p.origin, 'unknown');
  assert.equal(g.groupId, 'group@chatroom'); assert.equal(g.threadName, 'Synthetic group'); assert.equal(g.senderId, 'wxid_friend'); assert.equal(g.senderName, 'Synthetic friend');
  assert.equal(r.value.asOfEventCursor, '999999999999999999'); assert.equal(r.value.truncated, false);
  assert.equal(r.response.headers.get('cache-control'), 'no-store'); assert.equal(h.fake.calls.filter(x => x.method !== 'GET').length, 0);
  const contactCount = h.fake.calls.filter(x => x.path.endsWith('/contacts/wxid_friend')).length;
  assert.equal(contactCount, 1); await h.get('/api/client/messages'); assert.equal(h.fake.calls.filter(x => x.path.endsWith('/contacts/wxid_friend')).length, 1);
});

test('unsupported and recalled messages use placeholders; long text is bounded and new snapshots update', async t => {
  const h = await harness(t, { messages: [message({ id: 'card', type: 49, body: '<xml>untrusted</xml>' }), message({ id: 'recall', recall: { observedAt: '2026-11-03' } }), message({ id: 'long', body: 'a'.repeat(16383) + '🎵x' })] });
  let r = await h.get('/api/client/messages?limit=2'); assert.equal(r.status, 200); assert.equal(r.value.truncated, true); assert.equal(r.value.nextCursor, 'synthetic-next');
  assert.equal(r.value.items[0].text, null); assert.equal(r.value.items[1].text, null); assert.equal(r.value.items[1].recalled, true);
  r = await h.get('/api/client/messages'); assert.equal(r.value.items[2].textTruncated, true); assert.ok(r.value.items[2].text.length <= 16384); assert.equal(r.value.items[2].text.isWellFormed(), true);
  h.fake.state.messages.unshift(message({ id: 'new-message' })); h.fake.state.messageCursor = '2';
  r = await h.get('/api/client/messages'); assert.equal(r.value.items[0].id, 'new-message'); assert.equal(r.value.asOfEventCursor, '2');
});

test('strict limits/query names and arbitrary avatar targets are rejected before reading native', async t => {
  const h = await harness(t); const before = h.fake.calls.length;
  for (const path of ['/api/client/messages?limit=0', '/api/client/messages?limit=101', '/api/client/messages?limit=1.5', '/api/client/messages?limit=01', '/api/client/messages?limit=', '/api/client/messages?limit=2&limit=3', '/api/client/messages?url=http://evil.invalid', '/api/client/avatar?id=someone', '/api/client/profile?accountId=other']) assert.equal((await h.get(path)).status, 400, path);
  assert.equal(h.fake.calls.length, before);
});

test('cross-account malformed/duplicate message identity and secret-bearing JSON fail closed', async t => {
  const h = await harness(t);
  for (const patch of [{ accountId: 'other' }, { senderId: '../evil' }, { id: '' }, { threadId: 'http://evil.invalid' }, { type: -1 }, { direction: 'invented' }, { createdAt: 'bad' }, { body: { html: 'bad' } }, { body: FIXTURE_NATIVE_TOKEN }]) {
    h.fake.state.messages = [message(patch)]; const r = await h.get('/api/client/messages'); assert.equal(r.status, 502, JSON.stringify(patch)); assert.ok(!r.bytes.includes(Buffer.from(FIXTURE_NATIVE_TOKEN)));
  }
  h.fake.state.messages = [message(), message()]; assert.equal((await h.get('/api/client/messages')).status, 502);
  h.fake.state.messagePage = { items: [], nextCursor: null, asOfEventCursor: 'not-decimal' }; assert.equal((await h.get('/api/client/messages')).status, 502);
});

test('malformed catalog identities cannot supply cross-peer display names', async t => {
  const h = await harness(t); h.fake.state.contacts[SELF].id = 'other';
  assert.equal((await h.get('/api/client/profile')).status, 502);
  h.fake.state.messages = [message()]; h.fake.state.contacts.wxid_friend.id = 'other';
  assert.equal((await h.get('/api/client/messages')).status, 502);
});

test('avatar proxy accepts bounded raster and rejects SVG/HTML MIME mismatch redirects and huge dimensions', async t => {
  const h = await harness(t, { avatar: FIXTURE_PNG });
  const good = await h.get('/api/client/avatar'); assert.equal(good.status, 200); assert.deepEqual(good.bytes, FIXTURE_PNG); assert.equal(good.response.headers.get('content-type'), 'image/png');
  for (const type of ['image/svg+xml', 'text/html', 'image/jpeg']) { h.fake.state.avatarType = type; assert.equal((await h.get('/api/client/avatar')).status, 502); }
  h.fake.state.avatarType = 'image/png'; h.fake.state.avatar = Buffer.from('<svg onload="alert(1)"></svg>'); assert.equal((await h.get('/api/client/avatar')).status, 502);
  h.fake.state.avatar = Buffer.from(FIXTURE_PNG); h.fake.state.avatar.writeUInt32BE(50000, 16); assert.equal((await h.get('/api/client/avatar')).status, 502);
  h.fake.state.avatar = FIXTURE_PNG; h.fake.state.avatarRedirect = true; assert.equal((await h.get('/api/client/avatar')).status, 502);
  assert.equal(h.fake.calls.filter(x => x.method !== 'GET').length, 0);
});

test('raster signature parsing is bounded for GIF/WebP/JPEG and rejects malformed sizes', () => {
  const gif = Buffer.alloc(14); gif.write('GIF89a'); gif.writeUInt16LE(1, 6); gif.writeUInt16LE(1, 8); assert.equal(safeAvatar(gif, 'image/gif').contentType, 'image/gif');
  const webp = Buffer.alloc(30); webp.write('RIFF'); webp.write('WEBP', 8); webp.write('VP8X', 12); assert.equal(safeAvatar(webp, 'image/webp').contentType, 'image/webp');
  const jpeg = Buffer.from([255,216,255,192,0,8,8,0,1,0,1,1,255,217]); assert.equal(safeAvatar(jpeg, 'image/jpeg').contentType, 'image/jpeg');
  for (const b of [Buffer.alloc(0), Buffer.from([255,216,255,192,255,255,0,0,0,0,0,0]), Buffer.alloc(4 * 1024 * 1024 + 1)]) assert.throws(() => safeAvatar(b, 'image/jpeg'), { code: 'native_invalid_response' });
});

test('management messages classify public/system vs private/group without changing IDs or hiding native types', async t => {
  const h = await harness(t, { messages: [message({ id: 'official', threadId: 'gh_fixture', senderId: 'gh_fixture' }),
    message({ id: 'system', threadId: 'newsapp', senderId: 'newsapp' }), message({ id: 'card-chat', type: 49 }),
    message({ id: 'group', threadId: 'group@chatroom' }), message({ id: 'business', threadId: 'legacy-business', senderId: 'legacy-business' })] });
  h.fake.state.contacts['legacy-business'] = { ...contact('legacy-business', 'Synthetic business'), classification: { category: 'business' } };
  const r = await h.get('/api/client/messages'); assert.equal(r.status, 200);
  assert.deepEqual(r.value.items.map(m => [m.id, m.category]), [['official', 'other'], ['system', 'other'], ['card-chat', 'chat'], ['group', 'chat'], ['business', 'other']]);
  assert.equal(r.value.items[0].threadId, 'gh_fixture');
  assert.equal(r.value.items[2].type, 49); assert.equal(r.value.items[2].text, null);
  assert.equal(r.value.items[4].categorySource, 'native');
  assert.equal(h.fake.calls.filter(x => x.method !== 'GET').length, 0);
});
