// 系统设置：原生/网关/系统配置（保存与应用）+ 外观/布局偏好 + 安全
import { h, mount, card, badge, notice, toast, dl, switchRow, segmented, confirmDialog } from '../lib/dom.js';
import { api, friendlyError } from '../lib/api.js';
import { loadConfig, saveConfig, deepEqual, intIn } from '../lib/config.js';
import { app, applyAppearance, loadPreferences, logout, reschedulePolling, DEFAULT_PREFS } from '../lib/state.js';

// 未保存草稿跟踪：分组链接是 hash 导航，切换会重建整个页面。
// saveRow 每次 render 更新此标记，导航点击据此决定是否先确认，避免静默丢弃用户修改。
let tabDirty = false;

const TABS = [
  ['native', '原生后端', 'standalone'], ['gateway', '网关与存储', 'both'], ['system', '系统', 'both'],
  ['appearance', '外观', 'both'], ['layout', '布局与导航', 'both'], ['security', '安全', 'both'],
];

export function renderSettings(root) {
  // 托管模式：不显示原生后端配置
  const tabs = TABS.filter(t => t[2] === 'both' || (!app.managed && t[2] === 'standalone'));
  const defaultTab = tabs[0][0];
  const rawTab = (new URLSearchParams((location.hash.split('?')[1] || ''))).get('tab');
  // 空串等同于未指定：既不算有效分组，也不该弹"不可用"提示
  const requested = rawTab ? rawTab : null;
  const known = requested !== null && TABS.some(t => t[0] === requested);
  const available = requested !== null && tabs.some(t => t[0] === requested);
  const active = available ? requested : defaultTab;
  // 分组切换是页面导航（hash 驱动、整页重渲染），不是 Tabs。
  // 用真实链接 + nav 语义：可中键新开、可右击复制、地址栏即状态；aria-current 标出当前项。
  const nav = h('nav', { class: 'btn-row', ariaLabel: '设置分组', style: 'flex-wrap:wrap' },
    tabs.map(([id, label]) => h('a', {
      class: 'btn btn-sm ' + (id === active ? 'btn-primary' : 'btn-outline'),
      href: `#/settings?tab=${id}`,
      ariaCurrent: id === active ? 'page' : null,
      onClick: async e => {
        // 正在编辑的分组有未保存修改时，先确认再导航（否则整页重建会丢弃草稿）
        if (id === active || !tabDirty) return;
        e.preventDefault();
        const yes = await confirmDialog({
          title: '放弃未保存的修改？',
          body: '当前分组有未保存的修改，切换分组将丢弃这些修改。',
          confirmLabel: '放弃并切换',
          danger: true,
        });
        if (yes) { tabDirty = false; location.hash = `#/settings?tab=${id}`; }
      },
    }, label)));
  const panel = h('section', { class: 'stack-lg', ariaLabel: '设置内容' });
  // 只有"明确请求了某个不存在的分组"才提示；未指定 tab 或空串不提示
  const unavailable = requested !== null && !available
    ? notice('warn', known ? '该设置分组在当前模式下不可用' : '没有这个设置分组',
      known
        ? `当前模式不提供「${(TABS.find(t => t[0] === requested) || [])[1]}」分组，已显示默认分组。`
        : `「${requested}」不是有效的设置分组，已显示默认分组。`)
    : null;
  tabDirty = false; // 每次进入分组重新计脏
  mount(root, h('div', { class: 'stack-lg' }, nav, unavailable, panel));
  const renderers = {
    native: renderNativeTab, gateway: renderGatewayTab, system: renderSystemTab,
    appearance: renderAppearanceTab, layout: renderLayoutTab, security: renderSecurityTab,
  };
  renderers[active](panel);
}

// ===== 通用配置分组编辑 =====
function configTabShell(panel, build) {
  mount(panel, h('div', { class: 'card' }, h('div', { class: 'card-body' }, h('p', { class: 'text-sub' }, '正在读取配置…'))));
  loadConfig(true).then(cfg => build(panel, cfg)).catch(e => {
    mount(panel, h('div', { class: 'card' }, h('div', { class: 'card-body' }, notice('danger', '配置读取失败', friendlyError(e)))));
  });
}

