// 总览：健康链、关键指标、可配置部件（显隐/排序，键盘可达）
import { h, mount, card, icon, badge, stateBadge, notice, skeleton, toast, dl } from '../lib/dom.js';
import { app, onStatusTick, loadPreferences, client, onClientTick, pollIntervalMs, tickStatus, DEFAULT_PREFS } from '../lib/state.js';
import { api, friendlyError } from '../lib/api.js';
import { fmtTime, fmtDuration, fmtBytes, fmtCount, GATEWAY_STATE, CONNECTION_STATE } from '../lib/format.js';

const WIDGET_DEFS = {
  status: { title: '健康链', desc: '连接 → 账号 → 网关 → 下游', essential: true },
  connections: { title: 'OneBot 下游', desc: '已配置网络的运行状态' },
  storage: { title: '存储与映射', desc: '游标与映射计数（映射计数≠聊天总量）' },
  system: { title: '系统资源', desc: '进程运行时间与内存' },
  activity: { title: '事件与发送', desc: '待投递事件与发送意图统计' },
  setup: { title: '接入进度', desc: '首启引导阶段', essential: true },
};
const SETUP_PHASES = [
  ['administrator', '管理员初始化'], ['native', '原生后端连接'], ['account', '账号绑定'],
  ['wechat-login', '微信登录'], ['onebot', 'OneBot 配置'], ['ready', '就绪'],
];
// 首启引导：不可隐藏、由 setup.phase 驱动，提供直达动作与诚实指引
const PHASE_GUIDE = {
  administrator: { icon: 'shield', title: '欢迎使用微信 OneBot 管理台', route: null,
    sub: '管理台账号与微信在线是独立状态。下一步：配置原生后端连接。' },
  native: { icon: 'link', title: '第一步：连接原生后端', route: '#/settings?tab=native', action: '配置原生后端',
    sub: '填写 agent-wechat 原生守护进程的 HTTP 地址与访问令牌（需要 login 权限）。未配置时网关不会启动，也不会产生任何微信操作。',
    steps: ['在系统设置 → 原生后端填写地址与令牌', '保存并应用配置', '回到本页确认健康链“原生后端”变为可达'] },
  account: { icon: 'user', title: '第二步：选择或创建账号', route: '#/account', action: '前往账号管理',
    sub: '原生后端已连接。选择一个已有账号作为网关绑定账号，或显式创建新账号；数据库与账号身份绑定，不匹配会阻塞而不是自动重置。',
    steps: ['在账号与后端查看账号列表', '创建账号或在设置中填写绑定账号 ID', '确认账号出现在健康链中'] },
  'wechat-login': { icon: 'qr', title: '第三步：完成微信登录', route: '#/account', action: '发起微信登录',
    sub: '账号尚未确认在线。发起扫码登录并用微信手机端确认；登录成功以重新核验的“已认证 + 在线”为准，管理台登录不代表微信在线。',
    steps: ['选择登录策略（推荐扫码登录）', '用微信手机端扫码并在手机上确认', '等待状态变为“已确认在线”'] },
  onebot: { icon: 'plug', title: '第四步：配置 OneBot 下游', route: '#/onebot', action: '配置 OneBot 连接',
    sub: '微信已在线。添加至少一个下游端点（HTTP 服务 / 正向 WS / 反向 WS / 事件 POST）并保存应用，网关才会对外提供 OneBot 协议服务。',
    steps: ['在 OneBot 连接页新增端点并设置令牌', '保存并应用', '确认网关状态变为运行中'] },
};

let unsubscribe = null;

export function renderOverview(root) {
  mount(root, h('div', { class: 'stack-lg' }, h('div', { class: 'card' }, h('div', { class: 'card-body' }, skeleton(4)))));
  if (unsubscribe) unsubscribe();
  const draw = () => drawOverview(root);
  unsubscribe = onStatusTick(draw);
  const unsubClient = onClientTick(() => { if (app.managed) draw(); });
  const obs = new MutationObserver(() => {
    if (!document.contains(root)) { if (unsubscribe) { unsubscribe(); unsubscribe = null; } unsubClient(); obs.disconnect(); }
  });
  obs.observe(document.body, { childList: true, subtree: true });
  if (!app.status) {
    import('../lib/state.js').then(m => m.tickStatus());
  } else draw();
}

function widgetOrder() {
  const saved = app.preferences?.preferences?.layout?.overviewWidgets || [];
  const order = saved.filter(w => WIDGET_DEFS[w.id]);
  for (const id of Object.keys(WIDGET_DEFS)) if (!order.find(w => w.id === id)) order.push({ id, visible: true });
  return order;
}

