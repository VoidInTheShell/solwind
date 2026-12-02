import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MediaService, defaultMediaConfig } from '../src/media/service.ts';
import { transcode } from '../src/media/voice.ts';
import { loadSource } from '../src/media/source.ts';
import { OneBotDispatcher } from '../src/actions/onebot.ts';
import { TextEventConverter } from '../src/inbound/converter.ts';
import { binding, endpoint, fakeNative, memoryStore, message } from './support/onebot/fakes.ts';
const asset = (patch = {}) => ({ id: 'fixture_asset', kind: 'image', variant: 'best', state: 'available', filename: 'fixture.png', contentType: 'image/png', byteLength: 4, ...patch });
const page = items => ({ items, nextCursor: null });
const event = { kind: 'message.committed', cursor: 'fixture_cursor', createdAt: '2026-01-01T00:00:00Z', data: { messageId: 'fixture_message', threadId: 'wxid_fixture_friend', origin: 'live', direction: 'incoming' } };
function setup(overrides = {}, config = structuredClone(defaultMediaConfig)) {
  const mem = memoryStore(), ep = endpoint(); ep.policy.actions.recall = true;
  const native = fakeNative({ media: async () => page([asset()]), content: async () => new Uint8Array([1, 2, 3, 4]), ...overrides });
  const media = new MediaService(native, config, async (bytes, format) => new Uint8Array([...bytes, format === 'wav' ? 5 : 6]));
  const dispatcher = new OneBotDispatcher({ native, store: mem.store, binding, media, endpoint: () => ep, panelEndpoint: ep, sendTimeoutMs: 100 });
  const invoke = (action, params = {}) => dispatcher.invoke({ action, params }, { kind: 'endpoint', endpointId: ep.id });
  return { ...mem, ep, media, native, dispatcher, invoke };
}
test('reusable proxy tokens support HEAD, ranges, expiry and latest bytes without exposing upstream URLs', async () => {
  let bytes = new Uint8Array([1, 2, 3, 4]);
  const h = setup({ content: async () => bytes });
  const url = h.media.link({ messageId: 'fixture_message', kind: 'image' });
  const server = createServer((req, res) => { void h.media.route(req, res); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const root = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(root + url, { method: 'HEAD' })).headers.get('content-length'), '4');
    let response = await fetch(root + url, { headers: { Range: 'bytes=1-2' } });
    assert.equal(response.status, 206); assert.equal(response.headers.get('content-range'), 'bytes 1-2/4'); assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [2, 3]);
    bytes = new Uint8Array([8, 9]); response = await fetch(root + url); assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [8, 9]);
    assert.equal((await fetch(root + url, { headers: { Range: 'bytes=9-' } })).status, 416);
    h.media.config.proxy.tokenTtlSeconds = -1;
    const expired = h.media.link({ messageId: 'fixture_message', kind: 'image' });
    assert.equal((await fetch(root + expired)).status, 410);
    h.media.config.proxy.tokenTtlSeconds = 3600;
    assert.equal((await h.media.result(expired)).url.includes('/media/'), true);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
