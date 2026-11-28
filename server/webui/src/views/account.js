// 账号与后端：原生连通性、账号列表/创建、微信登录（二维码生命周期）
import { h, mount, card, icon, badge, stateBadge, notice, skeleton, emptyState, confirmDialog, toast, dl, segmented } from '../lib/dom.js';
import { api, friendlyError } from '../lib/api.js';
import { app, notifyStatus } from '../lib/state.js';
import { uuid, LOGIN_STATE, CONNECTION_STATE } from '../lib/format.js';

const TERMINAL = new Set(['succeeded', 'needs_login', 'expired', 'rejected', 'cancelled', 'failed']);
const KNOWN_STATES = new Set(Object.keys(LOGIN_STATE));

export function renderAccount(root) {
  mount(root, h('div', { class: 'stack-lg' }, skeletonBlock(), skeletonBlock(), skeletonBlock()));
  loadAll(root);
}
function skeletonBlock() { return h('div', { class: 'card' }, h('div', { class: 'card-body stack' }, h('div', { class: 'skeleton sk-line', style: 'width:40%' }), h('div', { class: 'skeleton sk-block' }))); }

async function loadAll(root) {
  const [status, accounts] = await Promise.allSettled([
    api.get('/api/status'), api.get('/api/accounts'),
  ]);
  const data = {
    status: status.status === 'fulfilled' ? status.value : null,
    statusErr: status.status === 'rejected' ? status.reason : null,
    accounts: accounts.status === 'fulfilled' ? accounts.value : null,
    accountsErr: accounts.status === 'rejected' ? accounts.reason : null,
  };
  // 与全局状态缓存共享，顶栏立即获得最新观测
  if (data.status) {
    app.status = data.status;
    app.statusUpdatedAt = Date.now();
    app.statusError = null;
    notifyStatus(); // 通知顶栏等订阅者（不重建外壳）
  }
  const view = h('div', { class: 'stack-lg' },
    renderNativeCard(data, root),
    renderAccountsCard(data, root),
    renderLoginCard(data, root));
  mount(root, view);
}

// ===== 原生连接卡片 =====
function renderNativeCard(data, root) {
  const n = data.status?.native;
  const body = h('div', { class: 'stack' });
  if (data.statusErr) {
    body.append(notice('danger', '状态读取失败', friendlyError(data.statusErr)));
  } else if (!data.status) {
    body.append(notice('info', '尚无观测', '尚未取得原生状态观测；不代表离线。请稍后或点击“测试连通性”主动探测。'));
  } else if (!n?.configured) {
    body.append(notice('info', '尚未配置原生后端',
      h('span', null, '请前往 ', h('a', { href: '#/settings' }, '系统设置'), ' 填写原生服务地址与令牌，然后回到本页验证连通性。')));
  } else {
    body.append(dl([
      ['配置状态', n.configured ? '已配置' : '未配置'],
      ['连通性', n.reachable ? stateBadge('ok', '可达') : stateBadge('error', '不可达')],
      ['API 版本', n.apiVersion ?? '—'],
      ['服务器 ID', n.serverId ? h('code', null, n.serverId) : '—'],
      ['当前账号', n.account ? `${n.account.alias || n.account.id}（${n.account.authenticated ? '已认证' : '未认证'} / ${CONNECTION_STATE[n.account.connection] || n.account.connection}）` : '未选择'],
      ['错误代码', n.code ? h('code', null, n.code) : '—'],
    ]));
    if (!n.reachable) {
      body.append(notice('warn', '原生后端不可达',
        '已显示最后一次成功观测的配置；旧值不代表当前在线。请检查原生守护进程运行状态与地址/令牌配置。'));
    }
  }
  const testBtn = h('button', { class: 'btn btn-outline btn-sm', onClick: () => runTest(testBtn, resultBox) }, '测试连通性');
  const resultBox = h('div');
  body.append(h('div', { class: 'btn-row' }, testBtn), resultBox);
  return card({ title: '原生后端连接', desc: '管理服务器到 agent-wechat 原生 HTTP API 的连通状态', children: body });
}
async function runTest(btn, box) {
  btn.disabled = true;
  btn.replaceChildren(h('span', { class: 'spinner', ariaHidden: 'true' }), ' 测试中…');
  mount(box);
  try {
    const r = await api.post('/api/native/test', {});
    mount(box, r.reachable
      ? notice('ok', '连接成功', `API 版本 ${r.apiVersion ?? '未知'}，服务器 ID ${r.serverId ?? '未知'}`)
      : notice('danger', '连接失败', r.code ? `错误代码：${r.code}` : '无法连接原生后端，请检查地址与令牌。'));
  } catch (e) {
    mount(box, notice('danger', '测试失败', friendlyError(e)));
  } finally {
    btn.disabled = false;
    btn.replaceChildren('测试连通性');
  }
}

