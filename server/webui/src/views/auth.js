// 首次初始化（bootstrap）与登录视图
import { h, mount, card, icon, toast } from '../lib/dom.js';
import { api, friendlyError, setCsrf } from '../lib/api.js';
import { app, emitApp } from '../lib/state.js';

function authShell(inner) {
  return h('div', { class: 'auth-screen' },
    h('div', { class: 'auth-card' },
      h('div', { class: 'auth-brand' },
        h('span', { class: 'brand-mark', ariaHidden: 'true' }, icon('shield')),
        h('div', null,
          h('div', { class: 'brand-name' }, '微信 OneBot 管理台'))),
      card({ children: inner })));
}

function passwordInput({ id, label, autocomplete, onEnter }) {
  const input = h('input', {
    class: 'input', type: 'password', id, required: true,
    autocomplete, minlength: '1',
    onKeydown: e => { if (e.key === 'Enter' && onEnter) onEnter(); },
  });
  const toggle = h('button', {
    type: 'button', class: 'btn btn-ghost btn-icon', ariaLabel: '显示或隐藏密码',
    onClick: () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
      toggle.setAttribute('aria-pressed', String(show));
    },
  }, icon('eye'));
  return { input, row: h('div', { class: 'input-row' }, input, toggle) };
}

export function renderLogin(root, { reason } = {}) {
  const errBox = h('div', { class: 'stack' });
  const pwd = passwordInput({ id: 'login-pwd', autocomplete: 'current-password' });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, '登录');
  const form = h('form', {
    class: 'stack',
    onSubmit: async e => {
      e.preventDefault();
      mount(errBox);
      if (!pwd.input.value) {
        mount(errBox, h('p', { class: 'field-error', role: 'alert' }, '请输入管理密码'));
        pwd.input.focus();
        return;
      }
      submit.disabled = true;
      submit.replaceChildren(h('span', { class: 'spinner', ariaHidden: 'true' }), ' 正在验证…');
      try {
        const s = await api.post('/api/session/login', { password: pwd.input.value });
        pwd.input.value = '';
        if (s.csrfToken) setCsrf(s.csrfToken);
        app.authenticated = true;
        app.authEpoch++;
        if (s.managed !== undefined) app.managed = !!s.managed;
        else { const fresh = await api.get('/api/session').catch(() => null); if (fresh) { app.managed = !!fresh.managed; if (fresh.csrfToken) setCsrf(fresh.csrfToken); } }
        toast('success', '登录成功');
        emitApp();
      } catch (err) {
        mount(errBox, h('p', { class: 'field-error', role: 'alert' }, friendlyError(err)));
        pwd.input.value = '';
        pwd.input.focus();
      } finally {
        submit.disabled = false;
        submit.replaceChildren('登录');
      }
    },
  },
    h('h2', null, reason === 'expired' ? '会话已过期' : '管理员登录'),
    reason === 'expired' && h('p', { class: 'text-sub' }, '你的管理会话已失效，请重新登录。微信连接状态不受管理会话影响。'),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', htmlFor: 'login-pwd' }, '管理密码'),
      pwd.row),
    errBox,
    h('div', null, submit));
  mount(root, authShell(form));
  pwd.input.focus();
}

export function renderBootstrap(root) {
  const errBox = h('div', { class: 'stack' });
  const token = h('input', { class: 'input', type: 'password', id: 'boot-token', autocomplete: 'off', required: true });
  const p1 = passwordInput({ id: 'boot-p1', autocomplete: 'new-password' });
  const p2 = passwordInput({ id: 'boot-p2', autocomplete: 'new-password' });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, '创建管理员账号');
  const validate = () => {
    if (p1.input.value.length > 0 && p1.input.value.length < 12) return '密码至少需要 12 个字符';
    if (p2.input.value && p1.input.value !== p2.input.value) return '两次输入的密码不一致';
    return null;
  };
  const form = h('form', {
    class: 'stack',
    onSubmit: async e => {
      e.preventDefault();
      mount(errBox);
      const v = validate() || (!token.value ? '请输入引导令牌' : null) || (p1.input.value.length < 12 ? '密码至少需要 12 个字符' : null);
      if (v) { mount(errBox, h('p', { class: 'field-error', role: 'alert' }, v)); return; }
      submit.disabled = true;
      submit.replaceChildren(h('span', { class: 'spinner', ariaHidden: 'true' }), ' 正在初始化…');
      try {
        const s = await api.post('/api/session/bootstrap', { bootstrapToken: token.value, password: p1.input.value });
        token.value = ''; p1.input.value = ''; p2.input.value = '';
        if (s.csrfToken) setCsrf(s.csrfToken);
        app.initialized = true;
        app.authenticated = true;
        app.authEpoch++;
        if (s.managed !== undefined) app.managed = !!s.managed;
        else { const fresh = await api.get('/api/session').catch(() => null); if (fresh) { app.managed = !!fresh.managed; if (fresh.csrfToken) setCsrf(fresh.csrfToken); } }
        toast('success', '初始化完成，已登录');
        emitApp();
      } catch (err) {
        mount(errBox, h('p', { class: 'field-error', role: 'alert' }, friendlyError(err)));
      } finally {
        submit.disabled = false;
        submit.replaceChildren('创建管理员账号');
      }
    },
  },
    h('h2', null, '首次初始化'),
    h('p', { class: 'text-sub' },
      '尚未设置管理员。请输入引导令牌，并创建至少 12 个字符的管理密码。'),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', htmlFor: 'boot-token' }, '引导令牌'),
      token,
      h('p', { class: 'field-hint' }, '输入后不会被保存。')),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', htmlFor: 'boot-p1' }, '新管理密码'),
      p1.row,
      h('p', { class: 'field-hint' }, '至少 12 个字符；服务端仅保存加盐哈希。')),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', htmlFor: 'boot-p2' }, '确认新密码'),
      p2.row),
    errBox,
    h('div', null, submit));
  mount(root, authShell(form));
  token.focus();
}

export function renderBackendDown(root) {
  mount(root, authShell(h('div', { class: 'stack', style: 'text-align:center; align-items:center;' },
    h('span', { class: 'stage-icon', style: 'width:52px;height:52px;border-radius:14px;display:grid;place-items:center;background:var(--bg-sunken);' }, icon('warn')),
    h('h2', null, '无法连接管理服务'),
    h('p', { class: 'text-sub' }, '请确认管理进程（npm run manager）正在运行，然后重试。'),
    h('button', { class: 'btn btn-primary', onClick: () => location.reload() }, '重新连接'))));
}
