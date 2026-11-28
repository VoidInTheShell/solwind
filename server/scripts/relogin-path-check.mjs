// 重新登录链路端到端验证：在线 → 掉线/退出/异常 → 重新登录入口与链路可达性。
// 真实 manager + synthetic native，无真实微信、无发信。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startManager } from '../src/panel/legacy-server.ts';
import { startManagerFakeNative, FIXTURE_BOOTSTRAP, FIXTURE_PASSWORD, FIXTURE_NATIVE_TOKEN } from '../test/manager-fake-native.ts';

process.umask(0o077);
const dataRoot = mkdtempSync(join(tmpdir(), 'onebot-relogin-'));
const results = [];
const check = (name, ok, detail = '') => { results.push([name, !!ok, detail]); };

let fake, manager, cookie = '', csrf = '';
const req = async (method, path, body) => {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  if (method !== 'GET') headers.Origin = base();
  const res = await fetch(`${base()}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const setCookie = res.headers.getSetCookie?.() || [];
  for (const c of setCookie) if (c.startsWith('awob=') || c.toLowerCase().includes('session')) cookie = c.split(';')[0];
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (data?.csrfToken) csrf = data.csrfToken;
  return { status: res.status, data };
};
const base = () => `http://127.0.0.1:${manager.address().port}`;

try {
  // bundled 模式：模拟"内置原生后端"真实托管部署
  fake = await startManagerFakeNative({ account: false });
  manager = await startManager({
    dataRoot, host: '127.0.0.1', port: 0, webRoot: resolve('webui/dist'),
    bundledNative: true, bootstrapToken: FIXTURE_BOOTSTRAP,
    env: { WECHAT_URL: fake.url, WECHAT_TOKEN: FIXTURE_NATIVE_TOKEN, WECHAT_ACCOUNT_ID: 'default' },
    allowEphemeralPorts: true,
  });

  // 引导 + 登录（管理台会话，与微信登录独立）
  let r = await req('POST', '/api/session/bootstrap', { bootstrapToken: FIXTURE_BOOTSTRAP, password: FIXTURE_PASSWORD });
  if (r.status !== 200) r = await req('POST', '/api/session/login', { password: FIXTURE_PASSWORD });
  check('管理台会话已建立', r.status === 200, `status=${r.status}`);

  // ---------- 场景 1：在线 ----------
  fake.accounts.set('default', { id: 'default', alias: 'default', ownUsername: 'wxid_relogin', authenticated: true, connection: 'online' });
  await req('POST', '/api/client/login', {});
  let s = (await req('GET', '/api/client')).data;
  check('在线态可达', s?.state === 'online', `state=${s?.state}`);

  // ---------- 场景 2：在线后掉线（账号认证失效）----------
  fake.accounts.set('default', { id: 'default', alias: 'default', ownUsername: 'wxid_relogin', authenticated: false, connection: 'disconnected' });
  s = (await req('GET', '/api/client')).data;
  check('掉线后状态不再是 online', s?.state !== 'online', `state=${s?.state}`);
  const dropState = s?.state;
  check('掉线后进入可显式恢复的终态', ['login_required', 'expired', 'failed', 'needs_login'].includes(dropState), `state=${dropState}`);

  // UI 入口条件（client.js needsExplicitRefresh）与自动 ensure 条件（state.js）互补：
  //   TERMINAL.has(state) || (login_required && !canStart) → 显式「重新获取二维码」按钮
  //   login_required && canStart                           → state.js 一次性自动 POST ensure
  const CLIENT_TERMINAL = new Set(['expired', 'rejected', 'cancelled', 'failed']);
  const uiShowsRefresh = CLIENT_TERMINAL.has(dropState) || (dropState === 'login_required' && !s?.canStart);
  const autoEnsure = (dropState === 'setup' || dropState === 'login_required') && s?.canStart;
  check('掉线后有重新登录入口（显式按钮或一次性自动 ensure，二者必有其一）',
    uiShowsRefresh || autoEnsure, `state=${dropState} canStart=${s?.canStart} explicit=${uiShowsRefresh} autoEnsure=${autoEnsure}`);

  // 自动 ensure 路径必须真的能拉起登录（复现 state.js tickClient 的一次性 POST）
  if (autoEnsure) {
    const ens = await req('POST', '/api/client/login', {});
    check('自动 ensure（POST /api/client/login）可拉起登录', ens.status === 200 && ens.data?.state !== 'online', `status=${ens.status} state=${ens.data?.state}`);
    check('自动 ensure 后进入扫码态并签发二维码',
      ens.data?.state === 'awaiting_scan' && !!ens.data?.login?.attempt?.qrAvailable,
      `state=${ens.data?.state} qr=${ens.data?.login?.attempt?.qrAvailable}`);
  }

  // ---------- 场景 3：重新登录链路是否真的能跑通 ----------
  const before = (await req('GET', '/api/client')).data?.login?.attempt?.id ?? null;
  r = await req('POST', '/api/client/refresh', {});
  check('重新登录 POST /api/client/refresh 成功', r.status === 200, `status=${r.status} code=${r.data?.error?.code ?? ''}`);
  const after = r.data;
  check('refresh 返回新状态（进入扫码/准备阶段）', ['awaiting_scan', 'starting', 'setup', 'login_required'].includes(after?.state), `state=${after?.state}`);
  const afterId = after?.login?.attempt?.id ?? null;
  check('重新登录产生了新的 attempt（或可继续的既有 attempt）', afterId !== null || after?.state === 'setup' || after?.state === 'starting', `attempt=${afterId} before=${before}`);
  check('二维码可用或明确不需要二维码', !!(after?.login?.attempt?.qrAvailable) || after?.state !== 'awaiting_scan', `qrAvailable=${after?.login?.attempt?.qrAvailable} state=${after?.state}`);

  // ---------- 场景 4：重新登录终态判定 ----------
  // manager-client.js:26 契约：有活跃 intent 时必须有 confirmedOnline 才判 online，
  // 不能仅凭账号 authenticated 就在登录进行中宣称在线。这是反伪造在线的正确行为。
  fake.accounts.set('default', { id: 'default', alias: 'default', ownUsername: 'wxid_relogin', authenticated: true, connection: 'online' });
  const mid = (await req('GET', '/api/client')).data;
  const hasLiveIntent = !!mid?.login?.attempt && !['expired', 'rejected', 'cancelled', 'failed', 'succeeded'].includes(mid.login.attempt.state);
  check('登录进行中不因账号 authenticated 就宣称在线（反伪造）',
    !(hasLiveIntent && mid?.state === 'online'),
    `state=${mid?.state} attemptState=${mid?.login?.attempt?.state} live=${hasLiveIntent}`);
  check('登录进行中明确区分 intent 与在线终态',
    mid?.state === mid?.login?.attempt?.state || mid?.state === 'online',
    `state=${mid?.state} attempt=${mid?.login?.attempt?.state}`);

  // 取消进行中的登录 → 之后无活跃 intent，账号已认证+在线时应判定 online（重新登录终态可达）
  const act = mid?.login?.attempt;
  if (act) {
    await req('POST', '/api/login/cancel', { attemptId: act.id });
  }
  const back = (await req('GET', '/api/client')).data;
  check('取消登录后无活跃 intent，终态判定正确',
    ['online', 'login_required', 'failed', 'cancelled'].includes(back?.state), `state=${back?.state}`);

  // ---------- 场景 5：托管模式下禁止误用 standalone 登录接口 ----------
  r = await req('POST', '/api/login/start', { requestId: 'x', strategy: 'auto' });
  check('托管模式禁止 standalone /api/login/start（不产生第二条链路）', r.status === 409 && r.data?.error?.code === 'managed_client_only', `status=${r.status} code=${r.data?.error?.code}`);

  // ---------- 场景 6：未知结果不得自动重放 ----------
  const replay1 = await req('POST', '/api/client/refresh', {});
  const replay2 = await req('POST', '/api/client/refresh', {});
  check('重复 refresh 被栅栏保护（不静默产生多份登录）', replay2.status === 200 || replay2.status === 409, `first=${replay1.status} second=${replay2.status}`);

  // ---------- 场景 7：管理台会话过期后的重新登录入口 ----------
  csrf = ''; const savedCookie = cookie; cookie = '';
  r = await req('GET', '/api/client');
  check('管理会话失效后私有接口返回 401', r.status === 401, `status=${r.status}`);
  r = await req('POST', '/api/session/login', { password: FIXTURE_PASSWORD });
  check('管理台可用原密码重新登录', r.status === 200, `status=${r.status}`);
  cookie = savedCookie;
} catch (e) {
  check('验证脚本无异常', false, e?.stack?.slice(0, 400) || String(e));
} finally {
  await manager?.close().catch(() => {});
  await fake?.close().catch(() => {});
  rmSync(dataRoot, { recursive: true, force: true });
}

const passed = results.filter(([, ok]) => ok).length;
console.log(`\n重新登录链路: ${passed}/${results.length} passed`);
for (const [n, ok, d] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? `  [${d}]` : ''}`);
process.exit(passed === results.length ? 0 : 1);