// ===== 账号卡片 =====
function renderAccountsCard(data, root) {
  const body = h('div', { class: 'stack' });
  if (data.accountsErr) {
    body.append(notice('danger', '账号列表读取失败', friendlyError(data.accountsErr)));
  } else {
    const items = data.accounts?.items || [];
    const selected = data.accounts?.selectedAccountId;
    if (items.length === 0) {
      body.append(emptyState({
        icon: 'user', title: '暂无原生账号',
        sub: '可以在下方创建一个新的原生账号。',
      }));
    } else {
      const rows = items.map(a => h('tr', null,
        h('td', null, h('code', null, a.id)),
        h('td', null, a.alias || '—'),
        h('td', null, a.ownUsername || '—'),
        h('td', null, a.authenticated ? stateBadge('ok', '已认证') : stateBadge('warn', '未认证')),
        h('td', null, stateBadge(a.connection === 'online' ? 'ok' : a.connection === 'reconnecting' ? 'warn' : 'info', CONNECTION_STATE[a.connection] || a.connection || '未知')),
        h('td', null, a.id === selected ? badge('accent', '当前选择') : '—')));
      body.append(
        h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
          h('thead', null, h('tr', null,
            h('th', { scope: 'col' }, '账号 ID'), h('th', { scope: 'col' }, '别名'),
            h('th', { scope: 'col' }, '微信用户名'), h('th', { scope: 'col' }, '认证'),
            h('th', { scope: 'col' }, '连接'), h('th', { scope: 'col' }, '绑定'))),
          h('tbody', null, rows))),
        );
    }
  }
  // 创建账号
  const aliasInput = h('input', { class: 'input', id: 'new-alias', maxlength: '64', autocomplete: 'off', placeholder: '例如：main' });
  const createBtn = h('button', { class: 'btn btn-primary btn-sm' }, '创建账号');
  const createErr = h('div');
  const form = h('form', {
    class: 'stack',
    onSubmit: async e => {
      e.preventDefault();
      mount(createErr);
      const alias = aliasInput.value.trim();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(alias)) {
        mount(createErr, h('p', { class: 'field-error', role: 'alert' }, '别名仅允许 1–64 位字母、数字、下划线或连字符'));
        return;
      }
      createBtn.disabled = true;
      try {
        const acc = await api.post('/api/accounts', { alias });
        toast('success', `已创建账号 ${acc.id}`);
        aliasInput.value = '';
        loadAll(root.closest('.content') || root);
      } catch (err) {
        mount(createErr, notice('danger', '创建失败', friendlyError(err)));
      } finally { createBtn.disabled = false; }
    },
  },
    h('h3', null, '显式创建新账号'),
    h('p', { class: 'text-small' },
      '创建不会替换当前绑定的账号。'),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', htmlFor: 'new-alias' }, '账号别名'),
      aliasInput),
    createErr,
    h('div', null, createBtn));
  body.append(h('hr', { class: 'divider' }), form);
  return card({ title: '原生账号', desc: '原生守护进程中的账号记录与当前绑定', children: body });
}

