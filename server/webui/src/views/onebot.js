// OneBot 网络配置：四类端点的增删改、校验、保存与应用（乐观并发 + 密钥保留语义）
import { h, mount, card, icon, badge, notice, toast, confirmDialog } from '../lib/dom.js';
import { loadConfig, saveConfig, applyConfig, deepEqual, intIn } from '../lib/config.js';
import { friendlyError } from '../lib/api.js';
import { app } from '../lib/state.js';
import { uuid } from '../lib/format.js';
import { messageFilterControls } from '../lib/message-filter.js';

const KINDS = [
  { key: 'httpServers', label: 'HTTP 服务', desc: '对外提供 OneBot HTTP 动作，可选内嵌 WebSocket' },
  { key: 'httpClients', label: 'HTTP 事件 POST', desc: '向接收方 POST 事件（HMAC-SHA1 签名；成功仅表示接收方接受）' },
  { key: 'wsServers', label: '正向 WebSocket', desc: '对外提供 WS（角色：Universal / Api / Event）' },
  { key: 'wsClients', label: '反向 WebSocket', desc: '主动连接下游 WS 服务；重连不重放动作' },
];
const BIND_HOSTS = ['127.0.0.1', '::1', '0.0.0.0'];
const ROLES = ['Universal', 'Api', 'Event'];

