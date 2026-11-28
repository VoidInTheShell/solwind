// Isolated visual QA fixture only: temporary storage, synthetic native API, no WeChat.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startManager } from '../src/panel/legacy-server.ts';
import { startManagerFakeNative, FIXTURE_BOOTSTRAP, FIXTURE_NATIVE_TOKEN, FIXTURE_PNG } from '../test/manager-fake-native.ts';

process.umask(0o077);
const dataRoot = mkdtempSync(join(tmpdir(), 'onebot-manager-visual-'));
const inbox = process.argv.includes('--inbox');
const bundled = inbox || process.argv.includes('--bundled');
let fake, manager, stopping = false;
async function close() {
  if (stopping) return;
  stopping = true;
  await manager?.close(); await fake?.close();
  rmSync(dataRoot, { recursive: true, force: true });
}
process.on('SIGINT', () => { void close(); });
process.on('SIGTERM', () => { void close(); });
try {
  fake = await startManagerFakeNative(bundled ? { account: false } : {});
  if (inbox) {
    fake.accounts.set('default', { id: 'default', alias: 'default', ownUsername: 'wxid_fixture_manager', authenticated: true, connection: 'online' });
    fake.state.contacts = {
      wxid_fixture_manager: { id: 'wxid_fixture_manager', username: 'wxid_fixture_manager', nickname: '合成账号昵称', displayName: '合成账号昵称', alias: 'synthetic_handle' },
      wxid_fixture_sender: { id: 'wxid_fixture_sender', username: 'wxid_fixture_sender', nickname: '合成发言人', displayName: '合成发言人', alias: null },
      gh_synthetic: { id: 'gh_synthetic', username: 'gh_synthetic', nickname: '合成公众号', classification: { category: 'business' } },
    };
    fake.state.groups = { '123456789012345678@chatroom': { id: '123456789012345678@chatroom', displayName: '合成消息测试群' } };
    fake.state.avatar = FIXTURE_PNG;
    const msg = (id, threadId, body, type = 1) => ({ id, accountId: 'default', threadId, senderId: 'wxid_fixture_sender', direction: 'incoming', type, body, createdAt: new Date().toISOString() });
    fake.state.messages = [msg('synthetic-group-1', '123456789012345678@chatroom', '合成群聊消息：只用于界面验证。'), msg('synthetic-private-1', 'wxid_fixture_sender', '<img src=x onerror=alert(1)> 合成安全文本\n第二行'), msg('synthetic-card-1', 'wxid_fixture_sender', '<xml>不作为正文展示</xml>', 49)];
    fake.state.messages.unshift({ ...msg('synthetic-official-1', 'gh_synthetic', '合成公众号消息：归入其他消息。'), senderId: 'gh_synthetic', createdAt: new Date(Date.now() + 1000).toISOString() });
    fake.state.messageCursor = '4';
  }
  manager = await startManager({ dataRoot, host: '127.0.0.1', port: Number(process.env.FIXTURE_MANAGER_PORT ?? 0),
    webRoot: resolve('webui/dist'), bundledNative: bundled,
    ...(bundled ? { bootstrapToken: FIXTURE_BOOTSTRAP } : {}),
    env: bundled ? { WECHAT_URL: fake.url, WECHAT_TOKEN: FIXTURE_NATIVE_TOKEN, WECHAT_ACCOUNT_ID: 'default' } : {}, allowEphemeralPorts: true,
    log: code => console.error(JSON.stringify({ code })) });
  console.log(JSON.stringify({ managerUrl: `http://127.0.0.1:${manager.address().port}`, nativeUrl: fake.url,
    transitionUrl: `${fake.url}__fixture/transition`, bootstrapFile: manager.bootstrapPath,
    documentation: 'docs/management-implementation.md#synthetic-browser-qa-fixture', synthetic: true, bundled }));
} catch {
  console.error(JSON.stringify({ code: 'synthetic_fixture_start_failed' }));
  await close(); process.exitCode = 1;
}
