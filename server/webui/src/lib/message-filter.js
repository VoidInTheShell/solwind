import { h } from './dom.js';

// 两类消息的包含/排除：语义是二元开关，用 Switch 而非下拉。
// 日志页（显示/隐藏）与 OneBot 全局过滤（转发/不转发）共用同一结构，仅标签用词不同。
export function messageFilterControls(value, onChange, { global = false } = {}) {
  const modes = [
    ['chat', global ? '转发聊天消息' : '显示聊天消息'],
    ['other', global ? '转发其他消息' : '显示其他消息'],
  ];
  return h('div', { class: 'field-cols message-filters', role: 'group', ariaLabel: global ? '全局消息过滤' : '消息日志过滤' },
    ...modes.map(([key, label]) => {
      const checked = value[key] !== false;
      const input = h('input', {
        type: 'checkbox', role: 'switch', checked,
        ariaLabel: label,
        onChange: e => onChange(key, e.target.checked),
      });
      return h('div', { class: 'filter-switch' },
        h('span', { class: 'switch' }, input, h('span', { class: 'track', 'aria-hidden': 'true' })),
        h('span', { class: 'filter-switch-label' }, label));
    }));
}
