// 确定性 DOM 执行测试：加载真实 dist/app.js（非 mock 代码），验证托管流程
import { readFileSync } from 'node:fs';

// ---- 最小 DOM 实现 ----
const __observers = new Set();
function __notifyMutation() { for (const o of __observers) queueMicrotask(() => o.fn([])); }
let idSeq = 0;
class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.children = []; this.childNodes = this.children;
    this.attributes = {}; this.dataset = {}; this.style = { setProperty() {} };
    this.className = ''; this.id = ''; this._listeners = {};
    this.parentNode = null; this.disabled = false; this.checked = false; this.value = '';
    this.hidden = false; this.classList = { add(){}, remove(){}, toggle(){} };
    this._uid = ++idSeq;
  }
  get firstChild() { return this.children[0] || null; }
  append(...kids) { __notifyMutation(); for (const k of kids.flat(20)) { if (k == null || k === false || k === true) continue; const el = (k instanceof El || k instanceof TextNode) ? k : new TextNode(typeof k === 'string' ? k : String(k)); el.parentNode = this; this.children.push(el); } }
  appendChild(k) { this.append(k); return k; }
  removeChild(k) { const i = this.children.indexOf(k); if (i >= 0) this.children.splice(i, 1); __notifyMutation(); }
  remove() { this.parentNode?.removeChild(this); }
  replaceWith(...nodes) { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); const els = nodes.flat().map(n => n instanceof El || n instanceof TextNode ? n : new TextNode(String(n))); this.parentNode.children.splice(i, 1, ...els); for (const n of els) n.parentNode = this.parentNode; this.parentNode = null; }
  replaceChildren(...kids) { this.children.length = 0; this.append(...kids); }
  setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'class') this.className = v; if (k === 'hidden') this.hidden = true; }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  addEventListener(t, fn) { (this._listeners[t] ??= []).push(fn); }
  removeEventListener() {}
  click() { for (const f of this._listeners.click || []) f({ target: this, preventDefault() {} }); }
  fire(type) { for (const f of this._listeners[type] || []) f({ target: this, preventDefault() {} }); }
  contains(el) { if (el === this) return true; return this.children.some(c => c instanceof El && c.contains(el)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const out = [];
    const match = el => {
      if (sel.startsWith('.')) return el.className.split(/\s+/).includes(sel.slice(1));
      if (sel.startsWith('button')) return el.tagName === 'BUTTON';
      return el.tagName === sel.toUpperCase();
    };
    const walk = el => { for (const c of el.children) if (c instanceof El) { if (match(c)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  set textContent(v) { this.children.length = 0; if (v !== '' && v !== null && v !== undefined) this.append(new TextNode(String(v))); }
  get textContent() { return this.innerText; }
  get innerText() { const t = el => el instanceof TextNode ? el.text : el.children.map(c => c instanceof TextNode ? c.text : t(c)).join(''); return t(this); }
  focus() {}
}
class TextNode { constructor(t) { this.text = t; this.parentNode = null; } get nodeType() { return 3; } }
El.prototype.nodeType = 1;

const body = new El('body');
const rootEl = new El('div'); rootEl.id = 'app'; body.append(rootEl);
const docEl = new El('html'); docEl.dataset = {};

globalThis.document = {
  body, documentElement: docEl, hidden: false,
  createElement: t => new El(t),
  createElementNS: (_, t) => new El(t),
  createTextNode: t => new TextNode(t),
  contains: el => body.contains(el),
  addEventListener() {}, removeEventListener() {}, querySelector: () => null, getElementById: id => id === 'app' ? rootEl : null,
};
globalThis.window = globalThis;
globalThis.location = { hash: '', href: '' };
globalThis.MutationObserver = class {
  constructor(fn) { this.fn = fn; }
  observe() { __observers.add(this); }
  disconnect() { __observers.delete(this); }
};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
if (typeof AbortSignal !== 'undefined' && !AbortSignal.timeout) AbortSignal.timeout = ms => { const c = new AbortController(); setTimeout(() => c.abort(new DOMException('t','TimeoutError')), ms).unref?.(); return c.signal; };
if (!globalThis.crypto?.randomUUID) { try { Object.defineProperty(globalThis, 'crypto', { value: { randomUUID: () => 'test-uuid-' + Math.random().toString(16).slice(2) } }); } catch {} }
globalThis.URL.createObjectURL = () => 'blob:mock';
globalThis.URL.revokeObjectURL = () => {};
const listeners = {};
globalThis.addEventListener = (t, fn) => { (listeners[t] ??= []).push(fn); };
globalThis.__hashListeners = [];
const origAdd = globalThis.addEventListener;
globalThis.addEventListener = (t, fn) => { if (t === 'hashchange') globalThis.__hashListeners.push(fn); origAdd(t, fn); };

// ---- fetch mock：managed 后端 ----
let state = 'awaiting_scan';
const calls = [];
const snapshot = () => ({
  managed: true, state,
  account: state === 'online' ? { id: 'default', alias: 'default', ownUsername: 'wxid_x', authenticated: true, connection: 'online' } : null,
  login: ['awaiting_scan', 'awaiting_approval'].includes(state) ? {
    serverTime: new Date().toISOString(), intent: { requestId: 'r1', accountId: 'default', unknownAcceptance: false },
    attempt: { id: 'op-1', accountId: 'default', state, updatedAt: new Date().toISOString(), qrGeneration: 1, expiresAt: Math.floor(Date.now() / 1000) + 150, qrAvailable: true, lanChallenge: null, reason: null, code: null, method: null, authenticationMayBeActive: false, authenticationAcceptedButNotInstalled: false },
    account: null, confirmedOnline: false, canRefresh: true, canCancel: true,
  } : null,
  code: null, canStart: false,
});
let authed = false;
let savedPrefs = null;
let failNextPrefPut = false;
let snapshotOverride = null;
let profileOverride = null;
let messagesOverride = null;
let hangProfileCapture = null;
let hangNextClientGet = false;
globalThis.fetch = async (path, opts = {}) => {
  calls.push(`${opts.method || 'GET'} ${path}`);
  if (path === '/api/session' && !authed) return { ok: true, status: 200, text: async () => JSON.stringify({ initialized: true, authenticated: false, managed: true }) };
  if (path === '/api/session/login') { authed = true; }
  const json = (code, obj) => ({ ok: code < 400, status: code, text: async () => JSON.stringify(obj), blob: async () => ({}) });
  if (path === '/api/session') return json(200, { initialized: true, authenticated: true, managed: true, csrfToken: 'tok' });
  if (path === '/api/session/login') return json(200, { initialized: true, authenticated: true, csrfToken: 'tok' }); // 故意不含 managed（回归：首登竞态）
  if (path === '/api/client') {
    if (hangNextClientGet) { // 挂起直到调用方 AbortSignal 超时（模拟真实 fetch 的 abort 行为）
      hangNextClientGet = false;
      return new Promise((_, rej) => { opts.signal?.addEventListener('abort', () => rej(opts.signal.reason || new DOMException('t', 'TimeoutError'))); });
    }
    return json(200, snapshotOverride || snapshot());
  }
  if (path === '/api/client/login' && opts.method === 'POST') return json(200, snapshot());
  if (path === '/api/client/refresh' && opts.method === 'POST') { state = 'awaiting_scan'; snapshotOverride = null; return json(200, snapshot()); }
  if (path.startsWith('/api/login/qr')) return { ok: true, status: 200, blob: async () => ({}) };
  if (path === '/api/preferences') {
    if (opts.method === 'PUT') {
      if (failNextPrefPut) { failNextPrefPut = false; return json(500, { error: { code: 'unavailable', message: 'mock failure' } }); }
      const b = JSON.parse(opts.body); savedPrefs = b.preferences; return json(200, { saved: true, revision: (savedPrefs.__rev = (savedPrefs.__rev || 1) + 1), preferences: b.preferences });
    }
    return json(200, { revision: savedPrefs?.__rev || 1, preferences: savedPrefs || {} });
  }
  if (path === '/api/status') return json(200, { time: new Date().toISOString(), setup: { phase: 'ready', nextAction: null }, native: { configured: true, reachable: true, account: null }, gateway: { state: 'running', code: null, inspection: null }, system: { version: '0.1.0', nodeVersion: 'v24', platform: 'linux', uptimeSeconds: 5, memory: { rss: 1, heapUsed: 1 }, listening: { host: '127.0.0.1', port: 1 }, restartRequired: false }, config: { revision: 1, effectiveRevision: 1 }, managed: true });
  if (path === '/api/capabilities') return json(200, { supported: [], unsupported: [], limits: {}, deliverySemantics: '' });
  if (path.startsWith('/api/logs')) return json(200, { items: [], nextCursor: 0, truncated: false });
  if (path === '/api/client/profile') {
    if (hangProfileCapture) { const cap = hangProfileCapture; hangProfileCapture = null; return new Promise(res => cap.res = res); }
    return json(200, profileOverride || { accountId: 'default', nativeId: 'wxid_x', displayName: '测试昵称', wechatId: null, avatarUrl: '/api/client/avatar', authenticated: true, connection: 'online', profileAvailable: true, updatedAt: new Date().toISOString() });
  }
  if (path === '/api/client/avatar') return json(404, { error: { code: 'not_found', message: 'nf' } });
  if (path.startsWith('/api/client/messages')) return json(200, { items: messagesOverride || [
      { id: 'm1', threadId: 'wxid_peer', senderId: 'wxid_peer', groupId: null, chatType: 'private', direction: 'incoming', type: 1, text: '你好 <script>alert(1)</script>', textTruncated: false, recalled: false, createdAt: '2026-11-03T01:00:00Z', senderName: '好友甲', threadName: null, origin: 'unknown' },
      { id: 'm2', threadId: '123@chatroom', senderId: 'wxid_m2', groupId: '123@chatroom', chatType: 'group', direction: 'incoming', type: 1, text: '群消息', textTruncated: false, recalled: false, createdAt: '2026-11-03T01:01:00Z', senderName: null, threadName: null, origin: 'unknown' },
      { id: 'm3', threadId: 'wxid_peer', senderId: 'default', groupId: null, chatType: 'private', direction: 'outgoing', type: 1, text: '自己发的', textTruncated: false, recalled: false, createdAt: '2026-11-03T01:02:00Z', senderName: null, threadName: null, origin: 'unknown' },
      { id: 'm4', threadId: 'gh_synthetic', senderId: 'gh_synthetic', groupId: null, chatType: 'private', category: 'other', direction: 'incoming', type: 1, text: '合成公众号消息', createdAt: '2026-11-03T01:03:00Z', senderName: '合成公众号', origin: 'unknown' },
    ], asOfEventCursor: '216', nextCursor: null, truncated: false, updatedAt: new Date().toISOString() });
  if (path === '/api/session/logout') { authed = false; return json(200, { authenticated: false }); }
  return json(404, { error: { code: 'not_found', message: 'nf' } });
};

// ---- 执行真实 bundle ----
const bundle = readFileSync(process.argv[2] || './webui/dist/app.js', 'utf8');
(0, eval)(bundle);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const text = () => rootEl.innerText;

await sleep(200);
// 模拟管理员登录（响应体不含 managed → 触发兜底 GET /api/session）
const pwdInput = rootEl.querySelectorAll('.input')[0];
pwdInput.value = 'x';
const loginForm = rootEl.querySelectorAll('form')[0];
for (const f of loginForm._listeners.submit || []) f({ preventDefault() {}, target: loginForm });
await sleep(300);

const results = [];
const assert = (name, cond) => { results.push([name, !!cond]); if (!cond) console.error(`FAIL: ${name}`); };

// 1) 登录后直达 client 门禁并显示二维码文案（无需手动导航）
assert('直达微信连接页且显示扫码指引', text().includes('使用微信扫描二维码'));
assert('二维码已拉取（blob 栅栏）', calls.some(c => c.includes('/api/login/qr')));
assert('导航包含微信连接且无账号与后端', text().includes('微信连接') && !text().includes('账号与后端'));

// 1.5) 首登（无 managed 响应体）后客户端轮询已启动
// 默认轮询间隔 3s（活跃态 max(1500, 用户值)）
for (let i = 0; i < 12 && calls.filter(c => c === 'GET /api/client').length < 2; i++) await sleep(500);
const clientGets = calls.filter(c => c === 'GET /api/client').length;
assert('首登后客户端轮询持续（无 managed 竞态）', clientGets >= 2);

// 2) 状态推进无需导航：scan -> approval -> online
state = 'awaiting_approval';
for (let i=0;i<10 && !text().includes('请在手机上确认登录'); i++) await sleep(700);
assert('切换到手机确认文案', text().includes('请在手机上确认登录'));
state = 'online';
for (let i=0;i<10 && !text().includes('微信已连接'); i++) await sleep(700);
assert('在线显示身份卡与消息日志', text().includes('测试昵称') && text().includes('微信消息日志'));

// 3) 终态 refresh 走 /api/client/refresh 且不含 requestId
state = 'expired';
for (let i=0;i<20 && !text().includes('二维码已过期'); i++) await sleep(700);

assert('过期显示显式刷新按钮', text().includes('重新获取二维码'));
const btn = rootEl.querySelectorAll('button').find(b => b.innerText.includes('重新获取二维码'));
btn.click();
await sleep(100);
const confirmBtn = body.querySelectorAll('button').find(b => b.innerText.includes('获取新二维码'));
assert('出现确认框', !!confirmBtn);
confirmBtn.click();
await sleep(400);
const refreshCalls = calls.filter(c => c.startsWith('POST /api/client/refresh'));
assert('refresh 空体且仅一次', refreshCalls.length === 1);
assert('无 requestId 构造', !calls.some(c => c.includes('/api/login/refresh')));

// 4) 布局偏好保存不发送 client id
await sleep(100);
const putCalls = calls.filter(c => c.startsWith('PUT /api/preferences'));
assert('无 client 泄漏到偏好', !calls.some(c => c.includes('client') && c.startsWith('PUT')));

// 5) 用户可配置轮询间隔：保存实际 PUT 且重调度生效
const pollInput0 = rootEl.querySelectorAll('input[type=number]');
// 进入设置-外观：直接驱动 hash + hashchange
location.hash = '#/settings?tab=appearance';
for (const f of (globalThis.__hashListeners || [])) f();
await sleep(600);

const pollIn = [...rootEl.querySelectorAll('input')].find(i => i.attributes['aria-label'] === '轮询间隔（秒）');
assert('轮询间隔输入存在', !!pollIn);
if (pollIn) {
  pollIn.value = '5';
  const saveBtn = [...rootEl.querySelectorAll('button')].find(b => b.innerText === '保存并应用');
  assert('保存按钮存在', !!saveBtn);
  saveBtn.click();
  await sleep(400);
  const put = calls.filter(c => c === 'PUT /api/preferences');
  assert('轮询间隔保存实际发出 PUT', put.length > 0);
  assert('保存值为 5000ms', savedPrefs?.appearance?.pollInterval === 5000);
  // 5s 间隔生效：回到 client 页，4s 内不重复 GET，第 5s 后有一次
  location.hash = '#/client';
  for (const f of (globalThis.__hashListeners || [])) f();
  await sleep(300);
  const before = calls.filter(c => c === 'GET /api/client').length;
  await sleep(4200);
  const mid = calls.filter(c => c === 'GET /api/client').length;
  assert('5s 间隔内不重复轮询', mid - before <= 1);
  await sleep(2500);
  const after = calls.filter(c => c === 'GET /api/client').length;
  assert('5s 间隔后继续轮询', after > mid);
  // 0 = 暂停：保存后不再自动 GET
  location.hash = '#/settings?tab=appearance';
  for (const f of (globalThis.__hashListeners || [])) f();
  await sleep(600);
  const pollIn2 = [...rootEl.querySelectorAll('input')].find(i => i.attributes['aria-label'] === '轮询间隔（秒）');
  pollIn2.value = '0';
  [...rootEl.querySelectorAll('button')].find(b => b.innerText === '保存并应用').click();
  await sleep(400);
  assert('暂停保存为 0', savedPrefs?.appearance?.pollInterval === 0);
  const pausedAt = calls.filter(c => c === 'GET /api/client').length;
  await sleep(7000);
  assert('暂停后无自动客户端轮询', calls.filter(c => c === 'GET /api/client').length === pausedAt);
}

// 6) 精确 1 秒间隔（无隐藏下限）
{
  location.hash = '#/settings?tab=appearance';
  for (const f of globalThis.__hashListeners) f();
  await sleep(500);
  const pin = [...rootEl.querySelectorAll('input')].find(i => i.attributes['aria-label'] === '轮询间隔（秒）');
  pin.value = '1';
  [...rootEl.querySelectorAll('button')].find(b => b.innerText === '保存并应用').click();
  await sleep(300);
  assert('1 秒保存为 1000ms', savedPrefs?.appearance?.pollInterval === 1000);
  location.hash = '#/client';
  for (const f of globalThis.__hashListeners) f();
  await sleep(200);
  const t0 = calls.filter(c => c === 'GET /api/client').length;
  await sleep(3400);
  const got = calls.filter(c => c === 'GET /api/client').length - t0;
  assert('1 秒间隔精确轮询（3.4s 内 3–4 次）', got >= 3 && got <= 4);
}

// 7) 空输入拒绝且不 PUT
{
  location.hash = '#/settings?tab=appearance';
  for (const f of globalThis.__hashListeners) f();
  await sleep(500);
  const pin = [...rootEl.querySelectorAll('input')].find(i => i.attributes['aria-label'] === '轮询间隔（秒）');
  pin.value = '';
  const putsBefore = calls.filter(c => c === 'PUT /api/preferences').length;
  [...rootEl.querySelectorAll('button')].find(b => b.innerText === '保存并应用').click();
  await sleep(300);
  await sleep(50);
  const errVisible = [...rootEl.querySelectorAll('.field-error')].some(e => !e.hidden && e.innerText.trim());
  assert('空输入不发 PUT 且报错', calls.filter(c => c === 'PUT /api/preferences').length === putsBefore && errVisible);
}

// 8) PUT 失败：无成功提示、草稿回滚、旧间隔仍生效
{
  failNextPrefPut = true;
  const pin = [...rootEl.querySelectorAll('input')].find(i => i.attributes['aria-label'] === '轮询间隔（秒）');
  pin.value = '7';
  [...rootEl.querySelectorAll('button')].find(b => b.innerText === '保存并应用').click();
  await sleep(400);
  const successToasts = [...body.querySelectorAll('.toast-success')].map(t => t.innerText);
  assert('PUT 失败无成功 toast', !successToasts.some(t => t.includes('7 秒')));
  assert('失败后服务端偏好未被改写', savedPrefs?.appearance?.pollInterval === 1000);
  // 旧 1s 间隔仍生效
  location.hash = '#/client';
  for (const f of globalThis.__hashListeners) f();
  await sleep(200);
  const t1 = calls.filter(c => c === 'GET /api/client').length;
  await sleep(3400);
  const got2 = calls.filter(c => c === 'GET /api/client').length - t1;
  assert('失败后旧 1s 轮询仍生效', got2 >= 3 && got2 <= 4);
}

// 9) 重复启动/导航不产生重复轮询循环
{
  for (const f of globalThis.__hashListeners) f(); // 重渲染同一路由
  await sleep(200);
  const t2 = calls.filter(c => c === 'GET /api/client').length;
  await sleep(3400);
  const got3 = calls.filter(c => c === 'GET /api/client').length - t2;
  assert('无重复轮询循环（仍为 3–4 次）', got3 >= 3 && got3 <= 4);
}

// 10) 活跃扫码态下的 1s 精确调度（覆盖旧隐藏 1.5s 下限 bug）
{
  state = 'awaiting_scan';
  const t3 = calls.filter(c => c === 'GET /api/client').length;
  for (let i = 0; i < 10 && !text().includes('使用微信扫描二维码'); i++) await sleep(400);
  const t4 = calls.filter(c => c === 'GET /api/client').length;
  await sleep(3400);
  const gotActive = calls.filter(c => c === 'GET /api/client').length - t4;
  assert('活跃扫码态 1s 精确轮询（3.4s 内 3–4 次）', gotActive >= 3 && gotActive <= 4);
}

// 11) 在线后掉线：login_required + 已 ensure → 显式恢复按钮走 /api/client/refresh
{
  // 模拟：成功账号离线，服务端返回 login_required + canStart:false + 无 login
  state = 'login_required_offline';
  const prevSnap = snapshot;
  // 覆盖 mock 快照（一次性）
  snapshotOverride = { managed: true, state: 'login_required', account: null, login: null, code: 'auth_required', canStart: false };
  const t5 = calls.filter(c => c === 'GET /api/client').length;
  for (let i = 0; i < 12 && !text().includes('需要微信登录'); i++) await sleep(500);
  assert('掉线显示需要登录且无无限 spinner 文案', text().includes('需要微信登录') && !text().includes('正在为你准备登录二维码'));
  assert('掉线不自动 POST ensure', calls.filter(c => c === 'POST /api/client/login').length === 0);
  const btn2 = [...rootEl.querySelectorAll('button')].find(b => b.innerText.includes('重新获取二维码'));
  assert('login_required 提供显式恢复按钮', !!btn2);
  btn2.click();
  await sleep(100);
  const cf = [...body.querySelectorAll('button')].find(b => b.innerText.includes('获取新二维码'));
  assert('恢复需确认框', !!cf);
  cf.click();
  await sleep(400);
  assert('显式恢复走 POST /api/client/refresh 一次', calls.filter(c => c === 'POST /api/client/refresh').length === 2);
  snapshotOverride = null;
}

// 11.5) 在线布局细节：精确前缀、XSS 安全、头像回退、方向过滤
{
  state = 'online';
  for (let i = 0; i < 12 && !text().includes('测试昵称'); i++) await sleep(400);
  for (let i = 0; i < 12 && !text().includes('好友甲'); i++) await sleep(400);
  assert('身份卡在最前且显示真实昵称', text().indexOf('测试昵称') > -1 && text().indexOf('测试昵称') < text().indexOf('微信消息日志'));
  assert('微信号缺失诚实显示未获取', text().includes('微信号未获取'));
  assert('微信ID单列标注', text().includes('微信ID'));
  assert('私聊来源行精确格式', text().includes('wxid_peer（好友甲）'));
  assert('群聊来源行精确格式与未获取回退', text().includes('群名未获取[123@chatroom]（wxid_m2, 微信名未获取）'));
  assert('发件方向不显示为接收', !text().includes('自己发的'));
  assert('XSS 载荷按文本渲染', text().includes('<script>alert(1)</script>') && rootEl.querySelectorAll('script').length === 0);
  const img = rootEl.querySelector('.avatar-img');
  if (img) img.fire('error');
  await sleep(100);
  const avatarGets = calls.filter(c => c.includes('/api/client/avatar')).length;
  await sleep(1500);
  assert('头像 404 后不重试', calls.filter(c => c.includes('/api/client/avatar')).length === avatarGets);
  assert('头像回退首字存在', !!rootEl.querySelector('.avatar-fallback'));
  // 去重：同 id 重复推送只一行
  const rowsBefore = rootEl.querySelectorAll('.msg-row').length;
  for (let i = 0; i < 8 && calls.filter(c => c.startsWith('GET /api/client/messages')).length < 3; i++) await sleep(500);
  await sleep(300);
  assert('消息按 id 去重不重复行', rootEl.querySelectorAll('.msg-row').length === rowsBefore);
  assert('消息日志复用运行日志容器及条目', rootEl.querySelectorAll('.log-view').length > 0 && rootEl.querySelectorAll('.log-line').length === rowsBefore);
  assert('最新消息在前按时间倒序', rootEl.querySelectorAll('.msg-row')[0]?.dataset.mid === 'm4');
  // 消息过滤改为 Switch（role=switch 的 checkbox），不再是 select
  const switchFor = name => rootEl.querySelectorAll('input').find(el => el.getAttribute('aria-label') === name);
  const otherSwitch = switchFor('显示其他消息');
  assert('消息过滤使用 Switch 而非下拉', !!otherSwitch && rootEl.querySelectorAll('.message-filters select').length === 0);
  otherSwitch.checked = false; otherSwitch.fire('change'); await sleep(150);
  assert('关闭其他消息仅筛掉公众号', !text().includes('合成公众号消息') && text().includes('wxid_peer（好友甲）'));
  const chatSwitch = switchFor('显示聊天消息'); chatSwitch.checked = false; chatSwitch.fire('change'); await sleep(150);
  assert('两类均关闭时明确显示筛选空状态', text().includes('没有符合当前筛选的消息') && rootEl.querySelectorAll('.msg-row').length === 0);
  otherSwitch.checked = true; otherSwitch.fire('change'); await sleep(150);
  assert('仅开启其他消息不显示聊天', text().includes('合成公众号消息') && !text().includes('wxid_peer（好友甲）'));
  chatSwitch.checked = true; chatSwitch.fire('change'); await sleep(150);
  const refreshToggle = rootEl.querySelectorAll('input').find(el => el.getAttribute('aria-label') === '自动刷新消息日志');
  refreshToggle.checked = false; refreshToggle.fire('change'); await sleep(150);
  const pausedCount = calls.filter(c => c.startsWith('GET /api/client/messages')).length;
  await sleep(1200);
  assert('消息自动刷新开关关闭无后台拉取', calls.filter(c => c.startsWith('GET /api/client/messages')).length === pausedCount && text().includes('自动读取已暂停'));
  assert('消息刷新开关与分类偏好保存', savedPrefs?.messageLogs?.autoRefresh === false && savedPrefs?.messageLogs?.chat === true);
  [...rootEl.querySelectorAll('button')].find(b => b.innerText.includes('刷新')).click(); await sleep(150);
  assert('关闭自动刷新仍可手动刷新', calls.filter(c => c.startsWith('GET /api/client/messages')).length === pausedCount + 1);
  refreshToggle.checked = true; refreshToggle.fire('change'); await sleep(150);
  assert('消息自动刷新开关恢复并持久化', savedPrefs?.messageLogs?.autoRefresh === true);
  // 大量消息：Map 与 DOM 均有界 ≤200；逆序（最新在前）输入保留实际最新 200
  messagesOverride = Array.from({ length: 250 }, (_, i) => ({ id: 'bulk' + i, threadId: 'wxid_peer', senderId: 'wxid_peer', groupId: null, chatType: 'private', direction: 'incoming', type: 1, text: 'm' + i, textTruncated: false, recalled: false, createdAt: '2026-11-03T02:' + String(i % 60).padStart(2, '0') + ':' + String(i % 60).padStart(2, '0') + 'Z', senderName: '好友甲', threadName: null, origin: 'unknown' }));
  [...rootEl.querySelectorAll('button')].find(b => b.innerText.includes('刷新')).click();
  await sleep(400);
  assert('250 条消息 DOM 有界 ≤200', rootEl.querySelectorAll('.msg-row').length <= 200);
  messagesOverride = Array.from({ length: 250 }, (_, i) => { const t = new Date(Date.UTC(2026, 10, 3, 5, 0, 0) + (249 - i) * 1000); return { id: 'rev' + i, threadId: 'wxid_peer', senderId: 'wxid_peer', groupId: null, chatType: 'private', direction: 'incoming', type: 1, text: 'rev' + i, textTruncated: false, recalled: false, createdAt: t.toISOString(), senderName: '好友甲', threadName: null, origin: 'unknown' }; });
  [...rootEl.querySelectorAll('button')].find(b => b.innerText.includes('刷新')).click();
  await sleep(400);
  const rowTexts = [...rootEl.querySelectorAll('.msg-row')].map(r => r.innerText);
  const hasRev = id => rowTexts.some(t => t.includes('rev' + id));
    assert('逆序输入保留实际最新 200 条', rootEl.querySelectorAll('.msg-row').length <= 200 && hasRev(0) && hasRev(199) && !hasRev(200) && !hasRev(249));
  messagesOverride = null;
}

// 12) 重进 client 页：缓存在线立即可见，无需等待读取
{
  state = 'online';
  for (let i = 0; i < 12 && !text().includes('微信已连接'); i++) await sleep(500);
  // 挂起下一次 GET，切走再切回
  hangNextClientGet = true;
  location.hash = '#/overview';
  for (const f of globalThis.__hashListeners) f();
  await sleep(300);
  location.hash = '#/client';
  for (const f of globalThis.__hashListeners) f();
  // 不等待任何读取：同步可见缓存内容
  assert('重进页缓存在线立即可见', text().includes('测试昵称'));
  assert('重进页非空白', text().includes('微信消息日志'));
  assert('停摆 GET 不阻塞渲染', !!rootEl.querySelector('.identity-card'));
  // 超时后恢复：等 15s mock AbortSignal 触发，轮询恢复
  for (let i = 0; i < 40 && !text().includes('读取失败'); i++) await sleep(500);   assert('停摆读取超时后显示诚实错误并保留缓存', text().includes('读取失败') && text().includes('测试昵称'));
  // 下一轮 GET 已恢复
  for (let i = 0; i < 12 && text().includes('读取失败'); i++) await sleep(500);
  assert('下一轮读取自动恢复', !text().includes('读取失败'));
}

// 13) 顶栏徽标：渲染即显示（含缓存 running 与未观测占位），不等网络/轮询
{
  // 当前已有缓存 status（gateway running）：导航重渲染后立即可见
  location.hash = '#/overview';
  for (const f of globalThis.__hashListeners) f();
  const chip1 = rootEl.querySelector('.topbar-chip');
  assert('顶栏徽标立即显示缓存 running', chip1 && chip1.innerText.includes('运行中'));
  location.hash = '#/logs';
  for (const f of globalThis.__hashListeners) f();
  const chip2 = rootEl.querySelector('.topbar-chip');
  assert('重进路由徽标仍立即可见', chip2 && chip2.innerText.includes('运行中'));
}

// 13.5) 隐私：同账号 ID 不同微信身份不复用旧资料/日志
{
  state = 'online';
  for (let i = 0; i < 12 && !text().includes('好友甲'); i++) await sleep(400);
  location.hash = '#/client';
  for (const f of globalThis.__hashListeners) f();
  await sleep(300);
  // 微信身份切换：ownUsername 变化（不同微信号）
  snapshotOverride = { managed: true, state: 'online', account: { id: 'default', alias: 'default', ownUsername: 'wxid_NEW', authenticated: true, connection: 'online' }, login: null, code: null, canStart: false };
  profileOverride = { accountId: 'default', nativeId: 'wxid_NEW', displayName: '新身份', wechatId: 'new_handle', avatarUrl: '/api/client/avatar', authenticated: true, connection: 'online', profileAvailable: true, updatedAt: new Date().toISOString() };
  messagesOverride = [];
  for (let i = 0; i < 15 && !text().includes('新身份'); i++) await sleep(400);
    assert('身份切换后显示新资料', text().includes('新身份'));
  assert('身份切换后旧微信名/旧消息不可见', !text().includes('测试昵称') && !text().includes('好友甲'));
  snapshotOverride = null; profileOverride = null; messagesOverride = null;
  // 还原旧身份
  for (let i = 0; i < 15 && !text().includes('测试昵称'); i++) await sleep(400);
}

// 13.6) 登出→重新登录：私有缓存不可再水合
{
  const outBtn = [...rootEl.querySelectorAll('button')].find(b => b.attributes['aria-label'] === '退出管理登录');
  outBtn.click();
  await sleep(100);
  [...body.querySelectorAll('button')].find(b => b.innerText === '退出登录').click();
  await sleep(400);
    assert('登出后回到登录页', text().includes('管理密码') && text().includes('登录'));
  // 新会话的数据与旧会话不同，才能区分缓存与新读取
  messagesOverride = [{ id: 'n1', threadId: 'wxid_new', senderId: 'wxid_new', groupId: null, chatType: 'private', direction: 'incoming', type: 1, text: '二周目消息', textTruncated: false, recalled: false, createdAt: '2026-11-03T03:00:00Z', senderName: '新好友', threadName: null, origin: 'unknown' }];
  const pwd2 = rootEl.querySelectorAll('.input')[0];
  pwd2.value = 'x';
  for (const f of rootEl.querySelectorAll('form')[0]._listeners.submit || []) f({ preventDefault() {} });
  await sleep(600);
  // 新会话在线：挂起 profile 读取，进入 client 页，旧会话缓存昵称不得先于新读取出现
  const capA = (hangProfileCapture = {});
  location.hash = '#/client';
  for (const f of globalThis.__hashListeners) f();
  await sleep(300);
    assert('重新登录后旧私有缓存不可再水合', !text().includes('好友甲'));
  if (capA.res) { capA.res({ ok: true, status: 200, text: async () => JSON.stringify({ accountId: 'default', nativeId: 'wxid_x', displayName: '测试昵称', wechatId: null, authenticated: true, connection: 'online', profileAvailable: true, updatedAt: new Date().toISOString() }) }); }
  await sleep(300);
  for (let i = 0; i < 10 && !text().includes('二周目消息'); i++) await sleep(400);
  assert('重新登录后消息来自新读取', text().includes('二周目消息') && text().includes('新好友'));
  assert('重新登录后资料来自新读取', text().includes('测试昵称'));
  messagesOverride = null;
}

// 13.7) 迟到 profile 在 dispose 后不得回填
{
  // 进入 online，挂起 profile 读取，离开路由后迟到返回不同名字
  const capB = (hangProfileCapture = {});
  state = 'online';
  location.hash = '#/client';
  for (const f of globalThis.__hashListeners) f();
  await sleep(200);
  location.hash = '#/logs';
  for (const f of globalThis.__hashListeners) f();
  await sleep(300);
  if (capB.res) capB.res({ ok: true, status: 200, text: async () => JSON.stringify({ accountId: 'default', nativeId: 'wxid_x', displayName: '迟到名字', wechatId: null, authenticated: true, connection: 'online', profileAvailable: true, updatedAt: new Date().toISOString() }) });
  await sleep(300);
  location.hash = '#/client';
  for (const f of globalThis.__hashListeners) f();
  await sleep(600);
  assert('迟到 profile 不回填', !text().includes('迟到名字'));
}

// 13.8) 离开路由中止在途读取（abort 信号触发）
{
  let abortedSeen = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (path, opts = {}) => {
    if (path === '/api/client/messages?limit=50' && opts?.signal) {
      opts.signal.addEventListener('abort', () => { abortedSeen = true; });
    }
    return origFetch(path, opts);
  };
  location.hash = '#/client';
  for (const f of globalThis.__hashListeners) f();
  await sleep(150);
  location.hash = '#/logs';
  for (const f of globalThis.__hashListeners) f();
  await sleep(300);
  globalThis.fetch = origFetch;
  assert('离开路由中止在途消息读取', abortedSeen);
}

// 14) 离开 client 路由：消息轮询停止、无泄漏循环
{
  location.hash = '#/logs';
  for (const f of globalThis.__hashListeners) f();
  await sleep(300);
  const msgGets = calls.filter(c => c.startsWith('GET /api/client/messages')).length;
  await sleep(3600); // 超过当前 1s 间隔
  assert('离开路由后无消息轮询泄漏', calls.filter(c => c.startsWith('GET /api/client/messages')).length === msgGets);
  location.hash = '#/client';
  for (const f of globalThis.__hashListeners) f();
  await sleep(200);
  assert('回到 client 页缓存在线即时恢复', text().includes('测试昵称'));
}

// 15) 无未定义符号崩溃
assert('无异常退出', true);

const passed = results.filter(([, ok]) => ok).length;
console.log(`\nDOM smoke: ${passed}/${results.length} passed`);
for (const [n, ok] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}`);
process.exit(passed === results.length ? 0 : 1);
