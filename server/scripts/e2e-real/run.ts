import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, array, assertMessage, id, matches, object, pending, string } from './core.ts';
import type { Obj, Scope } from './core.ts';
import { fixtures } from './fixtures.ts';

interface Side { url: string; token: string; group: number; peer: number; canMentionAll: boolean }
interface Config { A: Side; B: Side; delayMs: number; timeoutMs: number; manual: boolean; only?: string[] }
interface Result { case: string; status: 'pass' | 'fail' | 'manual'; latencyMs?: number; detail?: string }
const types = ['text', 'at', 'at-all', 'reply', 'image', 'sticker', 'record', 'video', 'file', 'share', 'location', 'wechat_forward', 'sticker-pack'];
export function config(value: unknown): Config {
  const root = object(value);
  const side = (name: string): Side => {
    const s = object(root[name]);
    const url = new URL(string(s.url));
    assert(['ws:', 'wss:'].includes(url.protocol) && !url.username && !url.password && !url.search, 'use WS URL without embedded credentials');
    assert(string(s.token).length > 0, 'token required');
    return { url: url.href, token: string(s.token), group: id(s.group), peer: id(s.peer), canMentionAll: s.canMentionAll === true };
  };
  const delayMs = root.delayMs ?? 3000, timeoutMs = root.timeoutMs ?? 120000;
  assert(typeof delayMs === 'number' && Number.isFinite(delayMs) && delayMs >= 0);
  assert(typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0);
  return { A: side('A'), B: side('B'), delayMs, timeoutMs, manual: root.manual === true };
}
export function plan(): string[] {
  return ['A', 'B'].flatMap(from => ['group', 'private'].flatMap(scope => types.map(type => `${from}→${from === 'A' ? 'B' : 'A'} ${scope} ${type}`)));
}
export async function download(value: unknown, kind: string, timeout: number, format?: string): Promise<void> {
  const url = new URL(string(value));
  assert(['http:', 'https:'].includes(url.protocol) && url.pathname.startsWith('/media/'), 'expected gateway /media/ URL');
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
  assert.equal(response.status, 200, 'media download status');
  const mime = response.headers.get('content-type')?.split(';')[0] ?? '';
  const expected = kind === 'file' ? /^(text\/plain|application\/octet-stream)$/ : kind === 'raw' ? /^(audio\/|application\/octet-stream)/ : format === 'ogg' ? /^(audio\/ogg|application\/ogg)$/ : new RegExp(`^${kind}/`);
  assert(expected.test(mime), `unexpected media content type for ${kind}`);
  const formats: Record<string, string[]> = { mp3: ['audio/mpeg', 'audio/mp3'], wav: ['audio/wav', 'audio/x-wav', 'audio/wave'], ogg: ['audio/ogg', 'application/ogg'], amr: ['audio/amr', 'audio/AMR'] };
  if (format && formats[format]) assert(formats[format].includes(mime), `unexpected content type for ${format}`);
  assert((await response.arrayBuffer()).byteLength > 0, 'empty media download');
}
async function run(c: Config, output: string): Promise<boolean> {
  const results: Result[] = [];
  const clients = { A: new Client(c.A.url, c.A.token, c.timeoutMs), B: new Client(c.B.url, c.B.token, c.timeoutMs) };
  const readline = c.manual ? createInterface({ input: stdin, output: stdout }) : undefined;
  const stable = new Map<string, number>();
  const checkStable = (side: string, kind: string, native: string, mapped: number) => {
    const key = `${side}:${kind}:${native}`;
    if (stable.has(key)) assert.equal(mapped, stable.get(key), 'mapped ID changed');
    stable.set(key, mapped);
  };
  const step = async (name: string, work: () => Promise<void>) => {
    const started = performance.now();
    try { await work(); results.push({ case: name, status: 'pass', latencyMs: Math.round(performance.now() - started) }); }
    catch (error) {
      // Reports deliberately contain no response payloads, IDs, URLs or secrets.
      const detail = error instanceof assert.AssertionError ? error.message.split('\n')[0] : error instanceof Error && /^(matching event timeout|action timeout:|OneBot|invalid OneBot)/.test(error.message) ? error.message : 'case failed (payload omitted)';
      results.push({ case: name, status: 'fail', latencyMs: Math.round(performance.now() - started), detail });
    }
    console.log(`${results.at(-1)?.status}: ${name}`);
  };
  const manual = (name: string, detail: string) => results.push({ case: name, status: 'manual', detail });
  try {
    await Promise.all([clients.A.ready(), clients.B.ready()]);
    // Destination verification happens before the first send; mismatches abort all sends.
    const login = { A: object(await clients.A.ok('get_login_info')), B: object(await clients.B.ok('get_login_info')) };
    assert.notEqual(object(login.A.wechat).user, object(login.B.wechat).user, 'two different accounts required');
    let groupNative: string | undefined;
    for (const name of ['A', 'B'] as const) {
      const client = clients[name], settings = c[name], other = name === 'A' ? 'B' : 'A';
      const friends = array(await client.ok('get_friend_list')).map(object);
      const groups = array(await client.ok('get_group_list')).map(object);
      assert(friends.some(f => f.user_id === settings.peer), 'configured peer absent from friend list');
      assert(groups.some(g => g.group_id === settings.group), 'configured group absent from group list');
      const peer = object(await client.ok('wechat_resolve_id', { kind: 'user', id: settings.peer }));
      assert.equal(peer.wechat_id, object(login[other].wechat).user, 'configured peer is not opposite account');
      const group = object(await client.ok('wechat_resolve_id', { kind: 'group', id: settings.group }));
      if (groupNative !== undefined) assert.equal(group.wechat_id, groupNative, 'instances must use same test group');
      groupNative = string(group.wechat_id);
      results.push({ case: `${name} destination/friend/group preflight`, status: 'pass' });
      await step(`${name} capabilities`, async () => {
        const capabilities = object(await client.ok('wechat_get_capabilities'));
        assert.equal(capabilities.platform, 'wechat'); array(capabilities.actions); array(capabilities.segments); object(capabilities.media);
      });
      await step(`${name} group members/info`, async () => {
        const members = array(await client.ok('get_group_member_list', { group_id: settings.group })).map(object);
        assert(members.some(m => m.user_id === settings.peer));
        const member = object(await client.ok('get_group_member_info', { group_id: settings.group, user_id: settings.peer }));
        assert.equal(member.user_id, settings.peer); assert.equal(object(member.wechat).platform, 'wechat');
      });
    }
    const fixture = await fixtures();
    console.log('Fixtures generated in temporary directory; use only the configured test destinations and keep the test chats idle.');
    for (const from of ['A', 'B'] as const) for (const scopeName of ['group', 'private'] as const) {
      const to = from === 'A' ? 'B' : 'A';
      const sender = clients[from], receiver = clients[to];
      const target: Obj = scopeName === 'group' ? { group_id: c[from].group } : { user_id: c[from].peer };
      const scope: Scope = { peer: c[to].peer, ...(scopeName === 'group' ? { group: c[to].group } : {}) };
      const prefix = `${from}→${to} ${scopeName}`;
      let anchor: { sent: number; received: number } | undefined;
      const action = scopeName === 'group' ? 'send_group_msg' : 'send_private_msg';
      for (const type of types) {
        const name = `${prefix} ${type}`;
        if (c.only && !c.only.includes(type)) continue;
        if ((type === 'at' || type === 'at-all') && scopeName === 'private') { manual(name, 'not applicable: mentions are group-only'); continue; }
        if (type === 'at-all' && !c[from].canMentionAll) { manual(name, 'requires operator-confirmed canMentionAll=true for this account'); continue; }
        if (type === 'video' && !fixture.media.video) { manual(name, 'ffmpeg unavailable: install ffmpeg and rerun'); continue; }
        const inboundOnly = ['sticker', 'location', 'wechat_forward', 'sticker-pack'].includes(type);
        if (inboundOnly && !readline) { manual(name, 'rerun with manual=true; send using the configured account phone'); continue; }
        await delay(c.delayMs);
        await step(name, async () => {
          const expected = type === 'at-all' ? 'at' : ['sticker', 'sticker-pack'].includes(type) ? 'image' : type;
          const marker = `solwind-e2e-${randomUUID()}`;
          const key = `e2e-${randomUUID()}`;
          let since = Date.now();
          let sendData: Obj | undefined;
          if (inboundOnly) {
            await readline!.question(`${name}: 准备好后按回车，然后用 ${from} 手机向配置的${scopeName === 'group' ? '测试群' : '对方账号'}发送一条 ${type}（保持其他聊天测试流量静默）: `);
            since = Date.now();
          } else {
            let message: Obj[] = [{ type: 'text', data: { text: marker } }];
            if (type === 'at' || type === 'at-all') message.unshift({ type: 'at', data: { qq: type === 'at-all' ? 'all' : c[from].peer } });
            if (type === 'reply') { assert(anchor, 'text anchor unavailable'); message.unshift({ type: 'reply', data: { id: anchor.sent } }); }
            if (fixture.media[type]) {
              // Marker is a separate send because WeChat splits text and media.
              const barrier = await sender.call(action, { ...target, message, idempotency_key: `${key}-marker` });
              if (pending(barrier, `${key}-marker`)) {
                await sender.ok('wechat_get_send_status', { idempotency_key: `${key}-marker` });
                throw new Error('marker send uncertain; no media sent');
              }
              assert.equal(barrier.retcode, 0, 'marker send failed');
              await receiver.wait(e => matches(e, scope, since, 'text', marker), since);
              await delay(c.delayMs);
              since = Date.now();
              message = [{ type, data: { file: fixture.media[type], ...(type === 'file' ? { name: `${marker}.txt` } : {}) } }];
            }
            const response = await sender.call(type === 'share' ? 'wechat_send_share' : action,
              type === 'share' ? { ...target, title: marker, url: 'https://example.com/', content: marker, idempotency_key: key } : { ...target, message, idempotency_key: key });
            const uncertain = pending(response, key);
            if (uncertain) {
              const status = object(await sender.ok('wechat_get_send_status', { idempotency_key: key }));
              assert.equal(status.idempotency_key, key); string(status.state); assert.equal(typeof status.needs_review, 'boolean');
              results.push({ case: `${name} 1504`, status: 'pass', detail: `state=${uncertain.state}; queried status without resending` });
              throw new Error('send outcome pending; delivery case incomplete');
            }
            assert.equal(response.retcode, 0, 'send failed'); assert.equal(response.status, 'ok');
            sendData = object(response.data); id(sendData.message_id); array(sendData.wechat_message_ids).forEach(id);
          }
          const event = await receiver.wait(e => matches(e, scope, since, expected)
            && (!['text', 'at', 'at-all', 'reply'].includes(type) || matches(e, scope, since, 'text', marker))
            && (type !== 'share' || object(object(array(e.message).find(s => object(s).type === 'share')).data).title === marker), since);
          const data = assertMessage(event, expected);
          assert.equal(event.self_id, login[to].user_id, 'event delivered for wrong account');
          assert.equal(object(event.sender).user_id, event.user_id, 'sender ID disagrees with event');
          if (type === 'at') assert.equal(Number(data.qq), id(login[to].user_id));
          if (type === 'at-all') assert.equal(data.qq, 'all');
          if (type === 'reply') assert.equal(Number(data.id), anchor?.received);
          const extension = object(event.wechat);
          assert.equal(extension.user, object(login[from].wechat).user, 'native sender disagrees with configured account');
          if (scope.group) assert.equal(extension.group, groupNative, 'native group disagrees with configured group');
          checkStable(to, 'user', string(extension.user), id(event.user_id));
          if (scope.group) checkStable(to, 'group', string(extension.group), id(event.group_id));
          checkStable(to, 'message', string(extension.message_id), id(event.message_id));
          const lookup = object(await receiver.ok('get_msg', { message_id: event.message_id }));
          assert.equal(lookup.message_id, event.message_id); assert.equal(object(lookup.wechat).message_id, extension.message_id);
          const resolved = object(await receiver.ok('wechat_resolve_id', { kind: 'message', id: event.message_id }));
          const reverse = object(await receiver.ok('wechat_resolve_id', { kind: 'message', wechat_id: resolved.wechat_id }));
          assert.equal(reverse.id, event.message_id);
          if (['image', 'record', 'video'].includes(expected)) await download(data.url, expected === 'record' ? 'audio' : expected, c.timeoutMs);
          if (expected === 'image') { const media = object(await receiver.ok('get_image', { file: data.file })); await download(media.url, 'image', c.timeoutMs); }
          if (expected === 'record') for (const format of [undefined, 'mp3', 'wav', 'ogg', 'amr', 'raw']) {
            await step(`${name} get_record ${format ?? 'default'}`, async () => {
              const media = object(await receiver.ok('get_record', { file: data.file, ...(format ? { out_format: format } : {}) }));
              assert(Buffer.from(string(media.base64), 'base64').length > 0);
              await download(media.url, format === 'raw' ? 'raw' : 'audio', c.timeoutMs, format);
            });
          }
          if (expected === 'file') for (const getter of ['get_file', scopeName === 'group' ? 'get_group_file_url' : 'get_private_file_url']) {
            const media = object(await receiver.ok(getter, { file_id: data.file_id })); await download(media.url, 'file', c.timeoutMs);
          }
          if (type === 'text' && sendData) {
            anchor = { sent: id(sendData.message_id), received: id(event.message_id) };
            const status = object(await sender.ok('wechat_get_send_status', { idempotency_key: key }));
            assert.equal(status.idempotency_key, key); string(status.state); array(status.parts);
          }
        });
      }
      if (c.only) continue; // --only runs just the selected message types
      await step(`${prefix} history`, async () => {
        assert(anchor, 'text anchor unavailable');
        const anchorId = anchor.received;
        const history = object(await receiver.ok(scopeName === 'group' ? 'get_group_msg_history' : 'get_friend_msg_history', scope.group ? { group_id: scope.group, count: 100 } : { user_id: scope.peer, count: 100 }));
        assert(array(history.messages).map(object).some(m => m.message_id === anchorId), 'anchor missing from history');
      });
      await step(`${prefix} delete/recall/get_msg`, async () => {
        // Use a fresh message: the matrix can exceed WeChat's recall window.
        await delay(c.delayMs);
        const since = Date.now();
        const marker = `solwind-recall-${randomUUID()}`, key = `e2e-${randomUUID()}`;
        const response = await sender.call(action, { ...target, message: [{ type: 'text', data: { text: marker } }], idempotency_key: key });
        if (pending(response, key)) { await sender.ok('wechat_get_send_status', { idempotency_key: key }); throw new Error('recall anchor pending'); }
        assert.equal(response.retcode, 0, 'recall anchor send failed');
        const event = await receiver.wait(e => matches(e, scope, since, 'text', marker), since);
        const received = id(event.message_id);
        await sender.ok('delete_msg', { message_id: id(object(response.data).message_id) });
        await receiver.wait(e => e.post_type === 'notice' && e.notice_type === (scope.group ? 'group_recall' : 'friend_recall') && e.message_id === received && e.user_id === scope.peer && (!scope.group || e.group_id === scope.group), since);
        const recalled = object(await receiver.ok('get_msg', { message_id: received }));
        assert.equal(recalled.message_id, received);
      });
    }
  } catch { results.push({ case: 'preflight/run', status: 'fail', detail: 'connection, account or destination verification failed; no further sends attempted' }); }
  finally {
    clients.A.close(); clients.B.close(); readline?.close();
    for (const name of plan()) if ((!c.only || c.only.some(t => name.endsWith(' ' + t))) && !results.some(r => r.case === name)) manual(name, 'not attempted because preflight/run stopped');
    await mkdir(output, { recursive: true, mode: 0o700 });
    await writeFile(join(output, 'report.json'), JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2), { mode: 0o600 });
    const cell = (v: string) => v.replaceAll('|', '\\|').replaceAll('\n', ' ');
    await writeFile(join(output, 'report.md'), `# SolWind 实号 E2E\n\n人工项不代表通过；延迟包含接收及该项断言/查询。媒体按目标、发送者、时间窗及串行 marker 屏障匹配，需保持测试会话静默。\n\n| Case | Result | ms | Detail |\n| --- | --- | --- | --- |\n${results.map(r => `| ${cell(r.case)} | ${r.status} | ${r.latencyMs ?? ''} | ${cell(r.detail ?? '')} |`).join('\n')}\n`, { mode: 0o600 });
  }
  return !results.some(r => r.status === 'fail');
}
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const option = (name: string) => { const n = args.indexOf(name); if (n < 0) return undefined; assert(args[n + 1] && !args[n + 1].startsWith('--'), `${name} requires value`); return args[n + 1]; };
  const path = option('--config');
  const c = config(JSON.parse(path ? await readFile(path, 'utf8') : process.env.SOLWIND_E2E_CONFIG ?? '{}'));
  const only = option('--only'); if (only) c.only = only.split(',').map(t => t.trim()).filter(Boolean);
  if (args.includes('--dry-run')) {
    console.log('DRY RUN: no connections, downloads, fixture writes or sends');
    console.log('Preflight: login, friend/group lists, resolve_id, capabilities, group members/info');
    console.log(plan().join('\n'));
    console.log('Each direction/scope: get_msg, media downloads/getters, send status, history, delete/recall/get_msg; 1504: status query only, never resend.');
    return;
  }
  const output = resolve(option('--output') ?? join(tmpdir(), `solwind-e2e-report-${randomUUID()}`));
  await mkdir(output, { recursive: true, mode: 0o700 });
  const repository = await realpath(resolve(dirname(fileURLToPath(import.meta.url)), '../../..'));
  const difference = relative(repository, await realpath(output));
  assert(difference.startsWith('..') || isAbsolute(difference), 'report directory must be outside repository');
  const passed = await run(c, output);
  console.log(`Report directory: ${output}`);
  if (!passed) process.exitCode = 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(() => { console.error('E2E configuration/run failed; check README and local configuration (sensitive details omitted).'); process.exitCode = 1; });