function numInput({ label, hint, value, min, max, disabled, onValid }) {
  const err = h('p', { class: 'field-error', hidden: true });
  const id = `n-${Math.random().toString(36).slice(2, 8)}`;
  const inp = h('input', {
    class: 'input', type: 'number', id, value: String(value ?? ''), min: String(min), max: String(max), disabled,
    onInput: e => {
      const v = intIn(e.target.value, min, max);
      if (v === null) { err.hidden = false; err.textContent = `需为 ${min}–${max} 的整数`; inp.setAttribute('aria-invalid', 'true'); }
      else { err.hidden = true; inp.removeAttribute('aria-invalid'); onValid(v); }
    },
  });
  return h('div', { class: 'field' },
    h('label', { class: 'field-label', htmlFor: id }, label), inp,
    hint && h('p', { class: 'field-hint' }, hint), err);
}
function textInput({ label, hint, value, type = 'text', disabled, placeholder, onInput }) {
  const id = `t-${Math.random().toString(36).slice(2, 8)}`;
  const inp = h('input', {
    class: 'input', type, id, value: value ?? '', placeholder: placeholder || '', disabled,
    onInput: e => onInput(e.target.value),
  });
  return h('div', { class: 'field' },
    h('label', { class: 'field-label', htmlFor: id }, label), inp,
    hint && h('p', { class: 'field-hint' }, hint));
}

function secretStateBadges(secretState, prefix) {
  const entries = Object.entries(secretState || {}).filter(([k]) => k.startsWith(prefix));
  if (!entries.length) return null;
  return h('div', { class: 'capability-list' }, entries.map(([k, v]) =>
    h('span', { class: 'chip' }, `${k.replace(prefix, '')}：${v.configured ? '已配置' : '未配置'}${v.source ? `（${v.source}）` : ''}${v.fallback ? '（回退）' : ''}`)));
}

function saveRow({ draft, cfgData, root, renderSelf, dirtyCheck }) {
  const bar = h('div', { class: 'save-bar' });
  const render = () => {
    const dirty = dirtyCheck();
    tabDirty = dirty;
    mount(bar,
      h('span', { class: 'text-small' }, dirty ? '有未保存修改' : '与已保存配置一致'),
      h('span', { style: 'flex:1' }),
      h('button', {
        class: 'btn btn-outline btn-sm',
        onClick: async e => {
          e.target.disabled = true;
          try {
            const r = await saveConfig({ revision: cfgData.revision, config: draft, apply: false });
            toast('success', '已保存（未应用）');
            cfgData = await loadConfig(true);
            renderSelf(root, cfgData);
          } catch (err) { handleSaveError(err, root, renderSelf); e.target.disabled = false; }
        },
      }, '保存'),
      h('button', {
        class: 'btn btn-primary btn-sm',
        onClick: async e => {
          e.target.disabled = true;
          try {
            const r = await saveConfig({ revision: cfgData.revision, config: draft, apply: true });
            if (r.errors && r.errors.length) toast('error', `保存成功但应用出错：${r.errors[0].message || r.errors[0].code}`);
            else toast(r.applied ? 'success' : 'error', r.applied ? '已保存并应用' : '已保存但未能应用');
            cfgData = await loadConfig(true);
            renderSelf(root, cfgData);
          } catch (err) { handleSaveError(err, root, renderSelf); e.target.disabled = false; }
        },
      }, '保存并应用'));
  };
  async function handleSaveError(err, root, renderSelf) {
    if (err.status === 409) {
      toast('error', '配置已被其他会话修改，已刷新为最新版本');
      renderSelf(root, await loadConfig(true));
    } else toast('error', friendlyError(err));
  }
  render();
  return { bar, render };
}

