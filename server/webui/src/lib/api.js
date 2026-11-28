// 同源 API 客户端：Cookie 会话 + CSRF 头，绝不使用 localStorage 存放凭据
let csrfToken = null;
export function setCsrf(token) { csrfToken = token; }
export function getCsrf() { return csrfToken; }

export class ApiError extends Error {
  constructor(status, code, message, fields) {
    super(message || code || `请求失败（HTTP ${status}）`);
    this.status = status; this.code = code || 'unknown'; this.fields = fields || null;
  }
}

// 友好错误文案（固定安全文案，不渲染后端任意文本之外的信息）
const CODE_TEXT = {
  invalid_request: '请求内容无效', validation_failed: '字段校验未通过',
  unauthenticated: '会话已失效，请重新登录', session_expired: '会话已过期，请重新登录',
  forbidden: '当前请求被安全策略拒绝（来源或 CSRF 校验失败）',
  not_found: '请求的资源不存在', conflict: '数据已被其他人修改，请刷新后重试',
  revision_conflict: '配置版本已变化，请刷新后重试',
  throttled: '尝试过于频繁，请稍后再试', rate_limited: '尝试过于频繁，请稍后再试',
  native_unavailable: '无法连接原生后端', native_error: '原生后端返回错误',
  unavailable: '服务暂不可用', bootstrap_token_invalid: '引导令牌无效或已被使用',
  password_too_weak: '密码强度不足（至少 12 个字符）',
  login_throttled: '登录尝试过于频繁，请稍后再试',
  operation_in_progress: '账号已有进行中的登录操作',
  idempotency_conflict: '幂等请求冲突',
  login_challenge_superseded: '二维码已被更新', login_challenge_unavailable: '二维码不可用',
  already_initialized: '系统已完成初始化',
};
export function friendlyError(err) {
  if (!(err instanceof ApiError)) return '网络连接失败，请确认管理服务正在运行';
  return CODE_TEXT[err.code] || err.message || `操作失败（${err.code}）`;
}

async function request(method, path, body, opts = {}) {
  const headers = { 'Accept': 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  // 有界超时（默认 15s）：停摆的 GET 不会永久挂起共享 in-flight；
  // 调用方 signal（如路由销毁中止）与超时同时生效
  let signal = opts.signal;
  const timeoutSignal = (typeof AbortSignal !== 'undefined' && AbortSignal.timeout)
    ? AbortSignal.timeout(opts.timeout ?? 15000) : null;
  if (signal && timeoutSignal) {
    if (AbortSignal.any) signal = AbortSignal.any([signal, timeoutSignal]);
    else {
      const c = new AbortController();
      signal.addEventListener('abort', () => c.abort(signal.reason));
      timeoutSignal.addEventListener('abort', () => c.abort(timeoutSignal.reason));
      signal = c.signal;
    }
  } else if (!signal) signal = timeoutSignal;
  let res;
  try {
    res = await fetch(path, {
      method, headers, credentials: 'same-origin',
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (e) {
    if (e && e.name === 'AbortError' && opts.signal) throw e;
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw new ApiError(0, 'request_timeout', '请求超时');
    }
    throw new ApiError(0, 'network_error', null);
  }
  if (res.status === 204) return null;
  let data = null;
  const text = await res.text();
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  if (!res.ok) {
    const err = (data && data.error) || {};
    throw new ApiError(res.status, err.code, err.message, err.fields);
  }
  return data;
}

export const api = {
  get: (p, opts) => request('GET', p, undefined, opts),
  post: (p, body = {}, opts) => request('POST', p, body, opts),
  put: (p, body = {}, opts) => request('PUT', p, body, opts),
  // 二维码图像：同源 Cookie 鉴权获取，无 URL 令牌
  async qrImage(attemptId, generation, signal) {
    const url = `/api/login/qr?attemptId=${encodeURIComponent(attemptId)}&generation=${encodeURIComponent(String(generation))}`;
    const timeoutSignal = (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(15000) : null;
    if (signal && timeoutSignal) {
      if (AbortSignal.any) signal = AbortSignal.any([signal, timeoutSignal]);
      else { const c = new AbortController(); signal.addEventListener('abort', () => c.abort(signal.reason)); timeoutSignal.addEventListener('abort', () => c.abort(timeoutSignal.reason)); signal = c.signal; }
    } else if (!signal) signal = timeoutSignal;
    const res = await fetch(url, { credentials: 'same-origin', signal });
    if (!res.ok) {
      let code = `http_${res.status}`;
      try { const d = await res.json(); if (d && d.error && d.error.code) code = d.error.code; } catch {}
      throw new ApiError(res.status, code, null);
    }
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },
};