function drawOverview(root) {
  const s = app.status;
  const err = app.statusError;
  const staleNote = err && s
    ? notice('warn', '刷新失败，显示旧值', `上次成功更新 ${fmtTime(app.statusUpdatedAt)}；${friendlyError(err)}`)
    : (!s && err ? notice('danger', '无法读取状态', friendlyError(err)) : null);
  const pausedNote = pollIntervalMs() === 0
    ? notice('info', '自动读取已暂停', null)
    : null;
  const pausedBar = pausedNote && h('div', { class: 'row-between card', style: 'padding:10px 16px' },
    h('span', { class: 'text-small' }, '自动数据刷新已暂停（外观设置可调）；以下为最近一次成功读取。'),
    h('button', { class: 'btn btn-outline btn-sm', onClick: async () => { await tickStatus(); drawOverview(root); } }, '立即刷新'));

  const order = widgetOrder();
  // 关键部件（健康链/接入进度）不可被布局偏好隐藏
  for (const w of order) if (WIDGET_DEFS[w.id]?.essential) w.visible = true;
  const widgets = [];
  for (const w of order) {
    if (!w.visible) continue;
    const def = WIDGET_DEFS[w.id];
    widgets.push(renderWidget(w.id, s, order, root));
  }
  // 编辑控件（上移/下移/显隐），键盘可达
  const editor = card({
    title: '首页部件',
    desc: '调整部件显示与顺序；接入进度与健康链为关键信息，不建议隐藏',
    children: h('div', { class: 'stack' },
      order.map((w, i) => {
        const def = WIDGET_DEFS[w.id];
        return h('div', { class: 'row-between' },
          h('span', null, def.title, def.essential && h('span', { class: 'text-small' }, '（关键）')),
          h('div', { class: 'btn-row' },
            h('button', {
              class: 'btn btn-ghost btn-icon btn-sm', ariaLabel: `上移 ${def.title}`, disabled: i === 0,
              onClick: () => moveWidget(order, i, -1, root),
            }, icon('up')),
            h('button', {
              class: 'btn btn-ghost btn-icon btn-sm', ariaLabel: `下移 ${def.title}`, disabled: i === order.length - 1,
              onClick: () => moveWidget(order, i, 1, root),
            }, icon('down')),
            h('button', {
              class: 'btn btn-outline btn-sm', ariaPressed: String(w.visible),
              ariaLabel: `${w.visible ? '隐藏' : '显示'}部件 ${def.title}`,
              disabled: !!def.essential, title: def.essential ? '关键信息不可隐藏' : null,
              onClick: () => { w.visible = !w.visible; saveWidgets(order, root); },
            }, w.visible ? '隐藏' : '显示')));
      }),
      h('div', null, h('button', {
        class: 'btn btn-ghost btn-sm',
        onClick: async () => {
          const p = app.preferences;
          p.preferences.layout.overviewWidgets = JSON.parse(JSON.stringify(DEFAULT_PREFS.layout.overviewWidgets));
          await savePrefs(p, root);
        },
      }, '恢复默认'))),
  });

  mount(root, h('div', { class: 'stack-lg' },
    pausedBar,
    staleNote,
    s && s.setup?.phase && s.setup.phase !== 'ready' && setupGuideBanner(s),
    s?.gateway?.state === 'blocked' && notice('danger', '网关处于阻塞状态',
      h('span', null, s.gateway.code ? h('code', null, s.gateway.code) : '身份绑定或存储不匹配。不会自动重置数据库，请查看 ', h('a', { href: '#/settings' }, '系统设置'), ' 排查。')),
    h('div', { class: 'grid grid-2' }, widgets),
    editor));
}

async function moveWidget(order, i, delta, root) {
  const [w] = order.splice(i, 1);
  order.splice(i + delta, 0, w);
  await saveWidgets(order, root);
}
async function saveWidgets(order, root) {
  const p = app.preferences;
  p.preferences.layout.overviewWidgets = order.map(w => ({ id: w.id, visible: !!w.visible }));
  await savePrefs(p, root);
}
async function savePrefs(p, root) {
  try {
    const r = await api.put('/api/preferences', { revision: p.revision, preferences: p.preferences });
    p.revision = r.revision;
    toast('success', '部件布局已保存');
  } catch (e) {
    toast('error', friendlyError(e));
    await loadPreferences();
  }
  drawOverview(root);
}