// ===== 原生后端 =====
function renderNativeTab(panel, cfg) {
  if (!cfg) return configTabShell(panel, renderNativeTab);
  const draft = JSON.parse(JSON.stringify(cfg.config));
  const locked = new Set(cfg.lockedFields || []);
  const dirty = () => !deepEqual(draft.native, cfg.config.native);
  const { bar, render } = saveRow({ draft, cfgData: cfg, root: panel, renderSelf: renderNativeTab, dirtyCheck: dirty });

  const urlInput = textInput({
    label: '原生 HTTP 地址', value: draft.native.url, disabled: locked.has('native.url'),
    hint: '仅允许回环 http(s)；远程必须 https，不允许凭据/查询/片段，禁止重定向',
    onInput: v => { draft.native.url = v; render(); },
  });
  const tokenInput = textInput({
    label: '原生访问令牌（留空保留现有值）', value: '', type: 'password', disabled: locked.has('native.token'),
    hint: '需要 login 权限（或账号级 admin/owner）；只读或仅发送权限无法执行登录。服务端不回显令牌。',
    onInput: v => { draft.native.token = v; render(); },
  });
  const accountInput = textInput({
    label: '绑定账号 ID', value: draft.native.accountId, disabled: locked.has('native.accountId'),
    hint: '原生注册表中的规范账号 ID；数据库与账号身份绑定，变更不匹配的数据库会进入阻塞状态而非自动重置。',
    onInput: v => { draft.native.accountId = v; render(); },
  });

  mount(panel, h('div', { class: 'stack-lg' },
    card({
      title: '原生后端', desc: 'agent-wechat 原生守护进程连接',
      children: h('div', { class: 'stack' },
        secretStateBadges(cfg.secretState, 'native.'),
        locked.size > 0 && h('p', null, h('span', { class: 'locked-note' }, '部分字段已锁定，无法在界面修改')),
        urlInput, tokenInput, accountInput,
        h('div', { class: 'field-cols' },
          numInput({ label: '请求超时（毫秒）', value: draft.native.requestTimeoutMs, min: 1, max: 120000, onValid: v => { draft.native.requestTimeoutMs = v; render(); } }),
          numInput({ label: '发送超时（毫秒）', value: draft.native.sendTimeoutMs, min: 1, max: 120000, onValid: v => { draft.native.sendTimeoutMs = v; render(); } })),
        h('fieldset', { class: 'group' },
          h('legend', null, '登录参数'),
          h('div', { class: 'field-cols' },
            numInput({ label: '登录超时（秒）', value: draft.native.login.timeoutSeconds, min: 30, max: 900, hint: '界面默认 180 秒', onValid: v => { draft.native.login.timeoutSeconds = v; render(); } }),
            numInput({ label: '二维码自动刷新上限', value: draft.native.login.maxRefreshes, min: 0, max: 3, hint: '0–3；3 次刷新最多产生 4 代二维码', onValid: v => { draft.native.login.maxRefreshes = v; render(); } })),
          textInput({
            label: '设备名称', value: draft.native.login.computerName,
            hint: '显示在微信已登录设备列表中的名称（1–100 UTF-8 字节）',
            onInput: v => { draft.native.login.computerName = v; render(); },
          }),
          (() => {
            const id = 'qr-mode';
            return h('div', { class: 'field' },
              h('label', { class: 'field-label', htmlFor: id }, '二维码刷新模式'),
              h('select', {
                class: 'input', id,
                onChange: e => { draft.native.login.qrRefreshMode = e.target.value; render(); },
              },
                h('option', { value: 'auto', selected: draft.native.login.qrRefreshMode === 'auto' }, 'auto · 过期自动刷新（扫描前）'),
                h('option', { value: 'manual', selected: draft.native.login.qrRefreshMode === 'manual' }, 'manual · 过期即终止，需手动刷新')),
              h('p', { class: 'field-hint' }, '已扫描的挑战永远不会被替换'));
          })())),
    }),
    card({
      title: '修订与生效',
      children: dl([
        ['已保存修订', cfg.revision],
        ['生效修订', cfg.effectiveRevision],
        ['需重启', cfg.restartRequired ? badge('warn', '是') : '否'],
      ]),
    }),
    bar));
}

