// 在线后的身份卡与微信消息日志（托管客户端）
import { h, mount, icon, badge, notice } from '../lib/dom.js';
import { api, friendlyError } from '../lib/api.js';
import { fmtTime, fmtDateTime } from '../lib/format.js';
import { app, pollIntervalMs } from '../lib/state.js';
import { createLogView, logLine, compareMessageTime } from '../lib/log-view.js';
import { messageFilterControls } from '../lib/message-filter.js';

// 路由内缓存：键 = 认证会话世代 + 账号 ID + 原生微信 ID（ownUsername）。
// 登出/401/换管理员/换微信身份后旧私有数据不可达；同会话重进即时可见（标注时间，不冒充新读）。
const profileCache = new Map();
const messagesCache = new Map();
const MAX_CACHED_ACCOUNTS = 4;
const MAX_MESSAGES = 200;

function cacheKey(accountId, nativeId) {
  return `${app.authEpoch}:${accountId || 'default'}:${nativeId || ''}`;
}
function boundedSet(map, key, value) {
  if (map.size >= MAX_CACHED_ACCOUNTS && !map.has(key)) {
    map.delete(map.keys().next().value); // 最老账号缓存淘汰
  }
  map.set(key, value);
}

// 身份卡 + 消息日志。返回 {root, drawIdentity, drawMessages, dispose, refreshMessages}
export function createOnlinePanels(accountId = 'default', nativeId = '') {
  const root = h('div', { class: 'stack-lg' });
  const key = cacheKey(accountId, nativeId);
  const aborter = new AbortController(); // 路由离开/销毁时中止全部在途读取
  let destroyed = false;
  let profile = profileCache.get(key) || null;
  let profileError = null;
  let avatarFailed = false;
  let drawnIdentityKey = null;
  const cachedMsgs = messagesCache.get(key);
  const msg = {
    items: new Map(cachedMsgs?.items || []),         // id -> item（按 id 去重/更新）
    error: null, lastOk: cachedMsgs?.lastOk || 0, inFlight: null, timer: null,
    origin: cachedMsgs?.origin ?? null, truncated: cachedMsgs?.truncated || false,
  };
  const options = { autoRefresh: true, chat: true, other: true, ...app.preferences?.preferences?.messageLogs };
  const authEpoch = app.authEpoch;
  let preferenceError = null;
  let messageAbort = null;
  let msgGen = 0;
  let profileGen = 0;
  function persistCache() {
    if (destroyed) return;
    boundedSet(profileCache, key, profile);
    boundedSet(messagesCache, key, { items: [...msg.items], lastOk: msg.lastOk, origin: msg.origin, truncated: msg.truncated });
  }

  // ===== 身份卡 =====
  const idCard = h('section', { class: 'card identity-card', ariaLabel: '微信账号身份' });
  const idBody = h('div', { class: 'card-body' });
  idCard.append(h('div', { class: 'card-head' }, h('div', { class: 'card-titles' }, h('h2', null, '微信账号'))), idBody);
  root.append(idCard);

  function drawIdentity() {
    if (destroyed) return;
    if (!profile && !profileError) {
      mount(idBody, h('div', { class: 'stack', ariaHidden: 'true' },
        h('div', { class: 'skeleton sk-line', style: 'width:45%' }), h('div', { class: 'skeleton sk-line', style: 'width:70%' })));
      return;
    }
    if (profileError && !profile) {
      mount(idBody, notice('danger', '资料读取失败', friendlyError(profileError)));
      return;
    }
    const p = profile;
    // 资料未变化时不重挂头像节点（避免每次 tick 重复请求头像）
    const identityKey = `${p.updatedAt}|${p.displayName}|${p.nativeId}|${p.wechatId}|${p.authenticated}|${p.connection}|${avatarFailed}`;
    if (identityKey === drawnIdentityKey && !profileError) return;
    drawnIdentityKey = identityKey;
    const initial = (p.displayName || p.nativeId || '微').slice(0, 1);
    const avatar = avatarFailed
      ? h('span', { class: 'avatar-fallback', ariaHidden: 'true' }, initial)
      : h('img', {
          class: 'avatar-img', src: '/api/client/avatar', alt: '微信头像',
          onError: e => {
            if (avatarFailed) return; // 不重试
            avatarFailed = true;
            e.target.replaceWith(h('span', { class: 'avatar-fallback', ariaHidden: 'true' }, initial));
          },
        });
    mount(idBody,
      profileError && profile && notice('warn', '资料刷新失败，显示最近一次结果', friendlyError(profileError)),
      h('div', { class: 'identity-row' },
        h('span', { class: 'avatar-frame' }, avatar),
        h('div', { class: 'identity-main' },
          h('p', { class: 'identity-name' }, p.displayName || '未获取'),
          h('div', { class: 'identity-badges' },
            p.authenticated ? badge('ok', '已认证') : badge('warn', '未认证'),
            p.connection === 'online' ? badge('ok', '在线') : badge('warn', '连接中断')),
          h('dl', { class: 'dl identity-dl' },
            h('dt', null, '微信号'), h('dd', null, p.wechatId ? h('code', null, p.wechatId) : '未获取'),
            h('dt', null, '微信ID'), h('dd', null, p.nativeId ? h('code', null, p.nativeId) : '未获取')),
          p.profileAvailable === false && h('p', { class: 'text-small' }, '完整资料未获取，以上为基础身份信息。'),
          h('p', { class: 'text-small' }, `资料更新于 ${fmtDateTime(p.updatedAt)}`))));
  }

  async function loadProfile() {
    const gen = ++profileGen;
    try {
      const p = await api.get('/api/client/profile', { signal: aborter.signal });
      if (destroyed || gen !== profileGen) return; // 迟到响应不落盘/不渲染
      profile = p;
      profileError = null;
      persistCache();
    } catch (e) {
      if (destroyed || gen !== profileGen) return;
      if (e && e.name === 'AbortError') return;
      profileError = e;
    }
    if (!destroyed && gen === profileGen) drawIdentity();
  }
  loadProfile();

  // ===== 消息日志 =====
  const logCard = h('section', { class: 'card message-log-card', ariaLabel: '微信消息日志' });
  const logBody = h('div', { class: 'card-body stack' });
  const logStatus = h('p', { class: 'text-small', role: 'status' }, '正在读取消息…');
  const refreshBtn = h('button', { class: 'btn btn-outline btn-sm', onClick: () => loadMessages(true) }, icon('refresh'), ' 刷新');
  const autoRefresh = h('input', { type: 'checkbox', checked: options.autoRefresh, ariaLabel: '自动刷新消息日志', onChange: e => {
    options.autoRefresh = e.target.checked;
    if (!options.autoRefresh) { msgGen++; messageAbort?.abort(); }
    scheduleMessages(); drawMessages(); void saveOptions();
  } });
  const filters = messageFilterControls(options, (key, value) => { options[key] = value; drawMessages(); void saveOptions(); });
  const toolbar = h('div', { class: 'message-log-toolbar' }, filters,
    h('p', { class: 'text-small' }, '仅筛选此处展示，不影响 OneBot。聊天消息包括私聊与群聊；其他消息包括公众号与系统服务消息。最新消息在前。'));
  let savingOptions = false;
  let pendingOptionsSave = false;
  async function saveOptions() {
    if (destroyed) return;
    // 并发保护：进行中的保存未完成时，把这次变更排队，而不是直接丢弃
    if (savingOptions) { pendingOptionsSave = true; return; }
    savingOptions = true;
    // 消息过滤已改为 Switch（input[role=switch]）：必须用 input 选择器，
    // 否则保存期间开关仍可点击，连续切换会丢状态。
    const controls = [autoRefresh, ...filters.querySelectorAll('input')];
    controls.forEach(input => { input.disabled = true; });
    const prefs = app.preferences;
    try {
      if (!prefs) throw new Error('preferences_unavailable');
      const preferences = JSON.parse(JSON.stringify(prefs.preferences));
      preferences.messageLogs = { ...options };
      const result = await api.put('/api/preferences', { revision: prefs.revision, preferences });
      if (destroyed || app.authEpoch !== authEpoch) return;
      app.preferences = { revision: result.revision, preferences: result.preferences || preferences };
      preferenceError = null;
    } catch (error) {
      if (!destroyed) preferenceError = error;
    } finally {
      savingOptions = false;
      controls.forEach(input => { input.disabled = false; });
      drawMessages();
      if (pendingOptionsSave && !destroyed) { pendingOptionsSave = false; void saveOptions(); }
    }
  }
  logCard.append(
    h('div', { class: 'card-head' },
      h('div', { class: 'card-titles' },
        h('h2', null, '微信消息日志'),
        h('p', { class: 'card-desc' }, '最近一次消息目录快照')),
      h('div', { class: 'btn-row' }, h('label', { class: 'check-row' }, autoRefresh, '自动刷新'), refreshBtn)),
    h('div', { class: 'card-body' }, toolbar), logBody, h('div', { class: 'card-foot' }, logStatus));
  root.append(logCard);

  const listEl = createLogView('消息列表', 'message-log-view');

  function sourceLine(m) {
    if (m.chatType === 'group') {
      const g = m.threadName || '群名未获取';
      return `${g}[${m.groupId || m.threadId || ''}]（${m.senderId ?? ''}, ${m.senderName || '微信名未获取'}）`;
    }
    return `${m.senderId ?? '—'}（${m.senderName || '微信名未获取'}）`;
  }

  function msgRow(m) {
    let bodyContent;
    if (m.recalled) bodyContent = h('p', { class: 'msg-text msg-placeholder' }, '消息已撤回');
    else if (m.type === 1 && typeof m.text === 'string') {
      bodyContent = h('p', { class: 'msg-text' }, m.text); // textContent 安全渲染，保留换行
      if (m.textTruncated) bodyContent.append(h('span', { class: 'text-small' }, ' …（已截断）'));
    } else {
      bodyContent = h('p', { class: 'msg-text msg-placeholder' }, `不支持的消息类型（${m.type ?? '未知'}）`);
    }
    const other = m.category === 'other';
    return logLine({ time: m.createdAt, level: other ? 'debug' : 'info',
      label: other ? '其他' : m.chatType === 'group' ? '群聊' : '私聊', className: 'msg-row', id: m.id,
      content: [h('span', { class: 'msg-source' }, sourceLine(m)), bodyContent] });
  }

  function drawMessages() {
    if (destroyed) return;
    const items = [...msg.items.values()]
      .filter(m => m.direction === 'incoming' && options[m.category === 'other' ? 'other' : 'chat'])
      .sort((a, b) => compareMessageTime(b, a));
    if (items.length === 0 && !msg.error) {
      mount(listEl, h('p', { class: 'text-small' }, msg.items.size ? '没有符合当前筛选的消息。' : '当前没有接收到的消息。空列表表示一次成功读取。'));
      mount(logBody, listEl);
    } else if (items.length === 0 && msg.error) {
      mount(logBody, notice('danger', '消息读取失败', friendlyError(msg.error)));
    } else {
      const scroll = listEl.scrollTop;
      const nearTop = scroll < 30;
      const oldFirst = listEl.firstElementChild?.dataset?.mid;
      const anchor = oldFirst ? listEl.firstElementChild.getBoundingClientRect().top : 0;
      mount(listEl, items.map(msgRow));
      mount(logBody,
        msg.error && notice('warn', '最新读取失败，显示已有消息', friendlyError(msg.error)),
        listEl);
      if (nearTop) listEl.scrollTop = 0;
      else {
        const same = [...listEl.children].find(row => row.dataset.mid === oldFirst);
        listEl.scrollTop = scroll + (same ? same.getBoundingClientRect().top - anchor : 0);
      } // 阅读旧消息时保持锚点，不强制跳回顶部
    }
    logStatus.textContent = [
      msg.lastOk ? `上次成功 ${fmtTime(msg.lastOk)}` : '尚未成功读取',
      msg.origin === 'unknown' ? '已获取/来源未区分' : (msg.origin ? `来源 ${msg.origin}` : null),
      msg.truncated ? '仅显示最近窗口' : null,
      !options.autoRefresh || pollIntervalMs() === 0 ? '自动读取已暂停' : `自动刷新 ${pollIntervalMs() / 1000}秒`,
      `显示 ${items.length} 条 / 已缓存 ${msg.items.size} 条`,
      preferenceError ? `偏好保存失败（本页已生效）：${friendlyError(preferenceError)}` : null,
    ].filter(Boolean).join(' · ');
  }

  async function loadMessages(manual = false) {
    if (destroyed || msg.inFlight) return;
    if (!manual && (document.hidden || !options.autoRefresh || pollIntervalMs() === 0)) return;
    const gen = msgGen;
    messageAbort = new AbortController();
    msg.inFlight = (async () => {
      try {
        const r = await api.get('/api/client/messages?limit=50', { signal: messageAbort.signal });
        if (gen !== msgGen || destroyed) return; // 迟到响应不改动/不落盘
        for (const m of r.items || []) msg.items.set(m.id, m);
        // Map 与持久缓存按时间序裁剪到 ≤200（保留最新；Map 插入序不等于消息时间序）
        if (msg.items.size > MAX_MESSAGES) {
          const sorted = [...msg.items.values()].sort(compareMessageTime);
          msg.items = new Map(sorted.slice(-MAX_MESSAGES).map(m => [m.id, m]));
        }
        msg.origin = (r.items || []).some(m => m.origin === 'unknown') ? 'unknown' : (r.items || [])[0]?.origin ?? null;
        msg.truncated = !!r.truncated;
        msg.error = null;
        msg.lastOk = Date.now();
        persistCache();
      } catch (e) {
        if (gen !== msgGen || destroyed) return;
        if (e && e.name === 'AbortError') return;
        msg.error = e;
      } finally {
        msg.inFlight = null;
        drawMessages();
      }
    })();
    return msg.inFlight;
  }

  function scheduleMessages() {
    if (msg.timer) { clearTimeout(msg.timer); msg.timer = null; }
    if (destroyed) return;
    const ms = pollIntervalMs();
    if (ms === 0 || !options.autoRefresh) return; // 0 = 暂停自动读取，保留手动刷新
    const gen = msgGen;
    msg.timer = setTimeout(async function loop() {
      if (destroyed || gen !== msgGen) return;
      await loadMessages();
      if (!destroyed && gen === msgGen && options.autoRefresh && pollIntervalMs() > 0) msg.timer = setTimeout(loop, pollIntervalMs());
    }, ms);
  }

  const onVisible = () => { if (!document.hidden) scheduleMessages(); };
  document.addEventListener('visibilitychange', onVisible);

  loadMessages(true); // 首次进入立即读取一次
  scheduleMessages();

  function dispose() {
    if (destroyed) return;
    destroyed = true;
    msgGen++;
    profileGen++;
    aborter.abort(); // 中止全部在途读取
    messageAbort?.abort();
    if (msg.timer) { clearTimeout(msg.timer); msg.timer = null; }
    document.removeEventListener('visibilitychange', onVisible);
  }

  return { root, drawIdentity, drawMessages, dispose, refreshMessages: () => loadMessages(true), _msg: msg, _aborter: aborter };
}