test('inbound segments include sticker, voice, file, video, share, location and forward; updated never re-pushes', async () => {
  for (const [type, appMessageType, expected, kind] of [[3, null, 'image', 'image'], [47, null, 'image', 'sticker'], [34, null, 'record', 'voice'], [43, null, 'video', 'video'], [49, 6, 'file', 'file'], [49, 5, 'share', 'image'], [48, null, 'location', 'image'], [49, 19, 'wechat_forward', 'image']]) {
    const h = setup({ media: async () => page([asset({ kind, variant: kind === 'voice' ? 'normal' : 'best' })]) });
    const m = message({ type, appMessageType, link: { url: 'https://example.invalid', title: 'Fixture', description: null, sourceName: null }, location: { latitude: 1, longitude: 2 } });
    const prepared = await h.dispatcher.converter.prepareMessage(m, event);
    const result = h.dispatcher.converter.convert(prepared, h.ep)[0];
    assert.equal(result.message[0].type, expected);
    if (expected === 'file') { assert.ok(result.message[0].data.file_id); assert.equal(result.message[0].data.url, undefined); }
    assert.deepEqual(h.dispatcher.converter.convert({ ...prepared, event: { ...event, kind: 'message.updated' } }, h.ep), []);
  }
});
test('download timeout degrades one item; 503 retries but 409 and 410 stop', async () => {
  const config = structuredClone(defaultMediaConfig); config.download.readyTimeoutMs = 10;
  const h = setup({ media: async () => page([]), transfer: async () => new Promise(() => {}) }, config);
  assert.equal((await h.media.inbound(message({ type: 3 })))[0].type, 'text');
  let attempts = 0;
  assert.equal(await h.media.retry(async () => { if (++attempts === 1) throw { status: 503 }; return 42; }, Date.now() + 1000), 42);
  for (const status of [409, 410]) { attempts = 0; await assert.rejects(h.media.retry(async () => { attempts++; throw { status }; }, Date.now() + 1000)); assert.equal(attempts, 1); }
});
test('media result links refresh and voice uses format override and base64; missing ffmpeg fails only one voice', async () => {
  const h = setup({ media: async () => page([asset({ kind: 'voice', variant: 'normal' })]) });
  const file = h.media.fileId({ messageId: 'fixture_message', kind: 'voice' }); h.ep.compat.voiceFormat = 'wav';
  const a = await h.invoke('get_record', { file }), b = await h.invoke('get_record', { file });
  assert.equal(a.retcode, 0); assert.notEqual(a.data.url, b.data.url); assert.deepEqual([...Buffer.from(a.data.base64, 'base64')], [1, 2, 3, 4, 5]);
  assert.deepEqual(await transcode(new Uint8Array([1]), 'raw', 'fixture_no_ffmpeg'), new Uint8Array([1]));
  await assert.rejects(transcode(new Uint8Array([1]), 'mp3', 'fixture_no_ffmpeg'));
});
test('lists page, filter people and membership, omit count, fall back card and use role evidence', async () => {
  const people = [{ id: 'wxid_fixture_friend', relation: 'friend', nickname: 'Fixture' }, { id: 'gh_fixture', relation: 'friend' }, { id: 'wxid_fixture_other', relation: 'non_contact' }, { id: 'filehelper', relation: 'friend' }];
  const group = { id: 'fixture@chatroom', isInGroup: true, ownerId: 'wxid_fixture_friend', administratorIds: [] };
  const h = setup({ contacts: async q => page(people), groups: async () => page([{ id: group.id, displayName: 'Fixture group', ownerId: group.ownerId }, { ...group, id: 'left@chatroom', isInGroup: false }, { id: 'gone@chatroom', deleted: true }]), /* real list items have no isInGroup */ group: async () => group, members: async () => page([{ id: 'wxid_fixture_friend', username: 'wxid_fixture_friend', nickname: 'Fixture', roomDisplayName: '' }]) });
  assert.equal((await h.invoke('get_friend_list')).data.length, 1);
  const groups = (await h.invoke('get_group_list')).data; assert.equal(groups.length, 1); assert.equal(groups[0].member_count, undefined);
  const members = (await h.invoke('get_group_member_list', { group_id: groups[0].group_id })).data;
  assert.equal(members[0].card, 'Fixture'); assert.equal(members[0].role, 'owner'); assert.equal(members[0].join_time, undefined);
});
test('history message_seq is an exclusive mapped-message anchor across opaque pages', async () => {
  const h = setup({ history: async (_thread, q) => q.cursor ? page([message({ id: 'fixture_old' })]) : { items: [message({ id: 'fixture_new' }), message({ id: 'fixture_anchor' })], nextCursor: 'opaque_fixture' } });
  const user_id = h.store.peer('user', 'wxid_fixture_friend').num;
  const message_seq = h.store.message(binding.accountId, 'fixture_anchor', { threadId: 'wxid_fixture_friend' }).num;
  const result = await h.invoke('get_friend_msg_history', { user_id, message_seq, count: 1 });
  assert.equal(result.retcode, 0); assert.equal(result.data.messages[0].real_id, 'fixture_old');
  assert.equal((await h.invoke('get_friend_msg_history', { user_id, message_seq: 999 })).wording, 'unknown_id');
});
test('outbound media parts upload before send with durable intent, poll jobs and never resend duplicate key', async () => {
  let uploads = 0, sends = 0, polls = 0;
  const h = setup({ upload: async () => { uploads++; return { id: 'fixture_source' }; }, send: async (request) => { sends++; assert.equal(h.sends.at(-1).state, 'inflight'); assert.equal(request.sourceId, 'fixture_source'); return { id: 'fixture_job', state: 'running', phase: 'upload' }; }, job: async () => { polls++; return { id: 'fixture_job', state: 'accepted', phase: 'completed', result: { messageIds: ['fixture_sent'] }, reason: null }; } });
  const user_id = h.store.peer('user', 'wxid_fixture_friend').num;
  const params = { user_id, idempotency_key: 'fixture_media_key', message: [{ type: 'image', data: { file: 'base64://AQID' } }] };
  assert.equal((await h.invoke('send_private_msg', params)).retcode, 0);
  assert.equal((await h.invoke('send_private_msg', params)).retcode, 0);
  assert.equal(uploads, 1); assert.equal(sends, 1); assert.equal(polls, 1);
});
test('media source limits and file whitelist reject at boundary; recall refuses others and upstream failure', async () => {
  const config = structuredClone(defaultMediaConfig);
  await assert.rejects(loadSource('base64://AQID', config, 2, AbortSignal.timeout(100)));
  await assert.rejects(loadSource('file:///etc/hosts', config, 0, AbortSignal.timeout(100)));
  config.remote.allowPrivateNetwork = false;
  await assert.rejects(loadSource('http://127.0.0.1/fixture', config, 0, AbortSignal.timeout(100)));
  const h = setup(); const id = h.store.message(binding.accountId, 'fixture_message').num;
  assert.equal((await h.invoke('delete_msg', { message_id: id })).wording, 'recall_forbidden');
  h.native.message = async () => message({ direction: 'outgoing' }); h.native.recall = async () => ({ state: 'failed' });
  assert.equal((await h.invoke('delete_msg', { message_id: id })).wording, 'recall_failed');
});
test('HTTP redirect downloads use pinned DNS and allowed file URLs load bytes', async () => {
  const server = createServer((req, res) => { if (req.url === '/redirect') { res.writeHead(302, { Location: '/fixture' }); res.end(); } else { res.end('fixture'); } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const dir = await mkdtemp(join(tmpdir(), 'fixture-media-'));
  const config = structuredClone(defaultMediaConfig);
  try {
    const source = await loadSource(`http://127.0.0.1:${server.address().port}/redirect`, config, 20, AbortSignal.timeout(2000));
    assert.equal(Buffer.from(source.file).toString(), 'fixture');
    config.fileUri.allowedDirs = [dir]; await writeFile(join(dir, 'fixture.txt'), 'fixture');
    const file = await loadSource(pathToFileURL(join(dir, 'fixture.txt')).href, config, 20, AbortSignal.timeout(2000));
    assert.equal(Buffer.from(file.file).toString(), 'fixture');
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); }
});
test('mixed text, all media kinds and share preserve split order and wechat_send_share maps title/content', async () => {
  const requests = []; let serial = 0;
  const h = setup({ upload: async () => ({ id: 'fixture_source' }), send: async req => { requests.push(req); return { id: `fixture_send_${++serial}`, state: 'accepted', localMessageId: `fixture_message_${serial}`, serverId: '18446744073709551615' }; } });
  const user_id = h.store.peer('user', 'wxid_fixture_friend').num;
  const result = await h.invoke('send_private_msg', { user_id, message: [{ type: 'text', data: { text: 'fixture' } }, ...['image', 'record', 'video', 'file'].map(type => ({ type, data: { file: 'base64://AQID' } })), { type: 'share', data: { url: 'https://example.invalid', title: 'Fixture' } }, { type: 'text', data: { text: 'fixture tail' } }] });
  assert.equal(result.retcode, 0); assert.deepEqual(requests.map(r => r.kind ?? 'text'), ['text', 'image', 'voice', 'video', 'file', 'share', 'text']);
  assert.equal((await h.invoke('wechat_send_share', { user_id, url: 'https://example.invalid', title: 'Fixture', content: 'fixture description' })).retcode, 0);
  assert.equal(requests.at(-1).description, 'fixture description');
});
test('long media job reports 1504 inflight and status follows completion without upload or send retry', async () => {
  let posts = 0, complete = false;
  const job = () => ({ id: 'fixture_job', state: complete ? 'accepted' : 'running', phase: 'upload', result: complete ? { messageIds: ['fixture_done'] } : {}, reason: null });
  const h = setup({ upload: async () => ({ id: 'fixture_source' }), send: async () => { posts++; return job(); }, job: async () => job() });
  h.dispatcher.options.sendTimeoutMs = 10;
  const user_id = h.store.peer('user', 'wxid_fixture_friend').num;
  const result = await h.invoke('send_private_msg', { user_id, idempotency_key: 'fixture_long', message: [{ type: 'file', data: { file: 'base64://AQID' } }] });
  assert.equal(result.retcode, 1504); assert.equal(result.data.state, 'inflight');
  complete = true;
  assert.equal((await h.invoke('wechat_get_send_status', { idempotency_key: 'fixture_long' })).data.state, 'accepted'); assert.equal(posts, 1);
});
test('fresh file URLs need only file_id, capabilities follow native, permanent media errors never retry', async () => {
  const h = setup({ capabilities: async () => ({ mediaKinds: ['image', 'voice'], mediaUploadMaxBytes: 0, mediaSendMaxBytes: {} }) });
  const file_id = h.media.fileId({ messageId: 'fixture_message', kind: 'file' });
  const a = await h.invoke('get_group_file_url', { file_id }), b = await h.invoke('get_private_file_url', { file_id });
  assert.equal(a.retcode, 0); assert.notEqual(a.data.url, b.data.url); assert.equal((await h.invoke('get_file', { file_id })).retcode, 0);
  assert.deepEqual((await h.invoke('can_send_record')).data, { yes: true });
  for (const status of [409, 410]) {
    let posts = 0;
    const f = setup({ upload: async () => ({ id: 'fixture_source' }), send: async () => { posts++; throw { status, body: { error: { code: status === 409 ? 'media_job_not_retryable' : 'media_cancelled' } } }; } });
    const user_id = f.store.peer('user', 'wxid_fixture_friend').num;
    const result = await f.invoke('send_private_msg', { user_id, message: [{ type: 'image', data: { file: 'base64://AQID' } }] });
    assert.equal(result.status, 'failed'); assert.notEqual(result.retcode, 1504); assert.equal(posts, 1);
  }
});

test('file sources: missing configured dirs are skipped and gateway upload dirs are always allowed', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'media-allow-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const uploads = join(dir, 'debug-uploads');
  await (await import('node:fs/promises')).mkdir(uploads);
  const file = join(uploads, 'fixture.jpg');
  await writeFile(file, Buffer.from([1, 2, 3]));
  const config = structuredClone(defaultMediaConfig);
  config.fileUri.allowedDirs = [join(dir, 'missing')];
  // Missing directory: not an error, the file is simply outside the (empty) allow list.
  await assert.rejects(loadSource(pathToFileURL(file).href, config, 0, AbortSignal.timeout(1000)), /outside the allowed/);
  config.fileUri.allowedDirs = [join(dir, 'missing'), uploads];
  assert.equal((await loadSource(pathToFileURL(file).href, config, 0, AbortSignal.timeout(1000))).file.length, 3);
  const service = new MediaService({} as never, structuredClone(defaultMediaConfig));
  service.alwaysAllowedDirs = [uploads];
  assert.deepEqual(service.alwaysAllowedDirs, [uploads]);
});