// ===== 网关与存储 =====
function renderGatewayTab(panel, cfg) {
  if (!cfg) return configTabShell(panel, renderGatewayTab);
  const draft = JSON.parse(JSON.stringify(cfg.config));
  const locked = new Set(cfg.lockedFields || []);
  const dirty = () => !deepEqual(draft.gateway, cfg.config.gateway);
  const { bar, render } = saveRow({ draft, cfgData: cfg, root: panel, renderSelf: renderGatewayTab, dirtyCheck: dirty });
  const cursorWarn = h('div');

  mount(panel, h('div', { class: 'stack-lg' },
    card({
      title: '网关运行', desc: '启动策略与持久化',
      children: h('div', { class: 'stack' },
        locked.size > 0 && h('p', null, h('span', { class: 'locked-note' }, '部分字段已锁定')),
        switchRow({
          label: '自动启动网关', hint: '管理服务启动后自动按生效配置启动 OneBot 网关',
          checked: draft.gateway.autoStart, disabled: locked.has('gateway.autoStart'),
          onChange: v => { draft.gateway.autoStart = v; render(); },
        }),
        textInput({
          label: '数据库路径', value: draft.gateway.databasePath, disabled: locked.has('gateway.databasePath'),
          hint: '必须位于管理数据目录内；登录后才能看到解析后的实际路径。绝不会自动删除或换绑旧数据库。',
          onInput: v => { draft.gateway.databasePath = v; render(); },
        }),
        h('div', { class: 'field-cols' },
          numInput({ label: '最大待投递事件', value: draft.gateway.maxPending, min: 1, max: 100000, onValid: v => { draft.gateway.maxPending = v; render(); } }),
          numInput({ label: '状态心跳（毫秒）', value: draft.gateway.statusIntervalMs, min: 1000, max: 120000, onValid: v => { draft.gateway.statusIntervalMs = v; render(); } })),
        textInput({
          label: '初始游标（仅首次引导）', value: draft.gateway.initialCursor ?? '', disabled: locked.has('gateway.initialCursor'),
          hint: '十进制字符串；仅在全新数据库首次启动时生效，已有游标绝不会被重置。非零值会跳过历史事件。',
          onInput: v => {
            draft.gateway.initialCursor = v === '' ? null : v;
            mount(cursorWarn, v && v !== '0'
              ? notice('warn', '非零初始游标警告', '将从该位置开始接收事件，之前的原生事件不会被补发。此设置仅对空数据库生效一次。')
              : null);
            render();
          },
        }),
        cursorWarn),
    }),
    bar));
}

// ===== 系统 =====
function renderSystemTab(panel, cfg) {
  if (!cfg) return configTabShell(panel, renderSystemTab);
  const draft = JSON.parse(JSON.stringify(cfg.config));
  const locked = new Set(cfg.lockedFields || []);
  const dirty = () => !deepEqual(draft.system, cfg.config.system);
  const { bar, render } = saveRow({ draft, cfgData: cfg, root: panel, renderSelf: renderSystemTab, dirtyCheck: dirty });

  mount(panel, h('div', { class: 'stack-lg' },
    notice('info', null, '管理监听地址的修改在下次进程启动时生效；当前实际监听地址以总览/状态为准，二者分别报告。'),
    card({
      title: '管理服务', desc: '管理界面监听与日志',
      children: h('div', { class: 'stack' },
        locked.size > 0 && h('p', null, h('span', { class: 'locked-note' }, '部分字段已锁定')),
        h('div', { class: 'field-cols' },
          textInput({ label: '监听地址', value: draft.system.host, disabled: locked.has('system.host'), hint: '默认 127.0.0.1', onInput: v => { draft.system.host = v; render(); } }),
          numInput({ label: '监听端口', value: draft.system.port, min: 1, max: 65535, disabled: locked.has('system.port'), onValid: v => { draft.system.port = v; render(); } })),
        h('div', { class: 'field-cols' },
          (() => {
            const id = 'log-level';
            return h('div', { class: 'field' },
              h('label', { class: 'field-label', htmlFor: id }, '日志级别'),
              h('select', { class: 'input', id, onChange: e => { draft.system.logLevel = e.target.value; render(); } },
                ['debug', 'info', 'warn', 'error'].map(l => h('option', { value: l, selected: l === draft.system.logLevel }, l))));
          })(),
          numInput({ label: '日志保留条数', value: draft.system.logMaxEntries, min: 10, max: 100000, onValid: v => { draft.system.logMaxEntries = v; render(); } }))),
    }),
    bar));
}

