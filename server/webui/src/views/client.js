// 托管客户端：扫码登录门禁页（无原生配置，打开即得二维码）
import { h, mount, card, icon, stateBadge, notice, skeleton, confirmDialog, toast, dl } from '../lib/dom.js';
import { api, friendlyError } from '../lib/api.js';
import { client, tickClient, onClientTick, pollIntervalMs } from '../lib/state.js';
import { createOnlinePanels } from './online.js';
import { CONNECTION_STATE } from '../lib/format.js';

const CLIENT_TERMINAL = new Set(['expired', 'rejected', 'cancelled', 'failed']);
// 权威客户端状态 → 展示模型（绝不伪造在线）
const STATE_META = {
  unavailable: { icon: 'warn', tone: 'danger', title: '后端暂不可用',
    sub: '后端当前不可用或权限不足。请稍后重新读取。' },
  setup: { icon: 'box', tone: 'warn', title: '正在准备账号',
    sub: '正在初始化账号与登录环境，通常只需几秒钟。' },
  login_required: { icon: 'qr', tone: 'warn', title: '需要微信登录',
    sub: '微信连接已断开或信任已失效，需要重新扫码登录。' },
  starting: { icon: 'clock', tone: 'warn', title: '正在启动登录',
    sub: '登录请求已被接受，正在签发二维码。' },
  awaiting_scan: { icon: 'qr', tone: 'accent', title: '使用微信扫描二维码',
    sub: '打开微信手机端「扫一扫」，扫描下方二维码。二维码由服务端签发，过期后需显式刷新。' },
  awaiting_approval: { icon: 'phone', tone: 'warn', title: '请在手机上确认登录',
    sub: '已扫码。请在微信手机端完成确认；确认期间二维码不会被替换。' },
  authenticating: { icon: 'clock', tone: 'warn', title: '正在完成登录',
    sub: '手机已确认，正在完成认证与装载，请勿重复操作。' },
  online: { icon: 'ok', tone: 'ok', title: '微信已连接',
    sub: '已重新核验账号为已认证且在线。' },
  expired: { icon: 'warn', tone: 'warn', title: '二维码已过期',
    sub: '登录挑战已过期且未自动替换。点击下方按钮显式获取新二维码。' },
  rejected: { icon: 'error', tone: 'danger', title: '登录已被拒绝',
    sub: '登录已在手机端被拒绝或取消。如需要可重新发起。' },
  cancelled: { icon: 'warn', tone: 'warn', title: '登录已取消',
    sub: '登录尝试已取消。账号可能仍处于已认证状态，请以页面显示为准。' },
  failed: { icon: 'error', tone: 'danger', title: '登录失败',
    sub: '登录过程失败，不会自动重试。你可以显式重新发起。' },
  unknown_acceptance: { icon: 'warn', tone: 'warn', title: '登录结果未知',
    sub: '上次登录提交的服务端响应丢失，无法确认是否已创建登录操作。系统不会自动重复提交；你可以重新读取最新状态。' },
  unsupported: { icon: 'warn', tone: 'warn', title: '未知的服务端状态',
    sub: '服务端返回了此版本界面暂不支持的状态。已停止自动操作，请稍后刷新重试。' },
};