function renderWidget(id, s, order, root) {
  const def = WIDGET_DEFS[id];
  let body;
  if (!s) body = skeleton(3);
  else switch (id) {
    case 'status': body = app.managed ? managedHealthChain(s) : healthChain(s); break;
    case 'connections': body = connectionsSummary(s); break;
    case 'storage': body = storageSummary(s); break;
    case 'system': body = systemSummary(s); break;
    case 'activity': body = activitySummary(s); break;
    case 'setup': body = app.managed ? managedSetupSummary() : setupSummary(s); break;
  }
  return card({ title: def.title, desc: def.desc, children: body });
}

// 托管模式健康链：客户端（扫码）→ 账号 → 网关，不暴露原生后端配置概念
function managedHealthChain(s) {
  const c = client.data;
  const nodes = [];
  const connLabels = {
    unavailable: ['bad', '后端暂不可用'], setup: ['unknown', '准备中'],
    login_required: ['warn', '需要登录'], starting: ['warn', '启动中'],
    awaiting_scan: ['warn', '等待扫码'], awaiting_approval: ['warn', '等待手机确认'],
    authenticating: ['warn', '完成登录中'], online: ['ok', '已连接'],
    expired: ['bad', '二维码过期'], rejected: ['bad', '已被拒绝'], cancelled: ['bad', '已取消'],
    failed: ['bad', '登录失败'], unknown_acceptance: ['unknown', '结果未知'], unsupported: ['unknown', '未知状态'],
  };
  const [dot, label] = c ? (connLabels[c.state] || ['unknown', c.state]) : ['unknown', '未观测'];
  nodes.push({ title: '微信连接', state: dot, sub: label });
  const a = c?.account;
  nodes.push({
    title: '微信账号',
    state: !a ? 'unknown' : a.authenticated ? 'ok' : 'warn',
    sub: !a ? '未就绪' : `${a.alias || a.id}${a.ownUsername ? `（${a.ownUsername}）` : ''} · ${a.authenticated ? '已认证' : '未认证'}`,
  });
  const g = s.gateway || {};
  nodes.push({
    title: 'OneBot 网关',
    state: g.state === 'running' ? 'ok' : g.state === 'error' || g.state === 'blocked' ? 'bad' : 'unknown',
    sub: `${GATEWAY_STATE[g.state] || g.state || '未知'}${g.code ? `（${g.code}）` : ''}`,
  });
  nodes.push({ title: '观测时间', state: 'unknown', sub: fmtTime(s.time) });
  return h('div', { class: 'health-chain' }, nodes.map(nd =>
    h('div', { class: 'health-node' },
      h('span', { class: `health-dot ${nd.state === 'ok' ? 'ok' : nd.state === 'bad' || nd.state === 'warn' ? 'bad' : 'unknown'}`, ariaHidden: 'true' }),
      h('div', { class: 'health-body' },
        h('p', { class: 'h-title' }, nd.title),
        h('p', { class: 'h-sub' }, nd.sub)))));
}

// 托管模式接入进度：扫码 → 确认 → 在线
function managedSetupSummary() {
  const c = client.data;
  const steps = [
    ['scan', '手机扫码', ['awaiting_scan']],
    ['confirm', '手机确认', ['awaiting_approval', 'authenticating']],
    ['online', '连接完成', ['online']],
  ];
  const idx = !c ? -1 : c.state === 'online' ? 3
    : steps.findIndex(([, , states]) => states.includes(c.state));
  return h('div', { class: 'stack' },
    h('ol', { class: 'setup-steps' }, steps.map(([id, label], i) =>
      h('li', { class: `setup-step ${idx > i || idx === 3 ? 'done' : ''} ${idx === i && idx !== 3 ? 'current' : ''}` },
        h('span', { class: 'setup-idx', ariaHidden: 'true' }, idx > i || idx === 3 ? '✓' : String(i + 1)),
        h('div', null, h('p', { style: 'font-weight:600;font-size:0.9rem' }, label))))),
    h('a', { href: '#/client', class: 'text-small' }, '前往微信连接页'));
}