export function renderOnebot(root) {
  mount(root, h('div', { class: 'card' }, h('div', { class: 'card-body' }, h('p', { class: 'text-sub' }, '正在读取配置…'))));
  loadConfig(true).then(cfg => buildEditor(root, cfg)).catch(e => {
    mount(root, h('div', { class: 'card' }, h('div', { class: 'card-body' }, notice('danger', '配置读取失败', friendlyError(e)),
      h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn btn-outline', onClick: () => renderOnebot(root) }, '重试')))));
  });
}

function buildEditor(root, cfgData) {
  // 草稿：深拷贝；密钥字段保持空串（空串=保留现有值）
  const draft = JSON.parse(JSON.stringify(cfgData.config));
  const nets = draft.onebot.networks;
  draft.onebot.messageFilter ??= { chat: true, other: true };
  const locked = new Set(cfgData.lockedFields || []);
  const state = { dirty: false, errors: {} };
  const container = h('div', { class: 'stack-lg' });
  mount(root, container);

  const saveBar = h('div', { class: 'save-bar' });
  function markDirty() {
    state.dirty = !deepEqual(draft.onebot, cfgData.config.onebot);
    renderSaveBar();
  }
  function renderSaveBar() {
    const savedCfg = cfgData;
    // 权威修订对来自 /api/status.config；/api/config 的同名字段属于实现耦合，
    // 不能依赖它（字段一旦改名就会永久误报"未应用"）。缺失时退回 config 自身。
    const live = app.status?.config || {};
    const revision = live.revision ?? savedCfg.revision;
    const effectiveRevision = live.effectiveRevision ?? savedCfg.effectiveRevision;
    // 保存而不应用时，修订已前进但生效修订未跟上：必须持久可见，不能只靠 toast
    const savedNotApplied = effectiveRevision !== undefined && effectiveRevision !== revision;
    mount(saveBar,
      h('span', { class: 'text-small' },
        state.dirty ? '有未保存修改' : '草稿与已保存配置一致',
        ` · 修订 ${revision}`),
      savedNotApplied && h('span', { class: 'apply-result' },
        h('span', { class: 'diff-tag diff-saved' }, ' 已保存 '),
        h('span', { class: 'diff-tag diff-saved' }, ' 未应用 '),
        h('span', { class: 'text-small' }, `生效修订 ${effectiveRevision ?? '—'}`)),
      savedCfg.restartRequired && h('span', { class: 'apply-result' },
        h('span', { class: 'diff-tag diff-saved' }, ' 需重启生效 ')),
      h('span', { class: 'topbar-spacer', style: 'flex:1' }),
      h('button', {
        class: 'btn btn-outline btn-sm', disabled: !state.dirty,
        onClick: () => renderOnebot(root),
      }, '放弃修改'),
      h('button', {
        class: 'btn btn-outline btn-sm', disabled: !state.dirty,
        title: '仅写入配置，不影响正在运行的网关',
        onClick: async e => { await doSave(e.target, false); },
      }, '仅保存'),
      h('button', {
        class: 'btn btn-primary btn-sm', disabled: !state.dirty,
        title: '写入配置并使其对网关生效',
        onClick: async e => { await doSave(e.target, true); },
      }, '保存并应用'),
      (!state.dirty && savedNotApplied) && h('button', {
        class: 'btn btn-outline btn-sm',
        onClick: async e => {
          e.target.disabled = true;
          try {
            const r = await applyConfig();
            if (r.applied) toast('success', '配置已应用');
            else toast('error', `应用失败：${r.errors?.[0]?.message || r.errors?.[0]?.code || '未知原因'}`);
            cfgData = await loadConfig(true);
            buildEditor(root, cfgData);
          } catch (err) { toast('error', friendlyError(err)); e.target.disabled = false; }
        },
      }, '应用已保存的配置'));
  }
  async function doSave(btn, apply) {
    const errs = validateNetworks(nets);
    if (errs.length) {
      toast('error', `校验失败：${errs[0]}`);
      return;
    }
    btn.disabled = true;
    try {
      const r = await saveConfig({ revision: cfgData.revision, config: draft, apply });
      if (r.errors && r.errors.length) {
        toast('error', `应用出现错误：${r.errors[0].message || r.errors[0].code || '未知'}`);
      } else {
        toast('success', apply ? (r.applied ? '已保存并应用' : '已保存，但应用未生效（见状态）') : '已保存（未应用）');
      }
      cfgData = await loadConfig(true);
      buildEditor(root, cfgData);
    } catch (err) {
      // 任何失败都不得覆盖用户草稿：只解除按钮禁用并把原因说出来。
      // 409（revision 冲突/有登录在进行）草稿仍是最新的用户意图，重建界面会静默丢改。
      btn.disabled = false;
      if (err.status === 409) {
        toast('error', `未能保存：${friendlyError(err)}。你的修改仍保留在本页；可稍后重试或放弃修改。`);
      } else {
        toast('error', friendlyError(err));
      }
    }
  }

  // 离开页面前确认
  const onLeave = e => {
    if (state.dirty && !deepEqual(draft.onebot, cfgData.config.onebot)) {
      e.preventDefault();
      e.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', onLeave);
  const obs = new MutationObserver(() => {
    if (!document.contains(container)) { window.removeEventListener('beforeunload', onLeave); obs.disconnect(); }
  });
  obs.observe(document.body, { childList: true, subtree: true });

  // 心跳
  const hbField = numberField({
    label: '心跳间隔（毫秒）', min: 1000, max: 120000, value: draft.onebot.heartbeatMs,
    hint: 'OneBot 心跳元事件间隔，1000–120000',
    onValid: v => { draft.onebot.heartbeatMs = v; markDirty(); },
  });

  const kindSections = KINDS.map(kind => {
    const list = nets[kind.key] || (nets[kind.key] = []);
    const listBox = h('div', { class: 'stack' });
    const redraw = () => {
      mount(listBox,
        list.length === 0 && h('p', { class: 'text-small' }, '空拓扑是有效的刻意配置：未配置任何端点不会对外暴露服务。'),
        list.map((entry, i) => renderEntry(kind, entry, i, list, () => { markDirty(); redraw(); })));
    };
    redraw();
    return h('fieldset', { class: 'group' },
      h('legend', null, kind.label),
      h('p', { class: 'text-small' }, kind.desc),
      listBox,
      h('button', {
        class: 'btn btn-outline btn-sm',
        onClick: () => {
          list.push(newEntry(kind.key));
          markDirty(); redraw();
        },
      }, icon('plus'), ` 新增${kind.label}`));
  });

  mount(container,
    (cfgData.applyErrors && cfgData.applyErrors.length > 0) && notice('danger', '上次应用存在错误',
      h('span', null, cfgData.applyErrors.map(e => e.message || e.code).join('；'))),
    card({
      title: '全局消息过滤',
      desc: '控制所有 OneBot 端点的新接收消息转发，保存并应用后生效',
      children: h('div', { class: 'stack' },
        messageFilterControls(draft.onebot.messageFilter, (key, value) => { draft.onebot.messageFilter[key] = value; markDirty(); }, { global: true }),
        h('p', { class: 'text-small' }, '聊天消息：私聊与群聊；其他消息：公众号、系统服务等。默认全部转发；两项均不转发会暂停新消息事件，但不停止微信接收与 WebUI 日志。'),
        h('p', { class: 'text-small' }, '不影响心跳、连接事件、发送动作或已入队历史。非文本来源也按聊天对象分类，不因图片、卡片类型被归为其他。未知旧版联系人按聊天兼容处理。')),
    }),
    card({
      title: 'OneBot 网络拓扑',
      desc: '四类端点的期望配置；保存 ≠ 应用生效，应用可能失败并保留错误',
      children: h('div', { class: 'stack' }, hbField, kindSections),
    }),
    secretNote(),
    saveBar);
  renderSaveBar();
}

function secretNote() {
  return card({
    title: '密钥处理',
    children: h('div', { class: 'stack' },
      notice('info', null,
        '令牌输入框始终为空显示：留空表示保留现有值，输入新值表示轮换；已配置状态会明确标注，不显示长度或内容。启用中的端点不允许意外清空必填令牌。')),
  });
}

function newEntry(kind) {
  const id = `n-${uuid().slice(0, 8)}`;
  const base = { id, name: '', enabled: true, accessToken: '', messageFormat: 'array' };
  if (kind === 'httpServers') return { ...base, host: '127.0.0.1', port: 5700, path: '/', enableWebSocket: true, maxPayloadBytes: 262144 };
  if (kind === 'wsServers') return { ...base, host: '127.0.0.1', port: 5701, path: '/', role: 'Universal', maxPayloadBytes: 262144 };
  if (kind === 'wsClients') return { ...base, url: '', role: 'Universal', reconnectIntervalMs: 5000, maxPayloadBytes: 262144 };
  return { ...base, url: '', timeoutMs: 5000 };
}

function renderEntry(kind, entry, index, list, changed) {
  const errBox = h('div');
  const wrap = h('div', { class: 'network-entry', data: { disabled: String(!entry.enabled) } });
  const nameInput = input({
    value: entry.name, placeholder: '端点名称（全局唯一）',
    onInput: v => { entry.name = v; changed(); },
  });
  const enabledToggle = h('label', { class: 'switch' },
    h('input', {
      type: 'checkbox', checked: entry.enabled, ariaLabel: `启用 ${entry.name || kind.label}`,
      onChange: e => { entry.enabled = e.target.checked; wrap.dataset.disabled = String(!entry.enabled); changed(); },
    }),
    h('span', { class: 'track', ariaHidden: 'true' }));
  const removeBtn = h('button', {
    class: 'btn btn-ghost btn-icon btn-sm',
    ariaLabel: `删除端点 ${entry.name || kind.label}`,
    onClick: async () => {
      const yes = await confirmDialog({
        title: '删除端点',
        body: `将移除「${entry.name || '未命名端点'}」的名称、地址与已配置令牌。保存后无法通过本页恢复。`,
        confirmLabel: '删除',
        danger: true,
      });
      if (!yes) return;
      // 按对象身份删除：id 可能重复（服务端/手改配置），findIndex(id) 会删错行。
      // 用 indexOf(entry) 保证删的就是用户确认的那一行；删除后可撤销。
      const at = list.indexOf(entry);
      if (at < 0) return;
      const [removed] = list.splice(at, 1);
      changed();
      toast('success', `已删除端点「${removed.name || '未命名端点'}」，保存后生效`, 8000, {
        label: '撤销',
        onClick: () => {
          if (list.some(x => x.id === removed.id)) return;
          list.splice(Math.min(at, list.length), 0, removed);
          changed();
          toast('success', '已撤销删除');
        },
      });
    },
  }, icon('trash'));

  const fields = [h('div', { class: 'field-cols' },
    h('div', { class: 'field' }, h('label', { class: 'field-label' }, '名称'), nameInput),
    selectField('消息格式', entry.messageFormat, ['array', 'string'], v => { entry.messageFormat = v; changed(); }, 'string 仅将消息事件的 message 转为转义 CQ 文本'))];

  const tokenField = h('div', { class: 'field' },
    h('label', { class: 'field-label' }, '访问令牌（留空保留现有值）'),
    input({
      type: 'password', value: '', autocomplete: 'off', placeholder: entry.enabled ? '≥16 个可打印非空白 ASCII 字符' : '可选',
      onInput: v => { entry.accessToken = v; changed(); },
    }),
    h('p', { class: 'field-hint' }, '服务端不回显令牌；此处输入仅用于设置/轮换。'));

  if (kind.key === 'httpServers') {
    fields.push(h('div', { class: 'field-cols' },
      selectField('监听地址', entry.host, BIND_HOSTS, v => { entry.host = v; changed(); }),
      numberField({ label: '端口', min: 1, max: 65535, value: entry.port, onValid: v => { entry.port = v; changed(); } }),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '路径前缀'), input({
        value: entry.path, placeholder: '/',
        onInput: v => { entry.path = v; changed(); },
      }), h('p', { class: 'field-hint' }, '规范化路径，不含查询或片段')),
      numberField({ label: 'WS 帧上限（字节）', min: 1024, max: 262144, value: entry.maxPayloadBytes, onValid: v => { entry.maxPayloadBytes = v; changed(); } })),
      h('label', { class: 'check-row' },
        h('input', { type: 'checkbox', checked: entry.enableWebSocket, onChange: e => { entry.enableWebSocket = e.target.checked; changed(); } }),
        h('span', { class: 'check-text' }, h('span', { class: 'field-label' }, '内嵌 WebSocket'), h('span', { class: 'field-hint' }, '在同一监听上提供 universal/api/event 路径'))));
  } else if (kind.key === 'wsServers') {
    fields.push(h('div', { class: 'field-cols' },
      selectField('监听地址', entry.host, BIND_HOSTS, v => { entry.host = v; changed(); }),
      numberField({ label: '端口', min: 1, max: 65535, value: entry.port, onValid: v => { entry.port = v; changed(); } }),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '路径'), input({ value: entry.path, onInput: v => { entry.path = v; changed(); } })),
      selectField('角色', entry.role, ROLES, v => { entry.role = v; changed(); }),
      numberField({ label: '帧上限（字节）', min: 1024, max: 262144, value: entry.maxPayloadBytes, onValid: v => { entry.maxPayloadBytes = v; changed(); } })));
  } else if (kind.key === 'wsClients') {
    fields.push(h('div', { class: 'field-cols' },
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '连接 URL'), input({
        value: entry.url, placeholder: 'ws://127.0.0.1:8080/ 或 wss://…',
        onInput: v => { entry.url = v; changed(); },
      }), h('p', { class: 'field-hint' }, '仅回环可用 ws://，远程必须 wss://；不允许凭据/查询/片段')),
      selectField('角色', entry.role, ROLES, v => { entry.role = v; changed(); }),
      numberField({ label: '重连间隔（毫秒）', min: 1000, max: 30000, value: entry.reconnectIntervalMs, onValid: v => { entry.reconnectIntervalMs = v; changed(); } }),
      numberField({ label: '帧上限（字节）', min: 1024, max: 262144, value: entry.maxPayloadBytes, onValid: v => { entry.maxPayloadBytes = v; changed(); } })));
  } else {
    fields.push(h('div', { class: 'field-cols' },
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, 'POST 地址'), input({
        value: entry.url, placeholder: 'https://receiver.example/onebot',
        onInput: v => { entry.url = v; changed(); },
      }), h('p', { class: 'field-hint' }, '远程必须 HTTPS；禁止重定向；令牌用于 X-Signature 签名')),
      numberField({ label: '超时（毫秒）', min: 100, max: 120000, value: entry.timeoutMs, onValid: v => { entry.timeoutMs = v; changed(); } })));
  }

  wrap.append(
    h('div', { class: 'network-entry-head' },
      enabledToggle,
      // 名称是用户识别端点的依据：未命名时明确告警，id 降为次要信息
      h('span', { class: 'entry-title' }, entry.name || '未命名端点'),
      !entry.name && badge('warn', '需填写名称'),
      entry.enabled ? badge('accent', '启用') : badge('info', '停用'),
      h('code', { class: 'entry-id' }, entry.id),
      h('span', { style: 'flex:1' }),
      removeBtn),
    ...fields, tokenField, errBox);
  return wrap;
}