export function renderClientGate(root) {
  const box = h('div', { class: 'stack-lg' });
  mount(root, box);
  let qrObjectUrl = null;
  let qrKey = null;         // 当前展示的二维码栅栏 attemptId:generation
  let qrFetching = null;    // 正在拉取的栅栏 key
  let destroyed = false;

  const unsub = onClientTick(() => { if (!destroyed) draw(); });
  const observer = new MutationObserver(() => {
    if (!document.contains(box)) destroy();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    unsub();
    observer.disconnect();
    disposeOnlinePanels();
    if (qrObjectUrl) { URL.revokeObjectURL(qrObjectUrl); qrObjectUrl = null; }
  }

  // 在线面板（身份卡+消息日志），随在线状态创建/销毁
  let onlinePanels = null;
  let onlineRoot = null;
  let onlineAccountId = null;
  function ensureOnlinePanels() {
    const acc = client.data?.account;
    const aid = acc?.id || 'default';
    const nid = acc?.ownUsername || '';
    if (!onlinePanels || onlineAccountId !== `${aid}:${nid}`) {
      disposeOnlinePanels();
      onlineAccountId = `${aid}:${nid}`;
      onlinePanels = createOnlinePanels(aid, nid);
      onlineRoot = onlinePanels.root;
    }
  }
  function disposeOnlinePanels() {
    if (onlinePanels) { onlinePanels.dispose(); onlinePanels = null; onlineRoot = null; onlineAccountId = null; }
  }
  function drawIdentity() { onlinePanels?.drawIdentity(); }
  function drawMessages() { onlinePanels?.drawMessages(); }

  function revokeQr() { if (qrObjectUrl) { URL.revokeObjectURL(qrObjectUrl); qrObjectUrl = null; } qrKey = null; }

  async function load() {
    await tickClient();
    if (!destroyed) draw();
  }
  function ensureQr(attempt, frame) {
    const key = `${attempt.id}:${attempt.qrGeneration}`;
    if (qrKey === key && qrObjectUrl) {
      if (frame && !frame.querySelector('img')) frame.append(h('img', { alt: `微信登录二维码（第 ${attempt.qrGeneration} 代）`, src: qrObjectUrl }));
      return;
    }
    if (qrFetching === key) return;
    qrFetching = key;
    api.qrImage(attempt.id, attempt.qrGeneration).then(url => {
      qrFetching = null;
      if (destroyed) { URL.revokeObjectURL(url); return; }
      const cur = client.data?.login?.attempt;
      if (!cur || `${cur.id}:${cur.qrGeneration}` !== key) { URL.revokeObjectURL(url); return; }
      revokeQr();
      qrObjectUrl = url;
      qrKey = key;
      draw();
    }).catch(() => {
      qrFetching = null;
      // 409/404：只重新读取状态，绝不自动重开登录
      if (!destroyed) tickClient();
    });
  }

  function draw() {
    const c = client.data;
    if (client.error && !c) {
      mount(box, card({ title: '连接状态', children:
        h('div', { class: 'stack' },
          notice('danger', '无法读取客户端状态', friendlyError(client.error)),
          h('div', null, h('button', { class: 'btn btn-outline', onClick: load }, '重新读取'))) }));
      return;
    }
    if (!c) {
      mount(box, card({ children: skeleton(4) }));
      return;
    }
    if (!c.managed) {
      mount(box, card({ children: notice('info', null, '当前模式不提供扫码连接，请使用常规管理页面。') }));
      return;
    }
    const meta = STATE_META[c.state] || STATE_META.unsupported;
    const login = c.login;
    const attempt = login?.attempt;
    const account = c.account;

    const blocks = [];
    // 有缓存但最新读取失败/超时：明确标注旧值，不冒充最新
    if (client.error && c) {
      blocks.push(notice('warn', '最新状态读取失败，显示为最近一次成功结果',
        `${friendlyError(client.error)}。不会自动重试任何登录操作。`));
    }
    const stage = h('div', { class: 'login-stage' },
      h('div', { class: 'stage-icon', style: meta.tone === 'ok' ? 'color:var(--ok)' : meta.tone === 'danger' ? 'color:var(--danger)' : meta.tone === 'accent' ? 'color:var(--accent-strong)' : '' },
        (c.state === 'starting' || c.state === 'authenticating' || c.state === 'setup' || (c.state === 'login_required' && !client.ensured))
          ? h('span', { class: 'spinner', ariaHidden: 'true' }) : icon(meta.icon)),
      h('p', { class: 'stage-title' }, meta.title),
      h('p', { class: 'stage-sub' }, meta.sub),
      c.code && h('p', null, h('code', { class: 'text-small' }, c.code)));

    // ensure 失败：不无限 spinner，给出可读错误与显式重试读取
    if (client.error && (c.state === 'setup' || c.state === 'login_required')) {
      stage.append(
        notice('danger', '自动准备失败', `${friendlyError(client.error)}。不会自动重试；请检查后端服务后重新读取。`),
        h('div', null, h('button', { class: 'btn btn-outline btn-sm', onClick: load }, '重新读取')));
    }

    // 二维码区（仅 awaiting_scan / awaiting_approval 且 qrAvailable）
    if ((c.state === 'awaiting_scan' || c.state === 'awaiting_approval') && attempt?.qrAvailable && attempt.qrGeneration) {
      const frame = h('div', { class: 'qr-frame' });
      if (!(qrKey === `${attempt.id}:${attempt.qrGeneration}` && qrObjectUrl)) {
        frame.append(h('span', { class: 'text-small' }, '正在获取二维码…'));
      }
      stage.append(frame);
      ensureQr(attempt, frame);
      const expiresIn = attempt.expiresAt && login.serverTime
        ? Math.max(0, attempt.expiresAt - Math.floor(Date.parse(login.serverTime) / 1000)) : null;
      stage.append(h('p', { class: 'text-small' },
        `二维码第 ${attempt.qrGeneration} 代`,
        expiresIn !== null && h('span', { class: 'countdown-ring' }, ` · 约 ${expiresIn} 秒后过期`)));
    } else if ((c.state === 'awaiting_scan' || c.state === 'awaiting_approval') && attempt && !attempt.qrAvailable) {
      revokeQr();
      stage.append(h('p', { class: 'text-small' }, '此登录方式不提供二维码图片，请在手机上确认。'));
    } else if (c.state !== 'awaiting_scan' && c.state !== 'awaiting_approval') {
      revokeQr();
    }

    // LAN 提示
    if (attempt?.lanChallenge === 'waiting_for_phone') {
      stage.append(notice('info', '需要手机与本机网络互通',
        '请确认手机与设备处于同一网络且没有隔离策略。'));
    }

    // 操作区
    const actions = h('div', { class: 'btn-row', style: 'justify-content:center' });
    // 终止态：显式刷新（服务端持久化 replacement key，前端不构造 requestId）
    // login_required 且 canStart:false（如在线后掉线、旧 succeeded 终止）同样走显式
    // refresh，绝不自动重放；canStart:true 时由状态层一次性 ensure 处理
    const needsExplicitRefresh = CLIENT_TERMINAL.has(c.state) || (c.state === 'login_required' && !c.canStart);
    if (needsExplicitRefresh) {
      const hasReceipt = !!login?.attempt;
      actions.append(h('button', {
        class: 'btn btn-primary',
        disabled: CLIENT_TERMINAL.has(c.state) && !hasReceipt && !login,
        onClick: async e => {
          const yes = await confirmDialog({
            title: '重新获取二维码',
            body: '将结束旧的登录尝试并开始一次新的扫码登录。',
            confirmLabel: '获取新二维码',
          });
          if (!yes) return;
          e.target.disabled = true;
          try {
            const r = await api.post('/api/client/refresh', {});
            client.data = r;
            client.updatedAt = Date.now();
            client.error = null;
            draw();
          } catch (err) { toast('error', friendlyError(err)); e.target.disabled = false; }
        },
      }, '重新获取二维码'));
      if (!hasReceipt && !login && CLIENT_TERMINAL.has(c.state)) {
        stage.append(h('p', { class: 'text-small' }, '没有可恢复的登录记录；如刷新失败，请重新读取状态。'));
      }
    }
    // 未知接受：只重新读取，不承诺继续原意图、不发 POST
    if (c.state === 'unknown_acceptance') {
      actions.append(h('button', { class: 'btn btn-outline', onClick: load }, '重新读取状态'));
    }
    // 取消：仅活跃尝试
    if (attempt && login?.canCancel && ['starting', 'awaiting_scan', 'awaiting_approval', 'authenticating'].includes(c.state)) {
      actions.append(h('button', {
        class: 'btn btn-danger-soft',
        onClick: async e => {
          const inApproval = c.state === 'awaiting_approval' || c.state === 'authenticating';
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
            await api.post('/api/login/cancel', { attemptId: attempt.id });
            await load();
          } catch (err) { toast('error', friendlyError(err)); e.target.disabled = false; }
        },
      }, '取消登录'));
    }
    if (actions.children.length) stage.append(actions);
    // 暂停自动读取时提供仅 GET 的手动刷新
    if (pollIntervalMs() === 0) {
      stage.append(h('div', null,
        h('button', { class: 'btn btn-ghost btn-sm', onClick: load }, icon('refresh'), ' 手动刷新状态（自动读取已暂停）')));
    }

    // 在线：紧凑身份卡 + 消息日志，不再显示大型成功门禁
    if (c.state === 'online') {
      ensureOnlinePanels();
      blocks.push(onlineRoot);
      drawIdentity();
      drawMessages();
    } else {
      disposeOnlinePanels();
      blocks.push(card({ children: stage, className: 'client-gate' }));
      // 账号信息（有账号且非在线时保留简要状态）
      if (account && account.authenticated) {
        blocks.push(card({
          title: '当前微信账号',
          children: dl([
            ['别名', account.alias || account.id],
            ['微信用户名', account.ownUsername ? h('code', null, account.ownUsername) : '—'],
            ['认证', account.authenticated ? stateBadge('ok', '已认证') : stateBadge('warn', '未认证')],
            ['连接', stateBadge(account.connection === 'online' ? 'ok' : 'info', CONNECTION_STATE[account.connection] || account.connection)],
          ]),
        }));
      }
    }

    mount(box, blocks);
  }

  // 立即用缓存状态绘制（在线缓存立即可见），再在后台读取；GET 停摆也不会白屏
  draw();
  load();
}
