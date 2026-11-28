import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function invalid(name: string): never { throw new Error(`Invalid configuration: ${name}`); }
function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, min = 1, max = 2147483647) {
  const value = env[name] === undefined ? fallback : Number(env[name]);
  if (!Number.isSafeInteger(value) || value < min || value > max || env[name] === '') invalid(name);
  return value;
}
function secret(env: NodeJS.ProcessEnv, name: string, required = true) {
  if (env[name] && env[`${name}_FILE`]) invalid(`${name}: choose value OR file`);
  let value = env[name] ?? '';
  if (env[`${name}_FILE`]) {
    try { value = readFileSync(env[`${name}_FILE`]!, 'utf8').replace(/\r?\n$/, ''); }
    catch { invalid(`${name}_FILE`); }
  }
  if (required && value.length < 16) invalid(`${name}: use at least 16 characters`);
  if (value.length > 4096 || /[^\x21-\x7e]/.test(value)) invalid(name);
  return value;
}
export function loadConfig(env = process.env) {
  const accountId = env.WECHAT_ACCOUNT_ID;
  if (typeof accountId !== 'string' || !accountId || Buffer.byteLength(accountId) > 256 || /[\x00-\x20\x7f/\\]/.test(accountId)) invalid('WECHAT_ACCOUNT_ID');
  const nativeToken = secret(env, 'WECHAT_TOKEN');
  const accessToken = secret(env, 'ONEBOT_ACCESS_TOKEN');
  const host = env.ONEBOT_HOST ?? '127.0.0.1';
  if (!['127.0.0.1', '::1', '0.0.0.0'].includes(host)) invalid('ONEBOT_HOST');
  const reverseUrl = env.ONEBOT_REVERSE_URL || null;
  if (reverseUrl) {
    let url;
    try { url = new URL(reverseUrl); } catch { invalid('ONEBOT_REVERSE_URL'); }
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) invalid('ONEBOT_REVERSE_URL');
    if (url.protocol === 'ws:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) invalid('ONEBOT_REVERSE_URL: non-loopback requires wss');
  }
  const initialCursor = env.WECHAT_INITIAL_CURSOR ?? null;
  if (initialCursor !== null && !/^\d{1,19}$/.test(initialCursor)) invalid('WECHAT_INITIAL_CURSOR');
  return {
    nativeUrl: env.WECHAT_URL ?? 'http://127.0.0.1:6174/', nativeToken, accountId,
    databasePath: resolve(env.ONEBOT_DB ?? './data/gateway.sqlite'),
    initialCursor, maxPending: integer(env, 'ONEBOT_MAX_PENDING', 10000, 1, 100000),
    sendTimeoutMs: integer(env, 'WECHAT_SEND_TIMEOUT_MS', 30000, 1, 120000),
    requestTimeoutMs: integer(env, 'WECHAT_REQUEST_TIMEOUT_MS', 10000, 1, 120000),
    transports: { host, port: integer(env, 'ONEBOT_PORT', 5700, 0, 65535), accessToken,
      reverseUrl, reverseToken: secret(env, 'ONEBOT_REVERSE_TOKEN', false) || accessToken,
      heartbeatMs: integer(env, 'ONEBOT_HEARTBEAT_MS', 15000, 1000, 120000), reconnectMs: 1000, maxConnections: 32 },
  };
}