// ===== 小表单工具 =====
function input({ type = 'text', value = '', placeholder = '', onInput, autocomplete }) {
  return h('input', { class: 'input', type, value, placeholder, autocomplete: autocomplete || 'off', onInput: e => onInput(e.target.value) });
}
let selSeq = 0;
function selectField(label, value, options, onChange, hint) {
  const fid = `sel-${++selSeq}`;
  return h('div', { class: 'field' },
    h('label', { class: 'field-label', htmlFor: fid }, label),
    h('select', { class: 'input', id: fid, onChange: e => { onChange(e.target.value); } },
      options.map(o => h('option', { value: o, selected: o === value }, o))),
    hint && h('p', { class: 'field-hint' }, hint));
}
function numberField({ label, min, max, value, hint, onValid }) {
  const err = h('p', { class: 'field-error', hidden: true });
  const fid = `num-${++selSeq}`;
  const inputEl = h('input', {
    class: 'input', type: 'number', id: fid, value: String(value ?? ''), min: String(min), max: String(max),
    onInput: e => {
      const v = intIn(e.target.value, min, max);
      if (v === null) {
        err.hidden = false;
        err.textContent = `请输入 ${min}–${max} 的整数`;
        inputEl.setAttribute('aria-invalid', 'true');
      } else {
        err.hidden = true;
        inputEl.removeAttribute('aria-invalid');
        onValid(v);
      }
    },
  });
  return h('div', { class: 'field' },
    h('label', { class: 'field-label', htmlFor: fid }, label), inputEl,
    hint && h('p', { class: 'field-hint' }, hint), err);
}

