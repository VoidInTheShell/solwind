// 配置读写共享：GET /api/config + PUT，含乐观并发与保存/应用结果
import { api } from './api.js';

let cached = null;
let inflight = null;
export async function loadConfig(force = false) {
  if (cached && !force) return cached;
  if (inflight && !force) return inflight;
  inflight = api.get('/api/config').then(c => { cached = c; inflight = null; return c; }, e => { inflight = null; throw e; });
  return inflight;
}
export function invalidateConfig() { cached = null; }

export async function saveConfig({ revision, config, apply }) {
  const r = await api.put('/api/config', { revision, config, apply: !!apply });
  cached = null;
  return r;
}
export async function applyConfig() {
  const r = await api.post('/api/config/apply', {});
  cached = null;
  return r;
}

// 深比较（忽略键序）
export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  }
  if (typeof a === 'object') {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => deepEqual(a[k], b[k]));
  }
  return false;
}

export function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
export function intIn(v, min, max) {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}
