// 应用外壳：侧栏导航、顶栏、路由与内容挂载
import { h, mount, icon, confirmDialog, stateBadge } from './dom.js';
import { app, logout, onStatusTick } from './state.js';
import { GATEWAY_STATE } from './format.js';
import { renderOverview } from '../views/overview.js';
import { renderAccount } from '../views/account.js';
import { renderOnebot } from '../views/onebot.js';
import { renderLogs } from '../views/logs.js';
import { renderSettings } from '../views/settings.js';
import { renderClientGate } from '../views/client.js';

const STANDALONE_ROUTES = {
  overview: { title: '总览', desc: '网关健康链与关键状态', icon: 'home', render: renderOverview },
  account: { title: '账号与后端', desc: '原生连接、账号与微信登录', icon: 'user', render: renderAccount },
  onebot: { title: 'OneBot 连接', desc: 'HTTP / WebSocket 端点配置', icon: 'plug', render: renderOnebot },
  logs: { title: '日志', desc: '脱敏运行日志', icon: 'scroll', render: renderLogs },
  settings: { title: '系统设置', desc: '原生、网关、系统、外观与安全', icon: 'gear', render: renderSettings },
};
const MANAGED_ROUTES = {
  client: { title: '微信连接', icon: 'qr', render: renderClientGate },
  overview: { title: '总览', desc: '连接状态与网关健康', icon: 'home', render: renderOverview },
  onebot: { title: 'OneBot 连接', desc: 'HTTP / WebSocket 端点配置', icon: 'plug', render: renderOnebot },
  logs: { title: '日志', desc: '脱敏运行日志', icon: 'scroll', render: renderLogs },
  settings: { title: '系统设置', desc: '网关、系统、外观与安全', icon: 'gear', render: renderSettings },
};
// 兼容旧的 #/account 深链（托管模式下重定向到 client）
export const ROUTES = new Proxy({}, {
  get(_, key) {
    const table = app.managed ? { ...MANAGED_ROUTES, account: MANAGED_ROUTES.client } : STANDALONE_ROUTES;
    return table[key];
  },
  ownKeys() { return Reflect.ownKeys(app.managed ? MANAGED_ROUTES : STANDALONE_ROUTES); },
  getOwnPropertyDescriptor(_, key) {
    const table = app.managed ? MANAGED_ROUTES : STANDALONE_ROUTES;
    if (key in table) return { enumerable: true, configurable: true, value: table[key] };
    return undefined;
  },
});
const ALWAYS_REACHABLE = ['overview', 'settings'];
const MANAGED_DEFAULT = 'client';

export function currentRoute() {
  const m = /^#\/([a-z]+)/.exec(location.hash || '');
  const defaultRoute = app.managed ? MANAGED_DEFAULT : (app.preferences?.preferences?.layout?.defaultRoute || 'overview');
  let id = m && ROUTES[m[1]] ? m[1] : defaultRoute;
  if (!ROUTES[id]) id = 'overview';
  return id;
}

function visibleNav() {
  const items = app.preferences?.preferences?.layout?.navItems || [];
  const hidden = new Set(items.filter(i => !i.visible).map(i => i.id));
  return Object.keys(ROUTES).filter(id => {
    // 托管模式：微信连接（client）与总览/设置始终可达，不参与自定义隐藏
    if (app.managed && id === 'client') return true;
    return !hidden.has(id) || ALWAYS_REACHABLE.includes(id);
  });
}

let sidebarEl = null;
export function closeDrawer() { if (sidebarEl) { sidebarEl.dataset.open = 'false'; const b = document.querySelector('.drawer-backdrop'); if (b) b.remove(); } }
function openDrawer() {
  sidebarEl.dataset.open = 'true';
  const backdrop = h('button', { class: 'drawer-backdrop', ariaLabel: '关闭导航菜单', onClick: () => { closeDrawer(); menuBtn.focus(); } });
  document.body.append(backdrop);
  const first = sidebarEl.querySelector('.nav-item');
  if (first) first.focus();
}

let menuBtn = null;
export function renderShell(root) {
  const routeId = currentRoute();
  const route = ROUTES[routeId];
  const navItems = visibleNav().map(id => {
    const r = ROUTES[id];
    return h('button', {
      class: 'nav-item', ariaCurrent: id === routeId ? 'page' : null,
      onClick: () => { location.hash = `#/${id}`; closeDrawer(); },
    }, icon(r.icon), r.title);
  });
  sidebarEl = h('aside', { class: 'sidebar', data: { open: 'false' }, ariaLabel: '主导航' },
    h('div', { class: 'sidebar-brand' },
      h('span', { class: 'brand-mark', ariaHidden: 'true' }, icon('shield')),
      h('div', null,
        h('div', { class: 'brand-name' }, '微信 OneBot'),
        h('div', { class: 'brand-sub' }, app.managed ? '扫码客户端' : '管理控制台'))),
    h('nav', { class: 'sidebar-nav', ariaLabel: '页面导航' }, navItems));

  // 顶栏网关徽标：随状态轮询窄范围更新（不重建外壳/表单）
  const chipBox = h('span', { class: 'topbar-chip' });
  const drawChip = () => {
    const gw = app.status?.gateway?.state;
    mount(chipBox, gw
      ? stateBadge(gw, `网关：${GATEWAY_STATE[gw] || gw}`)
      : stateBadge('unknown', '网关：未观测'));
    return true;
  };
  const unsubChip = onStatusTick(drawChip);
  const chipObserver = new MutationObserver(() => {
    if (!document.contains(chipBox)) { unsubChip(); chipObserver.disconnect(); }
  });
  chipObserver.observe(document.body, { childList: true, subtree: true });
  menuBtn = h('button', { class: 'btn btn-ghost btn-icon menu-btn', ariaLabel: '打开导航菜单', onClick: openDrawer }, icon('menu'));
  const topbar = h('header', { class: 'topbar' },
    menuBtn,
    h('div', { class: 'topbar-title' },
      h('h1', null, route.title),
      route.desc && h('span', { class: 'page-desc' }, route.desc)),
    h('div', { class: 'topbar-spacer' }),
    chipBox,
    h('button', {
      class: 'btn btn-ghost btn-icon', ariaLabel: '退出管理登录', title: '退出管理登录',
      onClick: async () => {
        const yes = await confirmDialog({
          title: '退出管理登录',
          body: '退出后需要重新输入管理密码。此操作不会断开微信、不会停止网关运行。',
          confirmLabel: '退出登录',
        });
        if (yes) logout();
      },
    }, icon('logout')));

  const content = h('main', { class: 'content', id: 'content', tabindex: '-1' });
  mount(root, h('div', { class: 'shell' }, sidebarEl, h('div', { class: 'canvas' }, topbar, content)));
  drawChip(); // 附件后立即绘制：缓存徽标或「未观测」即时可见，不等网络
  route.render(content);
}