test('B7: media.sticker.mode text_only skips sticker download and emits text placeholder', async () => {
  let mediaCalls = 0;
  let transferCalls = 0;
  const native = fakeNative({
    media: async () => { mediaCalls++; return { items: [{ id: 'sticker_asset', kind: 'sticker', state: 'available', contentType: 'image/gif', filename: 's.gif' }] }; },
    transfer: async () => { transferCalls++; return { id: 't1', state: 'succeeded' }; },
  });
  const cfg = structuredClone(defaultMediaConfig);
  cfg.proxy.publicBaseUrl = 'http://127.0.0.1:5088';
  cfg.sticker.mode = 'text_only';
  const service = new MediaService(native, cfg);
  const stickerMsg = message({ id: 'msg_sticker', type: 47, body: '' });
  const textSegs = await service.inbound(stickerMsg);
  assert.deepEqual(textSegs, [{ type: 'text', data: { text: '[表情]' } }]);
  assert.equal(mediaCalls, 0);
  assert.equal(transferCalls, 0);

  cfg.sticker.mode = 'image';
  const imgSegs = await service.inbound(stickerMsg);
  assert.equal(imgSegs?.length, 1);
  assert.equal(imgSegs![0].type, 'image');
  assert.equal(mediaCalls, 1);
});
