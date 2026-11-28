// 格式化工具
let timeFormat = '24h';
export function setTimeFormat(f) { timeFormat = f === '12h' ? '12h' : '24h'; }

export function fmtTime(value) {
  if (value === null || value === undefined) return '—';
  const d = typeof value === 'number' ? new Date(value * (value < 1e12 ? 1000 : 1)) : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('zh-CN', { hour12: timeFormat === '12h', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
export function fmtDateTime(value) {
  if (value === null || value === undefined) return '—';
  const d = typeof value === 'number' ? new Date(value * (value < 1e12 ? 1000 : 1)) : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { hour12: timeFormat === '12h' });
}
export function fmtDuration(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const s = Math.floor(seconds);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} 天 ${h} 小时`;
  if (h > 0) return `${h} 小时 ${m} 分`;
  if (m > 0) return `${m} 分 ${s % 60} 秒`;
  return `${s} 秒`;
}
export function fmtBytes(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KiB', 'MiB', 'GiB'];
  let v = n, i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
  return `${v.toFixed(1)} ${units[i]}`;
}
export function fmtCount(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return String(n);
}
export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map(x => x.toString(16).padStart(2, '0'));
  return `${hex.slice(0,4).join('')}-${hex.slice(4,6).join('')}-${hex.slice(6,8).join('')}-${hex.slice(8,10).join('')}-${hex.slice(10).join('')}`;
}
// 网关状态中文映射
export const GATEWAY_STATE = {
  unconfigured: '未配置', stopped: '已停止', starting: '启动中',
  running: '运行中', blocked: '已阻塞', error: '错误',
};
export const LOGIN_STATE = {
  starting: '正在启动', resuming: '检查已保存的会话', awaiting_scan: '等待扫码',
  awaiting_approval: '等待手机确认', authenticating: '正在完成登录', succeeded: '登录成功',
  needs_login: '需要重新登录', expired: '已过期', rejected: '已被拒绝',
  cancelled: '已取消', failed: '登录失败',
};
export const CONNECTION_STATE = {
  online: '在线', reconnecting: '重连中', disconnected: '离线',
};