// 整体验证：id/name 唯一、启用端点必填、URL 规则
export function validateNetworks(nets) {
  const errs = [];
  const ids = new Set(), names = new Set();
  const binds = [];
  for (const kind of KINDS) {
    for (const e of nets[kind.key] || []) {
      if (!e.id || ids.has(e.id)) errs.push(`端点 ID 重复或为空：${e.id || '(空)'}`);
      ids.add(e.id);
      const name = (e.name || '').trim();
      if (!name) errs.push(`端点 ${e.id} 缺少名称`);
      if (name && names.has(name)) errs.push(`端点名称重复：${name}`);
      names.add(name);
      if (e.enabled && kind.key !== 'httpClients' && e.accessToken !== '' && e.accessToken !== undefined) {
        if (!/^[\x21-\x7e]{16,}$/.test(e.accessToken)) errs.push(`端点 ${name || e.id} 的令牌需至少 16 个可打印非空白字符`);
      }
      if (e.enabled && (kind.key === 'httpServers' || kind.key === 'wsServers')) {
        const key = `${e.host}:${e.port}`;
        if (binds.includes(key) || binds.includes(`0.0.0.0:${e.port}`) || (e.host === '0.0.0.0' && binds.some(b => b.endsWith(`:${e.port}`)))) {
          errs.push(`监听地址冲突：${key}`);
        }
        binds.push(key);
        if (!intIn(e.port, 1, 65535)) errs.push(`端点 ${name || e.id} 端口无效`);
        if (!BIND_HOSTS.includes(e.host)) errs.push(`端点 ${name || e.id} 监听地址不在允许列表`);
        if (!/^\/[^\s?#]*$/.test(e.path || '/')) errs.push(`端点 ${name || e.id} 路径无效`);
      }
      if (e.enabled && kind.key === 'wsClients') {
        if (!e.url) errs.push(`端点 ${name || e.id} 缺少连接 URL`);
        else if (!/^wss?:\/\//.test(e.url)) errs.push(`端点 ${name || e.id} URL 必须是 ws/wss`);
        else if (/[?#@]/.test(e.url.replace(/^wss?:\/\//, ''))) errs.push(`端点 ${name || e.id} URL 不允许凭据/查询/片段`);
        else if (e.url.startsWith('ws://') && !/^ws:\/\/(127\.0\.0\.1|\[?::1\]?|localhost)/.test(e.url)) errs.push(`端点 ${name || e.id} 仅回环地址允许明文 ws://`);
      }
      if (e.enabled && kind.key === 'httpClients') {
        if (!e.url) errs.push(`端点 ${name || e.id} 缺少 POST 地址`);
        else if (!/^https:\/\//.test(e.url) && !/^http:\/\/(127\.0\.0\.1|\[?::1\]?|localhost)/.test(e.url)) errs.push(`端点 ${name || e.id} 远程地址必须 HTTPS`);
      }
    }
  }
  return errs;
}