// ===== 外观 =====
const ACCENTS = ['#0e7490', '#0f766e', '#1d5fd0', '#7c5cd6', '#c2410c', '#b42318', '#157a4c'];
function renderAppearanceTab(panel) {
  const p = app.preferences;
  const prefs = p.preferences.appearance;
  const save = async () => {
    applyAppearance();
    try {
      const r = await api.put('/api/preferences', { revision: p.revision, preferences: p.preferences });
      p.revision = r.revision;
      return true;
    } catch (e) {
      toast('error', `偏好保存失败：${friendlyError(e)}`);
      await loadPreferences();
      renderAppearanceTab(panel);
      return false;
    }
  };
  // 轮询间隔：手动输入秒数（1–60），0 = 暂停自动读取；保存后立即重调度
  const pollErr = h('p', { class: 'field-error', hidden: true, role: 'alert' });
  const pollInput = h('input', {
    class: 'input', type: 'number', min: '0', max: '60', step: '1',
    value: String(Math.round(prefs.pollInterval / 1000)),
    ariaLabel: '轮询间隔（秒）', style: 'width:110px',
  });
  const pollSaveBtn = h('button', {
    class: 'btn btn-primary btn-sm',
    onClick: async () => {
      const raw = pollInput.value.trim();
      const v = raw === '' ? NaN : Number(raw);
      if (!Number.isInteger(v) || v < 0 || v > 60) {
        pollErr.hidden = false;
        pollErr.textContent = raw === '' ? '请输入秒数（0–60）' : '请输入 0–60 的整数秒';
        pollInput.setAttribute('aria-invalid', 'true');
        return;
      }
      pollErr.hidden = true;
      pollInput.removeAttribute('aria-invalid');
      const prev = prefs.pollInterval;
      prefs.pollInterval = v * 1000;
      pollSaveBtn.disabled = true;
      const ok = await save();
      pollSaveBtn.disabled = false;
      if (!ok) {
        prefs.pollInterval = prev; // 回滚草稿，保持旧生效间隔
        reschedulePolling();
        return;
      }
      reschedulePolling();
      toast('success', v === 0 ? '自动读取已暂停（各页仍可手动重新读取）' : `轮询间隔已设为 ${v} 秒并即时生效`);
    },
  }, '保存并应用');
  const pollControl = h('div', null,
    h('div', { class: 'input-row' }, pollInput, h('span', { class: 'text-small' }, '秒'), pollSaveBtn),
    pollErr);

  const bgType = segmented({
    ariaLabel: '背景类型', value: prefs.background.type,
    options: [{ value: 'none', label: '无' }, { value: 'solid', label: '纯色' }, { value: 'gradient', label: '渐变' }],
    onChange: v => { prefs.background.type = v; save(); renderAppearanceTab(panel); },
  });
  mount(panel, h('div', { class: 'stack-lg' },
    card({
      title: '外观', desc: '即时生效并保存到服务端；只影响此管理台的显示',
      children: h('div', null,
        prefRow('主题模式', '浅色 / 深色 / 跟随系统', segmented({
          ariaLabel: '主题模式', value: prefs.mode,
          options: [{ value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }, { value: 'system', label: '跟随系统' }],
          onChange: v => { prefs.mode = v; save(); },
        })),
        prefRow('强调色', '预设配色', h('div', { class: 'swatch-row', role: 'group', ariaLabel: '强调色' },
          ACCENTS.map(c => h('button', {
            class: 'swatch', style: `background:${c}`, ariaLabel: `强调色 ${c}`, ariaPressed: String(prefs.accent === c),
            onClick: () => { prefs.accent = c; save(); renderAppearanceTab(panel); },
          })))),
        prefRow('侧栏样式', '面板 / 跟随画布 / 强调色', segmented({
          ariaLabel: '侧栏样式', value: prefs.sidebarStyle,
          options: [{ value: 'panel', label: '面板' }, { value: 'follow', label: '跟随' }, { value: 'accent', label: '强调' }],
          onChange: v => { prefs.sidebarStyle = v; save(); },
        })),
        prefRow('密度', '舒适 / 紧凑', segmented({
          ariaLabel: '密度', value: prefs.density,
          options: [{ value: 'cozy', label: '舒适' }, { value: 'compact', label: '紧凑' }],
          onChange: v => { prefs.density = v; save(); },
        })),
        prefRow('圆角', '0 – 24 像素', rangeControl(prefs.radius, 0, 24, 1, v => { prefs.radius = v; save(); }, `${prefs.radius}px`, '圆角')),
        prefRow('界面缩放', '90% – 120%', rangeControl(prefs.scale, 0.9, 1.2, 0.05, v => { prefs.scale = v; save(); }, `${Math.round(prefs.scale * 100)}%`, '界面缩放')),
        prefRow('正文字体', '系统 / Inter / 衬线', segmented({
          ariaLabel: '正文字体', value: prefs.fontSans,
          options: [{ value: 'system', label: '系统默认' }, { value: 'inter', label: 'Inter 栈' }, { value: 'serif', label: '衬线栈' }],
          onChange: v => { prefs.fontSans = v; save(); },
        })),
        prefRow('等宽字体', '用于日志与标识符', segmented({
          ariaLabel: '等宽字体', value: prefs.fontMono,
          options: [{ value: 'system', label: '系统等宽' }, { value: 'mono', label: 'Plex 栈' }],
          onChange: v => { prefs.fontMono = v; save(); },
        })),
        prefRow('背景', '有限预设的渐变', h('div', { class: 'stack' }, bgType,
          prefs.background.type === 'solid' && h('input', {
            class: 'input', type: 'color', value: prefs.background.color, ariaLabel: '背景颜色',
            onChange: e => { prefs.background.color = e.target.value; save(); },
          }),
          prefs.background.type === 'gradient' && segmented({
            ariaLabel: '渐变预设', value: prefs.background.gradient,
            options: [{ value: 'aurora', label: '极光' }, { value: 'dusk', label: '暮色' }, { value: 'moss', label: '苔原' }],
            onChange: v => { prefs.background.gradient = v; save(); },
          }))),
        prefRow('时间格式', '24 小时 / 12 小时', segmented({
          ariaLabel: '时间格式', value: prefs.timeFormat,
          options: [{ value: '24h', label: '24 小时' }, { value: '12h', label: '12 小时' }],
          onChange: v => { prefs.timeFormat = v; save(); },
        })),
        prefRow('轮询间隔', '界面数据刷新频率，同时作用于微信连接与总览；0 = 暂停自动读取（不影响网关消息接入，各页可手动重新读取）',
          pollControl)),
    }),
    card({
      title: '动效与可访问性', desc: '始终同时遵循操作系统的“减少动态效果”设置',
      children: h('div', null,
        switchRow({ label: '减少动效', hint: '将过渡动画压到最小', checked: prefs.reduceMotion, onChange: v => { prefs.reduceMotion = v; save(); } }),
        switchRow({ label: '关闭装饰动效', hint: '移除全部非必要动画（保留可读的状态指示）', checked: prefs.disableMotion, onChange: v => { prefs.disableMotion = v; save(); } }),
        switchRow({ label: '高对比', hint: '加强边框与次要文字对比', checked: prefs.highContrast, onChange: v => { prefs.highContrast = v; save(); } })),
    }),
    card({
      title: '重置',
      children: h('button', {
        class: 'btn btn-outline btn-sm',
        onClick: async e => {
          const yes = await confirmDialog({ title: '恢复默认外观', body: '将恢复外观、布局与日志偏好的默认值。不影响网关配置、数据库或任何历史数据。', confirmLabel: '恢复默认' });
          if (!yes) return;
          const btn = e.target;
          btn.disabled = true;
          p.preferences = JSON.parse(JSON.stringify(DEFAULT_PREFS));
          const ok = await save();
          btn.disabled = false;
          if (!ok) return; // 失败已由 save() 报错并还原，不误报成功
          applyAppearance();
          reschedulePolling();
          renderAppearanceTab(panel);
          toast('success', '已恢复默认偏好');
        },
      }, '恢复默认偏好'),
    })));
}
function prefRow(label, hint, control) {
  return h('div', { class: 'pref-row' },
    h('div', { class: 'pref-text' },
      h('p', { class: 'pref-label' }, label),
      h('p', { class: 'pref-hint' }, hint)),
    h('div', { class: 'pref-control' }, control));
}
function rangeControl(value, min, max, step, onChange, labelText, ariaLabel) {
  // 数值读数不是标签：滑块必须有可访问名称，读数用 aria-valuetext 暴露
  const out = h('span', { class: 'text-small', 'aria-hidden': 'true' }, labelText);
  return h('div', { class: 'input-row' },
    h('input', {
      type: 'range', min: String(min), max: String(max), step: String(step), value: String(value),
      ariaLabel: ariaLabel || undefined, 'aria-valuetext': labelText,
      style: 'width:150px; accent-color: var(--accent);',
      onChange: e => {
        onChange(Number(e.target.value));
        out.textContent = labelOf(e.target.value);
        e.target.setAttribute('aria-valuetext', out.textContent);
      },
    }), out);
  function labelOf(v) {
    if (max <= 1.2) return `${Math.round(Number(v) * 100)}%`;
    return `${v}px`;
  }
}

