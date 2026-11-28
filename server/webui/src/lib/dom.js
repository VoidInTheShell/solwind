// 极简原创 DOM 工具：无框架 hyperscript + 图标 + 通用组件
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'disabled') el.disabled = !!v;
      else if (k === 'htmlFor') el.htmlFor = v;
      else if (k.startsWith('aria') || k === 'role') el.setAttribute(k.replace(/[A-Z]/g, c => '-' + c.toLowerCase()), String(v));
      else el.setAttribute(k, String(v));
    }
  }
  append(el, children);
  return el;
}
function append(el, kids) {
  for (const c of kids.flat(20)) {
    if (c === null || c === undefined || c === false || c === true) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
}
export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
export function mount(el, ...kids) { clear(el); append(el, kids); return el; }

// 原创内联 SVG 图标（stroke 风格，非任何第三方图标集复制）
const ICON_PATHS = {
  home: 'M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0',
  plug: 'M9 3v5m6-5v5M7 8h10v3a5 5 0 0 1-5 5 5 5 0 0 1-5-5zm5 8v5',
  scroll: 'M7 3h11a2 2 0 0 1 2 2v12a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Zm1 5h8M8 12h8M8 16h5',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7.6 7.6 0 0 0-2-1.2L14.6 3H9.4L9 5.7a7.6 7.6 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5a7.4 7.4 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-1a7.6 7.6 0 0 0 2 1.2l.4 2.7h5.2l.4-2.7a7.6 7.6 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.06-.4.1-.8.1-1.2Z',
  shield: 'M12 3 5 6v5c0 4.4 3 8.4 7 10 4-1.6 7-5.6 7-10V6z',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-13v.5M12 11v6',
  warn: 'M12 4 2.5 20h19zM12 10v4m0 3v.5',
  error: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9 9l6 6m0-6-6 6',
  ok: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm-3.5-9 2.5 2.5L16.5 9',
  logout: 'M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 8l-4 4 4 4m-4-4h12',
  menu: 'M4 7h16M4 12h16M4 17h16',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 3v4h-4',
  plus: 'M12 5v14M5 12h14',
  trash: 'M5 7h14M9 7V5h6v2m-8 0 1 13h8l1-13',
  eye: 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Zm10 2.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  eyeOff: 'M4 4l16 16M10 6a9.7 9.7 0 0 1 2-.2c6.5 0 10 6.2 10 6.2a17 17 0 0 1-3 3.6M6.6 6.9A16 16 0 0 0 2 12s3.5 6.5 10 6.5c1.4 0 2.7-.3 3.8-.8M9.5 9.8a2.9 2.9 0 0 0 4 4.2',
  up: 'm6 14 6-6 6 6',
  down: 'm6 10 6 6 6-6',
  x: 'M6 6l12 12M18 6 6 18',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-13v5l3.5 2',
  copy: 'M9 9h10v12H9zM5 15V3h10',
  key: 'M14 10a4 4 0 1 0-4 4c.4 0 .8-.06 1.16-.18L13 15.68V18h3v-2.3l1.2-1.2A4 4 0 0 0 14 10Zm2-2v.01',
  link: 'M10 14a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1m4 4a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1',
  box: 'M12 3 3 7.5v9L12 21l9-4.5v-9zm0 0v9m9-4.5L12 12 3 7.5',
  layers: 'm12 3 9 5-9 5-9-5zm-9 9 9 5 9-5m-18 4 9 5 9-5',
  qr: 'M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h3v3h-3zm3 3h3v3h-3zm0-7h3v3h-3z',
  phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm4 15h.01',
  power: 'M12 4v8m5.7-5.7a7 7 0 1 1-11.4 0',
  dot: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z',
};
export function icon(name, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICON_PATHS[name] || ICON_PATHS.dot);
  svg.append(p);
  return svg;
}

// ===== 通用组件 =====
export function card({ title, desc, actions, children, className = '' }) {
  return h('section', { class: `card ${className}` },
    (title || actions) && h('div', { class: 'card-head' },
      h('div', { class: 'card-titles' },
        title && h('h2', null, title),
        desc && h('p', { class: 'card-desc' }, desc)),
      actions && h('div', { class: 'btn-row' }, actions)),
    h('div', { class: 'card-body' }, children));
}

export function badge(kind, text, withDot = true) {
  return h('span', { class: `badge badge-${kind}` }, withDot && h('span', { class: 'dot', 'aria-hidden': 'true' }), text);
}

const STATE_BADGE = {
  ok: 'ok', running: 'ok', online: 'ok', ready: 'ok', succeeded: 'ok', authenticated: 'ok',
  warn: 'warn', starting: 'warn', reconnecting: 'warn', resuming: 'warn', awaiting_scan: 'warn',
  awaiting_approval: 'warn', authenticating: 'warn', stopped: 'warn', unconfigured: 'warn', blocked: 'warn', needs_login: 'warn',
  error: 'danger', failed: 'danger', rejected: 'danger', expired: 'danger', halted: 'danger',
  offline: 'danger', cancelled: 'danger', disconnected: 'info', info: 'info', unknown: 'info',
};
export function stateBadge(state, label) {
  const kind = STATE_BADGE[state] || 'info';
  return badge(kind, label || state || '未知');
}