function healthChain(s) {
  const nodes = [];
  nodes.push({ title: '管理服务', state: 'ok', sub: `监听 ${s.system?.listening?.host ?? '—'}:${s.system?.listening?.port ?? '—'}` });
  const n = s.native || {};
  nodes.push({
    title: '原生后端',
    state: !n.configured ? 'unknown' : n.reachable ? 'ok' : 'bad',
    sub: !n.configured ? '尚未配置' : n.reachable ? `API v${n.apiVersion ?? '?'} · ${n.serverId ?? ''}` : `不可达${n.code ? `（${n.code}）` : ''}`,
  });
  const a = n.account;
  nodes.push({
    title: '微信账号',
    state: !a ? 'unknown' : a.authenticated && a.connection === 'online' ? 'ok' : a.authenticated ? 'warn' : 'bad',
    sub: !a ? '未选择账号' : `${a.alias || a.id} · ${a.authenticated ? '已认证' : '未认证'} / ${CONNECTION_STATE[a.connection] || a.connection}`,
  });
  const g = s.gateway || {};
  nodes.push({
    title: 'OneBot 网关',
    state: g.state === 'running' ? 'ok' : g.state === 'error' || g.state === 'blocked' ? 'bad' : 'unknown',
    sub: `${GATEWAY_STATE[g.state] || g.state || '未知'}${g.code ? `（${g.code}）` : ''}`,
  });
  nodes.push({ title: '观测时间', state: 'unknown', sub: fmtTime(s.time) });
  return h('div', { class: 'health-chain' }, nodes.map(nd =>
    h('div', { class: 'health-node' },
      h('span', { class: `health-dot ${nd.state === 'ok' ? 'ok' : nd.state === 'bad' || nd.state === 'warn' ? 'bad' : 'unknown'}`, ariaHidden: 'true' }),
      h('div', { class: 'health-body' },
        h('p', { class: 'h-title' }, nd.title),
        h('p', { class: 'h-sub' }, nd.sub)))));
}

const KIND_LABEL = { httpServers: 'HTTP 服务', httpClients: '事件 POST', wsServers: '正向 WS', wsClients: '反向 WS' };

function connectionsSummary(s) {
  const t = s.gateway?.inspection?.transport;
  if (s.gateway?.state !== 'running' || !t) {
    return h('p', { class: 'text-sub' }, '网关未运行，暂无下游连接观测。已配置的网络端点见 OneBot 连接页。');
  }
  const items = [];
  // 优先：后端按网络返回结构化列表（含名称）
  if (Array.isArray(t.networks) && t.networks.length) {
    for (const net of t.networks) {
      const label = net.name ? `${net.name}` : (net.id || '—');
      const kindLabel = KIND_LABEL[net.kind] || KIND_LABEL[net.type] || net.kind || net.type || '';
      const disabled = net.enabled === false || net.state === 'disabled';
      const listening = !!(net.listening || net.connected);
      items.push(h('div', { class: 'row-between' },
        h('span', null, label, ' ', h('span', { class: 'text-small' }, kindLabel)),
        disabled ? badge('info', '已禁用')
          : listening ? stateBadge('ok', net.connected && !net.listening ? '已连接' : '监听中')
          : net.state === 'running' ? stateBadge('ok', '运行中')
          : net.state ? stateBadge('warn', String(net.state))
          : badge('info', '未采集')));
    }
  } else if (typeof t.listening === 'boolean') {
    // 当前传输形态：共享 HTTP/WS 监听 + 可选反向 WS
    items.push(h('div', { class: 'row-between' },
      h('span', null, 'HTTP / WebSocket 监听 ', h('span', { class: 'text-small' }, '共享端点')),
      stateBadge(t.listening ? 'ok' : 'error', t.listening ? '监听中' : '未在监听')));
    if (t.listening) {
      items.push(h('div', { class: 'row-between' },
        h('span', { class: 'text-small' }, '入站连接'),
        h('span', null, `${t.inboundConnections ?? '—'}（事件通道 ${t.eventConnections ?? '—'}）`)));
    }
    const rs = t.reverseState;
    items.push(h('div', { class: 'row-between' },
      h('span', null, '反向 WebSocket ', h('span', { class: 'text-small' }, '主动外连')),
      rs === 'disabled' ? badge('info', '已禁用')
        : rs === 'open' ? stateBadge('ok', '已连接')
        : rs === 'stopped' ? stateBadge('info', '已停止')
        : rs === 'connecting' ? stateBadge('warn', '连接中')
        : badge('info', '未采集')));
  }
  if (items.length === 0) {
    return h('p', { class: 'text-sub' }, '运行中；下游连接明细未提供结构化观测（未采集 ≠ 故障）。');
  }
  return h('div', { class: 'stack' }, items,
    h('p', { class: 'text-small' }, '逐端点名称与启停明细见 ', h('a', { href: '#/onebot' }, 'OneBot 连接'), '。'));
}