// ===== 登录卡片（二维码生命周期）=====
function renderLoginCard(data, root) {
  const stageBox = h('div');
  let pollTimer = null;
  let qrObjectUrl = null;
  let currentSnap = null;

  const cleanup = () => {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    if (qrObjectUrl) { URL.revokeObjectURL(qrObjectUrl); qrObjectUrl = null; }
  };
  // 离开页面时停止轮询并回收 QR blob
  const observer = new MutationObserver(() => {
    if (!document.contains(body)) { cleanup(); observer.disconnect(); }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  async function refresh({ immediate } = {}) {
    let snap;
    try {
      snap = await api.get('/api/login');
    } catch (e) {
      mount(stageBox, notice('danger', '登录状态读取失败', friendlyError(e)));
      schedule(4000);
      return;
    }
    currentSnap = snap;
    renderSnapshot(snap);
    updateStartAvailability(snap);
    const state = snap.attempt?.state;
    if (snap.attempt && !TERMINAL.has(state)) schedule(1500);
  }
  function schedule(ms) {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => { if (!document.hidden) refresh(); else schedule(2000); }, ms);
  }

  async function fetchQr(attemptId, generation, accountId) {
    const old = qrObjectUrl;
    try {
      const url = await api.qrImage(attemptId, generation);
      // 状态可能已变化：栅栏校验 accountId+attemptId+generation
      const a = currentSnap?.attempt;
      if (!a || a.id !== attemptId || a.qrGeneration !== generation || a.accountId !== accountId) {
        URL.revokeObjectURL(url);
        return null;
      }
      qrObjectUrl = url;
      if (old) URL.revokeObjectURL(old);
      return url;
    } catch (e) {
      if (e.code === 'login_challenge_superseded' || e.code === 'login_challenge_unavailable' || e.status === 409 || e.status === 404) {
        // 仅重新读取状态，不自动重开登录
        refresh({ immediate: true });
      }
      return null;
    }
  }

  function renderSnapshot(snap) {
    const account = snap.account;
    const attempt = snap.attempt;
    const blocks = [];

    // 账号摘要
    if (account) {
      blocks.push(dl([
        ['账号', `${account.alias || account.id}${account.ownUsername ? `（${account.ownUsername}）` : ''}`],
        ['认证', account.authenticated ? stateBadge('ok', '已认证') : stateBadge('warn', '未认证')],
        ['连接', stateBadge(account.connection === 'online' ? 'ok' : 'info', CONNECTION_STATE[account.connection] || account.connection)],
        ['已确认在线', snap.confirmedOnline ? stateBadge('ok', '是（已重新核验）') : stateBadge('info', '否')],
      ]));
    }

    const state = attempt?.state;
    if (!attempt) {
      blocks.push(emptyState({
        icon: 'qr', title: account?.authenticated ? '当前没有进行中的登录操作' : '尚未开始登录',
        sub: account?.authenticated
          ? '账号已认证。如需重新登录或更换设备，请显式发起新的登录尝试。'
          : '选择登录策略并发起登录。扫码类登录将显示原生签发的二维码，请使用微信手机端扫描。',
      }));
    } else if (!KNOWN_STATES.has(state)) {
      blocks.push(notice('warn', '未知的原生操作状态',
        h('span', null, '原生后端返回了暂不支持的状态 ', h('code', null, String(state)), '。已停止自动操作，可稍后重新读取。')));
    } else {
      blocks.push(renderAttemptStage(snap, attempt));
    }

    // 不确定接收提示
    if (snap.intent?.unknownAcceptance) {
      blocks.push(notice('warn', '登录请求结果未知',
        '上次登录提交的服务端响应丢失，无法确定是否已创建登录操作。系统不会自动重复提交，请重新读取最新状态。'));
    }
    // LAN 挑战提示
    if (attempt?.lanChallenge === 'waiting_for_phone') {
      blocks.push(notice('info', '需要手机与本机网络互通',
        '原生要求手机能够在本机局域网内访问此计算机。请确认手机与电脑处于同一网络，且没有隔离策略。'));
    }

    mount(stageBox, h('div', { class: 'stack' }, blocks));
  }

  function renderAttemptStage(snap, attempt) {
    const state = attempt.state;
    const wrap = h('div', { class: 'login-stage' });
    const title = LOGIN_STATE[state] || state;
    const btns = [];

    const expiresIn = attempt.expiresAt ? Math.max(0, attempt.expiresAt - Math.floor(Date.parse(snap.serverTime) / 1000)) : null;
    if (state === 'awaiting_scan' || state === 'awaiting_approval') {
      const frame = h('div', { class: 'qr-frame' });
      if (attempt.qrAvailable && attempt.qrGeneration) {
        frame.append(h('span', { class: 'text-small' }, '正在获取二维码…'));
        fetchQr(attempt.id, attempt.qrGeneration, attempt.accountId).then(url => {
          if (url && document.contains(frame)) {
            mount(frame, h('img', { alt: `微信登录二维码（第 ${attempt.qrGeneration} 代）`, src: url }));
          } else if (!url && document.contains(frame)) {
            mount(frame, h('span', { class: 'text-small' }, '二维码暂不可用'));
          }
        });
      } else {
        frame.append(h('div', { class: 'qr-mask' }, '此登录方式不提供二维码图片，请在手机上确认'));
      }
      wrap.append(
        h('div', { class: 'stage-icon' }, icon(state === 'awaiting_scan' ? 'qr' : 'phone')),
        h('p', { class: 'stage-title' }, title),
        h('p', { class: 'stage-sub' }, state === 'awaiting_scan'
          ? '请使用微信手机端扫描下方二维码。二维码由原生后端签发，过期后按刷新策略更新。'
          : '手机已扫码或待确认，请在微信手机端完成确认。确认期间不会替换当前验证挑战。'),
        frame,
        h('p', { class: 'text-small' },
          `操作 ID ${attempt.id} · 二维码第 ${attempt.qrGeneration ?? '—'} 代`,
          expiresIn !== null && h('span', { class: 'countdown-ring' }, ` · 约 ${expiresIn} 秒后过期`)),
        expiresIn !== null && h('div', { class: 'progress-bar', style: 'width:min(240px,70vw)', ariaHidden: 'true' },
          h('div', { class: 'fill', style: `width:${Math.min(100, expiresIn / (snap.intent ? 180 : 180) * 100)}%` })));
    } else if (state === 'starting' || state === 'resuming' || state === 'authenticating') {
      wrap.append(
        h('div', { class: 'stage-icon' }, h('span', { class: 'spinner', ariaHidden: 'true' })),
        h('p', { class: 'stage-title' }, title),
        h('p', { class: 'stage-sub' }, state === 'authenticating'
          ? '手机已确认，正在完成登录与资料装载。此阶段请勿重复操作。'
          : state === 'resuming' ? '正在检查本机保存的登录信任，可能需要手机确认。' : '登录操作已被接受，正在启动。'));
    } else if (state === 'succeeded') {
      wrap.append(
        h('div', { class: 'stage-icon', style: 'color:var(--ok)' }, icon('ok')),
        h('p', { class: 'stage-title' }, snap.confirmedOnline ? '登录成功且已确认在线' : '登录操作完成'),
        h('p', { class: 'stage-sub' }, snap.confirmedOnline
          ? '已重新读取账号状态并确认 authenticated=true 且连接在线。'
          : '原生报告操作成功，但账号在线状态尚未重新核验完成；请以账号状态为准。'));
    } else {
      // 终止/异常状态
      const msgs = {
        needs_login: '没有可用的本机登录信任，需要显式发起扫码登录。',
        expired: '登录挑战已过期。二维码已作废，请发起新的登录尝试。',
        rejected: '登录已在手机端被拒绝或取消。',
        cancelled: '登录操作已取消。如取消发生在确认过程中，账号可能仍处于已认证状态，请以账号状态为准。',
        failed: `登录失败${attempt.code ? `（${attempt.code}）` : ''}。不会自动重新尝试。`,
      };
      if (attempt.authenticationMayBeActive || attempt.authenticationAcceptedButNotInstalled) {
        msgs[state] = (msgs[state] || '') + ' 注意：原生提示认证可能已生效或已被接受但未安装，请先核对账号状态再决定是否重新登录。';
      }
      wrap.append(
        h('div', { class: 'stage-icon', style: state === 'needs_login' ? '' : 'color:var(--warn)' }, icon(state === 'failed' || state === 'rejected' ? 'error' : 'warn')),
        h('p', { class: 'stage-title' }, title),
        h('p', { class: 'stage-sub' }, msgs[state] || '操作已结束。'));
    }

    // 操作按钮
    if (snap.canRefresh && (state === 'awaiting_scan' || TERMINAL.has(state))) {
      btns.push(h('button', {
        class: 'btn btn-outline btn-sm',
        onClick: async e => {
          const yes = await confirmDialog({
            title: '刷新二维码',
            body: '将取消当前登录尝试并开始一次新的扫码登录。手机确认中的操作不会被替换。',
            confirmLabel: '开始新二维码',
          });
          if (!yes) return;
          e.target.disabled = true;
          try {
            const snap2 = await api.post('/api/login/refresh', {
              requestId: uuid(), attemptId: attempt.id, generation: attempt.qrGeneration ?? 1,
            });
            if (qrObjectUrl) { URL.revokeObjectURL(qrObjectUrl); qrObjectUrl = null; }
            currentSnap = snap2;
            renderSnapshot(snap2);
            schedule(1500);
          } catch (err) { toast('error', friendlyError(err)); e.target.disabled = false; }
        },
      }, '刷新二维码'));
    }
    if (snap.canCancel && attempt && !TERMINAL.has(state)) {
      btns.push(h('button', {
        class: 'btn btn-danger-soft btn-sm',
        onClick: async e => {
          const inApproval = state === 'awaiting_approval' || state === 'authenticating';
          const yes = await confirmDialog({
            title: '取消登录尝试',
            body: inApproval
              ? '手机确认/认证过程中的取消可能无法撤销已接受的认证。取消后将重新读取账号状态。确定继续？'
              : '将取消当前登录尝试，二维码立即作废。此操作不会退出已登录的微信。',
            confirmLabel: '取消登录尝试', danger: true,
          });
          if (!yes) return;
          e.target.disabled = true;
          try {
            const snap2 = await api.post('/api/login/cancel', { attemptId: attempt.id });
            currentSnap = snap2;
            renderSnapshot(snap2);
          } catch (err) { toast('error', friendlyError(err)); e.target.disabled = false; }
        },
      }, '取消登录'));
    }
    if (btns.length) wrap.append(h('div', { class: 'btn-row', style: 'justify-content:center' }, btns));
    return wrap;
  }

  // ===== 发起登录表单 =====
  const strategy = { value: 'auto' };
  const startBtn = h('button', { class: 'btn btn-primary', type: 'submit' }, '开始登录');
  const strategySeg = h('div');
  function renderStrategySeg() {
    mount(strategySeg, segmented({
      ariaLabel: '登录策略',
      options: [
        { value: 'auto', label: '自动（优先已保存会话）' },
        { value: 'saved-device', label: '仅已保存设备（不出二维码）' },
        { value: 'qr', label: '扫码登录' },
      ],
      value: strategy.value,
      onChange: v => { strategy.value = v; renderStrategySeg(); },
    }));
  }
  renderStrategySeg();
  // 进行中不可重复发起；终止/无操作时可显式发起新登录
  function updateStartAvailability(snap) {
    const state = snap?.attempt?.state;
    const active = !!snap?.attempt && !TERMINAL.has(state) && KNOWN_STATES.has(state);
    startBtn.disabled = active;
    startBtn.textContent = active ? '登录进行中…' : snap?.attempt && TERMINAL.has(state) ? '发起新的登录' : '开始登录';
  }
  const startForm = h('form', {
    class: 'stack',
    onSubmit: async e => {
      e.preventDefault();
      startBtn.disabled = true;
      startBtn.replaceChildren(h('span', { class: 'spinner', ariaHidden: 'true' }), ' 正在发起…');
      try {
        const snap = await api.post('/api/login/start', { requestId: uuid(), strategy: strategy.value });
        currentSnap = snap;
        renderSnapshot(snap);
        schedule(1500);
      } catch (err) {
        toast('error', friendlyError(err));
      } finally {
        updateStartAvailability(currentSnap);
      }
    },
  },
    h('h3', null, '发起登录'),
    h('div', { class: 'field' },
      h('span', { class: 'field-label', id: 'strategy-label' }, '登录策略'),
      strategySeg),
    h('p', { class: 'text-small' },
      '超时与二维码刷新策略使用系统设置中的登录参数。'),
    h('div', null, startBtn));

  // ===== 账号维护（断开 / 本地退出）=====
  const maint = h('div', { class: 'stack' },
    h('h3', null, '账号维护'),
    h('p', { class: 'text-small' },
      '断开连接保留本机登录信任，可随时重连；本地退出仅清除本机认证状态，不请求远端撤销，也不删除任何历史数据。执行前会先停止网关。'),
    h('div', { class: 'btn-row' },
      h('button', {
        class: 'btn btn-outline btn-sm',
        onClick: async e => {
          const yes = await confirmDialog({
            title: '断开微信连接',
            body: '将停止网关并断开当前账号连接，本机登录信任保留，之后可以重新连接。不会删除历史数据。',
            confirmLabel: '断开连接',
          });
          if (!yes) return;
          e.target.disabled = true;
          try {
            await api.post('/api/account/disconnect', {});
            toast('success', '已断开（信任保留）');
            refresh();
          } catch (err) { toast('error', friendlyError(err)); e.target.disabled = false; }
        },
      }, '断开连接（保留信任）'),
      h('button', {
        class: 'btn btn-danger-soft btn-sm',
        onClick: async e => {
          const yes = await confirmDialog({
            title: '本地退出登录',
            body: '将停止网关并清除本机认证状态。这不是远端撤销，服务器侧不会收到退出请求；历史数据与映射全部保留。确定继续？',
            confirmLabel: '本地退出', danger: true, requireText: '本地退出',
          });
          if (!yes) return;
          e.target.disabled = true;
          try {
            const r = await api.post('/api/account/logout-local', { confirm: true });
            toast('success', r.serverRevocation === 'not_requested' ? '已本地退出（未请求远端撤销）' : '已本地退出');
            refresh();
          } catch (err) { toast('error', friendlyError(err)); e.target.disabled = false; }
        },
      }, '本地退出登录')));

  const body = h('div', { class: 'stack-lg' }, stageBox, h('hr', { class: 'divider' }), startForm, h('hr', { class: 'divider' }), maint);
  refresh({ immediate: true });
  return card({ title: '微信登录', desc: '通过原生后端发起、跟踪与维护微信登录', children: body });
}