export function notice(kind, title, body) {
  const icons = { info: 'info', warn: 'warn', danger: 'error', ok: 'ok' };
  return h('div', { class: `notice notice-${kind}`, role: kind === 'danger' ? 'alert' : 'status' },
    icon(icons[kind] || 'info'),
    h('div', { class: 'notice-text' }, title && h('strong', null, title), body));
}

export function skeleton(lines = 3) {
  return h('div', { class: 'stack', ariaHidden: 'true' },
    Array.from({ length: lines }, (_, i) =>
      h('div', { class: 'skeleton sk-line', style: `width:${[92, 70, 82, 55, 88][i % 5]}%` })));
}

export function emptyState({ icon: ic = 'box', title, sub, action }) {
  return h('div', { class: 'empty-state' },
    icon(ic),
    h('p', { class: 'empty-title' }, title),
    sub && h('p', { class: 'empty-sub' }, sub),
    action);
}

export function switchRow({ label, hint, checked, onChange, disabled }) {
  const input = h('input', { type: 'checkbox', checked, disabled, onChange: e => onChange(e.target.checked) });
  return h('label', { class: 'switch-row check-row' },
    h('span', { class: 'switch' }, input, h('span', { class: 'track', 'aria-hidden': 'true' })),
    h('span', { class: 'check-text' },
      h('span', { class: 'field-label' }, label),
      hint && h('span', { class: 'field-hint' }, hint)));
}

export function segmented({ options, value, onChange, ariaLabel }) {
  const wrap = h('div', { class: 'seg', role: 'group', ariaLabel });
  let current = value;
  const btns = options.map(o => h('button', {
    type: 'button', ariaPressed: String(o.value === current),
    onClick: () => {
      if (o.value === current) return;
      current = o.value;
      btns.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i].value === current)));
      onChange(o.value);
    },
  }, o.label));
  wrap.append(...btns);
  return wrap;
}

// 全局提示（toast）
let toastRegion = null;
export function toast(kind, text, timeout = 5000, action = null) {
  if (!toastRegion) {
    toastRegion = h('div', { class: 'toast-region', role: 'status', ariaLive: 'polite' });
    document.body.append(toastRegion);
  }
  const t = h('div', { class: `toast toast-${kind}` },
    h('span', { class: 'toast-text' }, text),
    action && h('button', {
      class: 'toast-action', type: 'button',
      onClick: () => { t.remove(); action.onClick(); },
    }, action.label));
  toastRegion.append(t);
  // 上限 3 条，但带操作按钮的提示是唯一恢复路径，不得被挤掉
  while (toastRegion.children.length > 3) {
    const victim = [...toastRegion.children].find(node => !node.querySelector('.toast-action'));
    if (!victim) break;
    victim.remove();
  }
  if (timeout > 0) setTimeout(() => { t.remove(); }, timeout);
  return t;
}

// 确认对话框：焦点管理 + Esc 关闭
export function confirmDialog({ title, body, confirmLabel = '确认', danger = false, requireText = null }) {
  return new Promise(resolve => {
    const prevFocus = document.activeElement;
    let input = null;
    const close = (result) => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      resolve(result);
    };
    const confirmBtn = h('button', {
      class: danger ? 'btn btn-danger' : 'btn btn-primary',
      disabled: requireText ? true : false,
      onClick: () => close(true),
    }, confirmLabel);
    if (requireText) {
      input = h('input', { class: 'input', type: 'text', placeholder: requireText, autocomplete: 'off',
        onInput: e => { confirmBtn.disabled = e.target.value.trim() !== requireText; } });
    }
    const backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal', role: 'alertdialog', ariaModal: 'true', ariaLabel: title },
        h('div', { class: 'modal-head' }, h('h2', null, title)),
        h('div', { class: 'modal-body', class: 'modal-body stack' }, body,
          requireText && h('div', { class: 'field' },
            h('label', { class: 'field-hint' }, `请输入「${requireText}」以确认：`), input)),
        h('div', { class: 'modal-foot' },
          h('button', { class: 'btn btn-outline', onClick: () => close(false) }, '取消'),
          confirmBtn)));
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(false); }
      if (e.key === 'Tab') {
        const focusables = backdrop.querySelectorAll('button,input');
        const list = [...focusables];
        const i = list.indexOf(document.activeElement);
        if (e.shiftKey && i <= 0) { e.preventDefault(); list[list.length - 1].focus(); }
        else if (!e.shiftKey && i === list.length - 1) { e.preventDefault(); list[0].focus(); }
      }
    }
    document.addEventListener('keydown', onKey, true);
    document.body.append(backdrop);
    (input || confirmBtn).focus();
  });
}

export function dl(pairs) {
  return h('dl', { class: 'dl' }, pairs.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v ?? '—')]));
}