function storageSummary(s) {
  const st = s.gateway?.inspection?.storage;
  if (!st) return h('p', { class: 'text-sub' }, '网关未运行或暂无存储观测。');
  return dl([
    ['事件游标', h('code', null, st.cursor ?? '—')],
    ['待投递事件', fmtCount(st.pendingEvents)],
    ['用户映射', fmtCount(st.mappedUsers)],
    ['群组映射', fmtCount(st.mappedGroups)],
    ['消息映射', fmtCount(st.mappedMessages)],
  ]);
}

function systemSummary(s) {
  const sys = s.system || {};
  return dl([
    ['进程运行时间', fmtDuration(sys.uptimeSeconds)],
    ['常驻内存', fmtBytes(sys.memory?.rss)],
    ['堆使用', fmtBytes(sys.memory?.heapUsed)],
    ['版本', `${sys.version ?? '—'} / Node ${sys.nodeVersion ?? '—'}`],
    ['平台', sys.platform ?? '—'],
    ['需重启生效', sys.restartRequired ? badge('warn', '有配置待重启') : '无'],
  ]);
}

function activitySummary(s) {
  const st = s.gateway?.inspection?.storage;
  if (s.gateway?.state !== 'running') return h('p', { class: 'text-sub' }, '网关未运行，暂无活动观测。');
  return h('div', { class: 'stack' },
    dl([
      ['待投递事件', fmtCount(st?.pendingEvents)],
      ['发送意图', fmtCount(st?.sendIntents)],
    ]),
    st?.sendStates && h('div', { class: 'capability-list' },
      Object.entries(st.sendStates).map(([k, v]) => h('span', { class: 'chip' }, `${k}: ${fmtCount(v)}`))));
}

// 不可隐藏的首启引导横幅：不读布局偏好，始终位于部件之上
function setupGuideBanner(s) {
  if (app.managed) return null; // 托管模式：client 路由即引导，总览不显示配置向导
  const phase = s.setup.phase;
  const guide = PHASE_GUIDE[phase] || PHASE_GUIDE.native;
  const n = s.native || {};
  const facts = [];
  facts.push(['原生后端', !n.configured ? '未配置' : n.reachable ? '可达' : '不可达']);
  facts.push(['微信账号', n.account ? (n.account.authenticated ? '已认证' : '未认证') : '未选择']);
  facts.push(['网关', GATEWAY_STATE[s.gateway?.state] || '未配置']);
  return h('section', { class: 'card setup-guide', ariaLabel: '首次接入引导' },
    h('div', { class: 'card-body stack' },
      h('div', { class: 'row-between' },
        h('div', { class: 'state-line' },
          h('span', { class: 'stage-icon', style: 'width:40px;height:40px;border-radius:10px;display:grid;place-items:center;background:var(--accent-soft);color:var(--accent-strong)' }, icon(guide.icon)),
          h('div', null,
            h('h2', null, guide.title),
            h('p', { class: 'text-sub' }, guide.sub))),
        guide.route && h('a', { class: 'btn btn-primary', href: guide.route }, guide.action)),
      guide.steps && h('ol', { class: 'setup-guide-steps' },
        guide.steps.map((st, i) => h('li', null,
          h('span', { class: 'setup-idx', ariaHidden: 'true' }, String(i + 1)), h('span', null, st)))),
      h('div', { class: 'capability-list', role: 'status' },
        facts.map(([k, v]) => h('span', { class: 'chip' }, `${k}：${v}`))),
      phase === 'wechat-login' && n.account && !n.account.authenticated &&
        notice('info', null, '离线不等于故障：账号可能从未登录或信任已过期。扫码登录由你显式发起，系统不会自动重试或自动重开。')));
}

function setupSummary(s) {
  const phase = s.setup?.phase || 'administrator';
  const idx = SETUP_PHASES.findIndex(p => p[0] === phase);
  return h('ol', { class: 'setup-steps' }, SETUP_PHASES.map(([id, label], i) =>
    h('li', { class: `setup-step ${i < idx || phase === 'ready' ? 'done' : ''} ${i === idx && phase !== 'ready' ? 'current' : ''}` },
      h('span', { class: 'setup-idx', ariaHidden: 'true' }, i < idx || phase === 'ready' ? '✓' : String(i + 1)),
      h('div', null,
        h('p', { class: 'h-title', style: 'font-weight:600;font-size:0.9rem' }, label),
        i === idx && phase !== 'ready' && h('p', { class: 'h-sub text-small' }, `当前阶段${s.setup?.nextAction ? `：${s.setup.nextAction}` : ''}`)))));
}
