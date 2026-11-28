// The same bounded log surface and entry layout for runtime codes and messages.
import { h } from './dom.js';
import { fmtTime } from './format.js';

export function createLogView(label, className = '') {
  return h('div', { class: `log-view ${className}`.trim(), role: 'log', ariaLabel: label, tabindex: '0' });
}
export function logLine({ time, level = 'info', label = level, content, className = '', id }) {
  return h('div', { class: `log-line ${className}`.trim(), ...(id === undefined ? {} : { dataset: { mid: id } }) },
    h('span', { class: 'log-time' }, fmtTime(time)),
    h('span', { class: `log-level l-${level}` }, label),
    h('code', { class: 'log-code' }, content));
}
export function compareMessageTime(a, b) {
  const time = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : -Infinity;
  const x = time(a.createdAt), y = time(b.createdAt);
  return (x === y ? 0 : x < y ? -1 : 1) || String(a.id).localeCompare(String(b.id));
}