// ===== 布局与导航 =====
function renderLayoutTab(panel) {
  const p = app.preferences;
  const layout = p.preferences.layout;
  const save = async () => {
    try {
      const r = await api.put('/api/preferences', { revision: p.revision, preferences: p.preferences });
      p.revision = r.revision;
      toast('success', '布局偏好已保存');
    } catch (e) { toast('error', friendlyError(e)); await loadPreferences(); }
    renderLayoutTab(panel);
  };
  const NAV_LABELS = app.managed
    ? { client: '微信连接', overview: '总览', onebot: 'OneBot 连接', logs: '日志', settings: '系统设置' }
    : { overview: '总览', account: '账号与后端', onebot: 'OneBot 连接', logs: '日志', settings: '系统设置' };
  const FIXED = new Set(app.managed ? ['client', 'overview', 'settings'] : ['overview', 'settings']);
  // 虚拟路由映射：UI 的 client 持久化为服务端既有 account id（后端 schema 不新增 client）
  const toStorage = id => (app.managed && id === 'client') ? 'account' : id;
  const fromStorage = id => (app.managed && id === 'account') ? 'client' : id;
  const storedVisible = id => {
    const found = layout.navItems.find(n => n.id === toStorage(id));
    return found ? !!found.visible : true;
  };
  const navList = app.managed
    ? Object.keys(NAV_LABELS).map(id => ({ id, visible: FIXED.has(id) ? true : storedVisible(id) }))
    : layout.navItems;
  mount(panel, h('div', { class: 'stack-lg' },
    card({
      title: '导航项目', desc: '总览与系统设置始终可达，不可隐藏',
      children: h('div', { class: 'stack' },
        navList.map(item => h('div', { class: 'row-between' },
          h('span', null, NAV_LABELS[item.id] || item.id, FIXED.has(item.id) && h('span', { class: 'text-small' }, '（固定可达）')),
          h('button', {
            class: 'btn btn-outline btn-sm', disabled: FIXED.has(item.id),
            ariaPressed: String(item.visible),
            ariaLabel: `${item.visible ? '隐藏' : '显示'}${NAV_LABELS[item.id] || item.id}导航`,
            onClick: () => {
              item.visible = !item.visible;
              const sid = toStorage(item.id);
              const found = layout.navItems.find(n => n.id === sid);
              if (found) found.visible = item.visible;
              else layout.navItems.push({ id: sid, visible: item.visible });
              save();
            },
          }, item.visible ? '显示中' : '已隐藏')))),
    }),
    card({
      title: '默认页面',
      children: (() => {
        const id = 'def-route';
        return h('div', { class: 'field' },
          h('label', { class: 'field-label', htmlFor: id }, '登录后默认打开的页面'),
          h('select', { class: 'input', id, onChange: e => { layout.defaultRoute = toStorage(e.target.value); save(); } },
            Object.entries(NAV_LABELS).map(([k, v]) => h('option', { value: k, selected: k === fromStorage(layout.defaultRoute) }, v))));
      })(),
    }),
    notice('info', null, '首页部件显隐与排序在总览页底部编辑。')));
}

