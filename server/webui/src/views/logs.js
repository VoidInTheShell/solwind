// 日志：脱敏日志流（level/code），游标增量拉取，级别筛选、自动滚动、换行偏好
import { h, mount, card, notice } from '../lib/dom.js';
import { api, friendlyError } from '../lib/api.js';
import { app } from '../lib/state.js';
import { fmtTime } from '../lib/format.js';
import { createLogView, logLine } from '../lib/log-view.js';

const LEVELS = ['debug', 'info', 'warn', 'error'];
let timer = null;

export function renderLogs(root) {
  stopTimer();
  const prefs = () => app.preferences?.preferences?.logs || { levels: ['info', 'warn', 'error'], autoScroll: true, wrap: true };
  const state = { cursor: 0, seen: new Map(), truncated: false, error: null };

  const levelInputs = [];
  const levelChecks = LEVELS.map((lv, i) => {
    const cb = h('input', {
      type: 'checkbox', checked: prefs().levels.includes(lv),
      onChange: () => { prefs().levels = levelInputs.map((c, j) => c.checked ? LEVELS[j] : null).filter(Boolean); draw(); saveLogPrefs(); },
    });
    levelInputs.push(cb);
    return h('label', { class: 'check-row', style: 'min-height:36px;padding:2px 0' }, cb,
      h('span', { class: 'check-text' }, h('span', { class: `log-level l-${lv}` }, lv)));
  });
  const autoScrollCb = h('input', { type: 'checkbox', checked: prefs().autoScroll, onChange: e => { prefs().autoScroll = e.target.checked; saveLogPrefs(); } });
  const wrapCb = h('input', {
    type: 'checkbox', checked: prefs().wrap,
    onChange: e => { prefs().wrap = e.target.checked; document.documentElement.dataset.logWrap = String(e.target.checked); saveLogPrefs(); },
  });

  const logView = createLogView('运行日志');
  const statusLine = h('p', { class: 'text-small', role: 'status' }, '正在读取日志…');
  const loadMoreBtn = h('button', {
    class: 'btn btn-outline btn-sm',
    onClick: () => poll(true),
  }, '立即刷新');

  mount(root, h('div', { class: 'stack-lg' },
    notice('info', null, '日志仅包含脱敏代码与时间，绝不包含令牌、消息正文或聊天内容。保留条数受系统设置限制。'),
    card({
      title: '运行日志', desc: '按时间顺序的服务端日志（增量拉取）',
      actions: [loadMoreBtn],
      children: h('div', { class: 'stack' },
        h('div', { class: 'btn-row', role: 'group', ariaLabel: '日志级别筛选' }, levelChecks),
        logView, statusLine),
    }),
    card({
      title: '日志偏好',
      children: h('div', { class: 'stack' },
        h('label', { class: 'check-row' }, autoScrollCb, h('span', { class: 'check-text' },
          h('span', { class: 'field-label' }, '自动滚动到最新'), h('span', { class: 'field-hint' }, '仅在已位于底部时跟随新行，不抢走阅读位置'))),
        h('label', { class: 'check-row' }, wrapCb, h('span', { class: 'check-text' },
          h('span', { class: 'field-label' }, '自动换行'), h('span', { class: 'field-hint' }, '关闭后长行横向滚动')))),
    })));

  async function saveLogPrefs() {
    const p = app.preferences;
    if (!p) return;
    try {
      const r = await api.put('/api/preferences', { revision: p.revision, preferences: p.preferences });
      p.revision = r.revision;
    } catch { /* 偏好保存失败不打断日志查看 */ }
  }

  async function poll(manual = false) {
    try {
      const r = await api.get(`/api/logs?after=${state.cursor}&limit=200`);
      for (const item of r.items || []) {
        state.seen.set(item.id, item);
        state.cursor = Math.max(state.cursor, Number(item.id) || 0);
      }
      if (typeof r.nextCursor === 'number') state.cursor = r.nextCursor;
      state.truncated = !!r.truncated;
      state.error = null;
      draw();
    } catch (e) {
      state.error = e;
      statusLine.textContent = `刷新失败（保留已有日志）：${friendlyError(e)}`;
    } finally {
      schedule();
    }
  }
  function schedule() {
    stopTimer();
    timer = setTimeout(() => { if (!document.hidden) poll(); else schedule(); }, 4000);
  }
  function stopTimer() { if (timer) { clearTimeout(timer); timer = null; } }
  const obs = new MutationObserver(() => { if (!document.contains(logView)) { stopTimer(); obs.disconnect(); } });
  obs.observe(document.body, { childList: true, subtree: true });

  function draw() {
    const active = new Set(prefs().levels);
    const items = [...state.seen.values()].filter(i => active.has(i.level)).sort((a, b) => Number(a.id) - Number(b.id));
    const nearBottom = logView.scrollTop + logView.clientHeight >= logView.scrollHeight - 24;
    if (items.length === 0) {
      mount(logView, h('p', { class: 'text-small', style: 'padding:8px' },
        state.seen.size === 0 ? '当前没有日志记录。空列表表示一次成功读取。' : '没有匹配所选级别的日志，请调整筛选。'));
    } else {
      mount(logView, items.map(i => logLine({ time: i.time, level: i.level, content: i.code })));
    }
    statusLine.textContent = state.truncated
      ? `显示最近 ${items.length} 条；更早的日志已被服务端容量策略截断。`
      : `共 ${items.length} 条 · 上次更新 ${fmtTime(Date.now())}`;
    if (prefs().autoScroll && nearBottom) logView.scrollTop = logView.scrollHeight;
  }

  poll();
}
