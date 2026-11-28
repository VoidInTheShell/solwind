// 应用状态：会话、偏好应用、轮询调度（不重叠、隐藏暂停、失败保留旧值）
import { api, setCsrf } from './api.js';
import { setTimeFormat } from './format.js';

export const app = {
  initialized: false,
  authenticated: false,
  managed: false,        // 托管客户端模式（后端随镜像内置原生）
  authEpoch: 0,          // 每次认证状态变更递增：私有缓存键的一部分
  route: 'overview',
  status: null,          // GET /api/status（含旧值保留语义）
  statusUpdatedAt: 0,
  statusError: null,
  preferences: null,     // {revision, preferences}
  prefsDraft: null,
  listeners: new Set(),
};

export function onAppChange(fn) { app.listeners.add(fn); }
export function emitApp() { for (const fn of app.listeners) fn(); }

const mediaDark = matchMedia('(prefers-color-scheme: dark)');
const mediaReduce = matchMedia('(prefers-reduced-motion: reduce)');
mediaDark.addEventListener('change', () => applyAppearance());
mediaReduce.addEventListener('change', () => applyAppearance());

const GRADIENTS = new Set(['none', 'aurora', 'dusk', 'moss']);
export function applyAppearance(prefs) {
  const p = prefs || (app.preferences && app.preferences.preferences) || null;
  const rootEl = document.documentElement;
  const ap = (p && p.appearance) || {};
  const mode = ap.mode || 'system';
  const dark = mode === 'dark' || (mode === 'system' && mediaDark.matches);
  rootEl.dataset.theme = dark ? 'dark' : 'light';
  rootEl.style.setProperty('--radius', `${Math.min(24, Math.max(0, ap.radius ?? 12))}px`);
  rootEl.style.setProperty('--ui-scale', String(Math.min(1.2, Math.max(0.9, ap.scale ?? 1))));
  rootEl.dataset.accentCustom = /^#[0-9a-fA-F]{6}$/.test(ap.accent || '') ? ap.accent : '#0e7490';
  rootEl.setAttribute('data-accent', '');
  rootEl.style.setProperty('--accent', rootEl.dataset.accentCustom);
  rootEl.style.setProperty('--accent-soft', colorMix(rootEl.dataset.accentCustom, dark ? 0.22 : 0.13, dark));
  rootEl.dataset.sidebar = ap.sidebarStyle === 'accent' ? 'accent' : ap.sidebarStyle === 'follow' ? 'follow' : 'panel';
  rootEl.dataset.fontSans = ap.fontSans || 'system';
  rootEl.dataset.fontMono = ap.fontMono || 'system';
  rootEl.dataset.highContrast = ap.highContrast ? 'true' : 'false';
  rootEl.dataset.reduceMotion = (ap.reduceMotion || mediaReduce.matches) ? 'true' : 'false';
  rootEl.dataset.disableMotion = ap.disableMotion ? 'true' : 'false';
  const bgType = ap.background && ap.background.type;
  rootEl.dataset.gradient = (bgType === 'gradient' && GRADIENTS.has(ap.background.gradient)) ? ap.background.gradient : 'none';
  if (bgType === 'solid' && /^#[0-9a-fA-F]{6}$/.test(ap.background.color || '')) {
    document.body.style.background = ap.background.color;
  } else {
    document.body.style.background = '';
  }
  document.body.dataset.density = ap.density === 'compact' ? 'compact' : 'cozy';
  rootEl.dataset.logWrap = ((app.preferences?.preferences?.logs?.wrap) ?? true) ? 'true' : 'false';
  setTimeFormat(ap.timeFormat === '12h' ? '12h' : '24h');
}
function colorMix(hex, ratio, dark) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const bg = dark ? 18 : 255;
  const mix = c => Math.round(c * ratio + bg * (1 - ratio));
  return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`;
}

export const DEFAULT_PREFS = {
  appearance: {
    mode: 'system', accent: '#0e7490', sidebarStyle: 'panel', density: 'cozy',
    radius: 12, scale: 1, fontSans: 'system', fontMono: 'system',
    reduceMotion: false, disableMotion: false, highContrast: false,
    background: { type: 'none', color: '#0b1220', gradient: 'aurora' },
    timeFormat: '24h', pollInterval: 3000,
  },
  layout: {
    overviewWidgets: [
      { id: 'status', visible: true }, { id: 'connections', visible: true },
      { id: 'storage', visible: true }, { id: 'system', visible: true },
      { id: 'activity', visible: true }, { id: 'setup', visible: true },
    ],
    navItems: [
      { id: 'overview', visible: true }, { id: 'account', visible: true },
      { id: 'onebot', visible: true }, { id: 'logs', visible: true },
      { id: 'settings', visible: true },
    ],
    defaultRoute: 'overview',
  },
  logs: { levels: ['info', 'warn', 'error'], maxLines: 1000, autoScroll: true, wrap: true },
  messageLogs: { autoRefresh: true, chat: true, other: true },
};
// 深合并服务端偏好到默认结构（防御未知缺省字段）
export function mergePrefs(saved) {
  const out = JSON.parse(JSON.stringify(DEFAULT_PREFS));
  if (!saved || typeof saved !== 'object') return out;
  for (const key of Object.keys(out)) {
    if (saved[key] && typeof saved[key] === 'object') {
      if (Array.isArray(out[key])) continue;
      out[key] = { ...out[key], ...saved[key] };
      if (key === 'appearance' && saved.appearance?.background) {
        out.appearance.background = { ...out.appearance.background, ...saved.appearance.background };
      }
      if (key === 'layout' && saved.layout) {
        for (const listKey of ['overviewWidgets', 'navItems']) {
          if (Array.isArray(saved.layout[listKey])) out.layout[listKey] = saved.layout[listKey];
        }
      }
    }
  }
  return out;
}

export async function loadSession() {
  try {
    const s = await api.get('/api/session');
    app.initialized = !!s.initialized;
    app.authenticated = !!s.authenticated;
    app.managed = !!s.managed;
    if (s.csrfToken) setCsrf(s.csrfToken);
    return s;
  } catch (e) {
    app.sessionLoadError = e;
    return null;
  }
}

export async function loadPreferences() {
  try {
    const p = await api.get('/api/preferences');
    app.preferences = { revision: p.revision, preferences: mergePrefs(p.preferences) };
    applyAppearance();
    return app.preferences;
  } catch {
    app.preferences = { revision: 0, preferences: mergePrefs(null) };
    applyAppearance();
    return app.preferences;
  }
}

// ===== 状态轮询：不重叠、页面隐藏时暂停、失败保留旧值 =====
let pollTimer = null;
let pollInFlight = false;
const pollSubscribers = new Set();
export function onStatusTick(fn) { pollSubscribers.add(fn); return () => pollSubscribers.delete(fn); }
export function notifyStatus() { for (const fn of pollSubscribers) fn(); }

export async function tickStatus() {
  if (pollInFlight || document.hidden) return;
  pollInFlight = true;
  try {
    const s = await api.get('/api/status');
    app.status = s;
    app.statusUpdatedAt = Date.now();
    app.statusError = null;
  } catch (e) {
    app.statusError = e;
    if (e && e.status === 401) {
      app.authenticated = false;
      app.authEpoch++;
      emitApp();
    }
  } finally {
    pollInFlight = false;
    for (const fn of pollSubscribers) fn();
  }
}

// ===== 轮询调度：世代令牌防旧 loop 复活；用户可配置间隔 =====
let pollGen = 0;
let clientGen = 0;
export function pollIntervalMs() {
  const p = app.preferences?.preferences?.appearance?.pollInterval ?? 3000;
  return Math.min(60000, Math.max(0, p));
}

export function startPolling() {
  stopPolling();
  const gen = ++pollGen;
  const loop = async () => {
    if (gen !== pollGen) return;
    await tickStatus();
    if (gen !== pollGen) return;
    const ms = pollIntervalMs();
    if (ms > 0) pollTimer = setTimeout(loop, ms);
  };
  loop();
}
export function stopPolling() { pollGen++; if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } }
// 偏好变更后重调度
export function reschedulePolling() { if (app.pollingStarted) { startPolling(); } if (app.clientPollingStarted) { startClientPolling(); } }

export function logout() {
  return api.post('/api/session/logout', {}).catch(() => {}).finally(() => {
    app.authenticated = false;
    app.authEpoch++;
    app.wasAuthenticated = false; // 主动退出不显示“会话已过期”
    setCsrf(null);
    stopPolling();
    stopClientPolling();
    location.hash = '#/overview';
    emitApp();
  });
}

// ===== 托管客户端状态（GET /api/client 轮询；只有用户显式动作才 POST）=====
export const client = {
  data: null,            // 最近一次 /api/client 快照
  error: null,
  updatedAt: 0,
  ensured: false,        // 已做过一次性 POST /api/client/login（ensure/reuse）
  ensuring: false,
};
const clientSubscribers = new Set();
export function onClientTick(fn) { clientSubscribers.add(fn); return () => clientSubscribers.delete(fn); }
function notifyClient() { for (const fn of clientSubscribers) fn(); }

let clientInFlight = null;
export async function tickClient() {
  if (clientInFlight) return clientInFlight; // GET 去重，避免 load+poll 竞态
  if (document.hidden) return;
  clientInFlight = (async () => {
    try {
      const c = await api.get('/api/client');
      client.data = c;
      client.error = null;
      client.updatedAt = Date.now();
      // 契约允许：认证后进入 setup/login_required 且 canStart 时，一次性 POST ensure
      if (c.managed && !client.ensured && !client.ensuring &&
          (c.state === 'setup' || c.state === 'login_required') && c.canStart) {
        client.ensuring = true;
        client.ensured = true; // 先置位：失败也绝不自动重发，防止循环 POST
        try {
          const c2 = await api.post('/api/client/login', {});
          client.data = c2;
          client.updatedAt = Date.now();
        } catch (e) {
          client.error = e; // 保留可读错误，由页面提供显式重试读取
        }
        client.ensuring = false;
      }
    } catch (e) {
      client.error = e;
      if (e && e.status === 401) {
        app.authenticated = false;
        app.authEpoch++;
        emitApp();
      }
    } finally {
      clientInFlight = null;
      notifyClient();
    }
  })();
  return clientInFlight;
}

let clientTimer = null;
// 客户端轮询间隔：严格使用用户配置值（0 = 暂停；1–60 秒），无隐藏下限
export function startClientPolling() {
  stopClientPolling();
  const gen = ++clientGen;
  const loop = async () => {
    if (gen !== clientGen) return;
    await tickClient();
    if (gen !== clientGen) return;
    if (!app.authenticated || !app.managed) { clientTimer = null; return; }
    const user = pollIntervalMs();
    if (user === 0) { clientTimer = null; return; } // 暂停：仅手动重新读取
    clientTimer = setTimeout(loop, user);
  };
  if (!document.hidden) loop();
}
export function stopClientPolling() { clientGen++; if (clientTimer) { clearTimeout(clientTimer); clientTimer = null; } }
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (app.pollingStarted && !pollTimer && pollIntervalMs() > 0) startPolling();
  if (app.managed && app.authenticated && app.clientPollingStarted && !clientTimer && pollIntervalMs() > 0) startClientPolling();
});