// ===== 安全 =====
function renderSecurityTab(panel) {
  const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' });
  const n1 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
  const n2 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
  const err = h('div');
  mount(panel, h('div', { class: 'stack-lg' },
    card({
      title: '修改管理密码', desc: '修改成功后所有会话（包括当前）将被撤销',
      children: h('form', {
        class: 'stack',
        onSubmit: async e => {
          e.preventDefault();
          mount(err);
          if (n1.value.length < 12) { mount(err, h('p', { class: 'field-error', role: 'alert' }, '新密码至少需要 12 个字符')); return; }
          if (n1.value !== n2.value) { mount(err, h('p', { class: 'field-error', role: 'alert' }, '两次输入的新密码不一致')); return; }
          try {
            await api.post('/api/session/password', { currentPassword: cur.value, newPassword: n1.value });
            toast('success', '密码已修改，请重新登录');
            app.authenticated = false;
            app.authEpoch++;
            logout();
          } catch (e2) {
            mount(err, notice('danger', '修改失败', friendlyError(e2)));
          }
        },
      },
        field3('当前密码', cur), field3('新密码（至少 12 字符）', n1), field3('确认新密码', n2), err,
        h('div', null, h('button', { class: 'btn btn-primary', type: 'submit' }, '修改密码'))),
    }),
    card({
      title: '会话与凭据',
      children: dl([
        ['密钥读取', '所有配置读取均脱敏为空；留空即保留'],
        ['登录节流', '连续失败将触发限流'],
      ]),
    })));
}
function field3(label, inputEl) {
  const id = `s-${Math.random().toString(36).slice(2, 8)}`;
  inputEl.id = id;
  return h('div', { class: 'field' }, h('label', { class: 'field-label', htmlFor: id }, label), inputEl);
}
