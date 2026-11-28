import { validateEndpoint } from '../config/legacy.ts';
import { safeAvatar } from '../panel/avatar.ts';
import { ManagerError, fail, plain, safeText } from '../runtime/private-files.ts';
import { nativeErrorPolicy } from './client.ts';

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const NATIVE_CODES = new Set(['unauthorized', 'forbidden', 'owner_token_required', 'account_not_found', 'not_found',
  'operation_in_progress', 'idempotency_conflict', 'invalid_request', 'account_alias_conflict', 'auth_required',
  'login_challenge_superseded', 'login_challenge_unavailable', 'account_identity_mismatch', 'account_device_mismatch',
  'account_database_password_mismatch', 'profile_identity_unavailable', 'profile_keys_unavailable', 'profile_database_unavailable',
  'profile_changed_during_login', 'profile_resource_limit', 'profile_cipher_unavailable', 'profile_io_failed', 'profile_unavailable',
  'idempotency_key_expired', 'operation_expired', 'media_queue_full', 'media_cancelled', 'voice_cancelled', 'media_job_not_retryable']);
export class ManagerNativeError extends ManagerError {
  nativeStatus: number; retryable!: boolean; retryWithBackoff!: boolean; cancelled!: boolean;
  constructor(code: string, nativeStatus = 0) {
    super(code, nativeStatus === 409 ? 409 : 502);
    this.nativeStatus = nativeStatus;
    Object.assign(this, nativeErrorPolicy(code, nativeStatus));
  }
}
function invalid(): never { throw new ManagerNativeError('native_invalid_response'); }
const string = (value: unknown, max = 256, empty = false): value is string => typeof value === 'string' && value.isWellFormed() &&
  (empty || value.length > 0) && Buffer.byteLength(value) <= max && !/[\x00-\x1f\x7f-\x9f]/.test(value);
export function nativeIdentifier(value: unknown) {
  if (!string(value) || value === '.' || value === '..' || /[/\\]/.test(value)) fail('invalid_request');
  return encodeURIComponent(value);
}
export function safeAccount(input: unknown, expectedId?: string) {
  const value = input as Record<string, unknown>;
  if (!plain(value) || !string(value.id) || (expectedId !== undefined && value.id !== expectedId) ||
    !(value.alias === undefined || value.alias === null || string(value.alias)) ||
    !(value.ownUsername === undefined || value.ownUsername === null || string(value.ownUsername, 512)) ||
    typeof value.authenticated !== 'boolean' || !['online', 'reconnecting', 'disconnected'].includes(value.connection as string)) invalid();
  return { id: value.id, alias: value.alias ?? null, ownUsername: value.ownUsername ?? null,
    authenticated: value.authenticated, connection: value.connection };
}
const META = new Set(['attempt_deadline', 'temporary_transport_failure', 'no_usable_saved_trust', 'operation_interrupted',
  'login_lan_challenge_failed', 'login_poll_failed', 'login_failed', 'auth_required', 'waiting_for_phone',
  'active', 'saved_device', 'official_saved_device', 'active_or_renewed', 'approved_login',
  'account_identity_mismatch', 'account_database_password_mismatch', 'account_device_mismatch', 'profile_identity_unavailable',
  'profile_database_password_required', 'profile_saved_key_info_unavailable', 'profile_network_routing_unavailable',
  'profile_keys_unavailable', 'profile_database_unavailable', 'profile_changed_during_login', 'profile_resource_limit',
  'profile_cipher_unavailable', 'profile_io_failed', 'profile_unavailable']);
const metadata = (value: unknown) => typeof value === 'string' && META.has(value) ? value : null;
export function safeOperation(input: unknown, accountId: string, expectedId?: string) {
  const value = input as Record<string, unknown>;
  if (!plain(value) || value.kind !== 'login' || !string(value.id) || value.accountId !== accountId ||
    (expectedId !== undefined && value.id !== expectedId) || !string(value.state, 80) || !/^[a-z][a-z0-9_]*$/.test(value.state) ||
    !string(value.updatedAt, 64) || !Number.isFinite(Date.parse(value.updatedAt)) || !plain(value.result)) invalid();
  const result = value.result as { qrGeneration?: number; expiresAt?: number; qrAvailable?: boolean; [key: string]: unknown };
  if (result.qrGeneration !== undefined && (!Number.isSafeInteger(result.qrGeneration) || result.qrGeneration < 1 || result.qrGeneration > 4)) invalid();
  if (result.expiresAt !== undefined && (!Number.isSafeInteger(result.expiresAt) || result.expiresAt < 0 || result.expiresAt > 4294967295)) invalid();
  if (result.qrAvailable !== undefined && typeof result.qrAvailable !== 'boolean') invalid();
  for (const name of ['authenticationMayBeActive', 'authenticationAcceptedButNotInstalled']) {
    if (result[name] !== undefined && typeof result[name] !== 'boolean') invalid();
  }
  const imageState = value.state === 'awaiting_scan' || value.state === 'awaiting_approval';
  if (result.qrAvailable === true && (!result.qrGeneration || result.expiresAt === undefined)) invalid();
  return { id: value.id, accountId, state: value.state, updatedAt: value.updatedAt,
    qrGeneration: result.qrGeneration ?? null, expiresAt: result.expiresAt ?? null,
    qrAvailable: imageState && result.qrAvailable === true,
    lanChallenge: metadata(result.lanChallenge), reason: metadata(result.reason), code: metadata(result.code), method: metadata(result.method),
    authenticationMayBeActive: result.authenticationMayBeActive === true,
    authenticationAcceptedButNotInstalled: result.authenticationAcceptedButNotInstalled === true };
}
export class ManagerNative {
  #base: string; #token: string; #timeoutMs: number; #signal: AbortSignal | undefined;
  constructor({ url, token, timeoutMs = 10000, signal }: { url: string; token: string; timeoutMs?: number; signal?: AbortSignal }) {
    try { this.#base = validateEndpoint(url, { field: 'native.url' }); } catch { fail('invalid_settings', 400, ['native.url']); }
    if (!this.#base.endsWith('/')) this.#base += '/';
    safeText(token, 4096);
    if (token.length < 16 || /[^\x21-\x7e]/.test(token)) fail('native_unconfigured', 503);
    if (new URL(this.#base).protocol === 'https:' && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') fail('invalid_settings', 400, ['native.url']);
    this.#token = token; this.#timeoutMs = timeoutMs; this.#signal = signal;
  }
  async request(path: string, { method = 'GET', body, key, png = false, image = false }: { method?: string; body?: unknown; key?: string; png?: boolean; image?: boolean } = {}): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs); timer.unref();
    const signal = this.#signal ? AbortSignal.any([controller.signal, this.#signal]) : controller.signal;
    let response, reader;
    try {
      response = await fetch(new URL(path, this.#base), { method, redirect: 'manual', signal,
        headers: { Authorization: `Bearer ${this.#token}`, Accept: png ? 'image/png' : image ? 'image/png, image/jpeg, image/webp, image/gif' : 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(key ? { 'Idempotency-Key': key } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body) });
      if (response.status >= 300 && response.status < 400) throw new ManagerNativeError('native_redirect_forbidden', response.status);
      const limit = (png || image) && response.ok ? 4 * 1024 * 1024 : 1024 * 1024;
      const length = response.headers.get('content-length');
      if (length && (!/^\d+$/.test(length) || BigInt(length) > BigInt(limit))) invalid();
      reader = response.body?.getReader();
      const chunks = []; let size = 0;
      while (reader) {
        const { value, done } = await reader.read();
        if (done) break;
        if ((size += value.byteLength) > limit) invalid();
        chunks.push(value);
      }
      const bytes = Buffer.concat(chunks, size);
      if (!response.ok) {
        let result: unknown;
        try { result = JSON.parse(bytes.toString('utf8')); } catch { /* Only fixed codes can cross this boundary. */ }
        const code = plain(result) && plain(result.error) ? result.error.code : undefined;
        throw new ManagerNativeError(typeof code === "string" && NATIVE_CODES.has(code) ? code : 'native_request_failed', response.status);
      }
      if (png) {
        if (!/^image\/png(?:;|$)/i.test(response.headers.get('content-type') ?? '') || bytes.length < 33 ||
          !bytes.subarray(0, 8).equals(PNG) || bytes.subarray(12, 16).toString('ascii') !== 'IHDR' ||
          bytes.readUInt32BE(16) < 1 || bytes.readUInt32BE(20) < 1 || bytes.readUInt32BE(16) > 1040 || bytes.readUInt32BE(20) > 1040) invalid();
        return bytes;
      }
      if (image) return safeAvatar(bytes, response.headers.get('content-type'));
      if (!/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) invalid();
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (text.includes(this.#token)) invalid();
        return JSON.parse(text);
      } catch { invalid(); }
    } catch (error) {
      if (error instanceof ManagerError) throw error;
      throw new ManagerNativeError(signal.aborted ? 'native_timeout' : 'native_unavailable');
    } finally {
      clearTimeout(timer);
      await reader?.cancel().catch(() => {});
      if (!reader) await response?.body?.cancel().catch(() => {});
    }
  }
  async status() {
    const value = await this.request('v1/status');
    if (!plain(value) || !string(value.serverId) || value.state !== 'ready' || (value.version as Record<string, unknown>)?.product !== 'agent-wechat' ||
      (value.version as Record<string, unknown>)?.backend !== 'native' || (value.version as Record<string, unknown>)?.apiVersion !== 1 || !Array.isArray((value.version as { capabilities: unknown[] }).capabilities) ||
      !(value.version as { capabilities: unknown[] }).capabilities.includes('native-login')) throw new ManagerNativeError('backend_identity_mismatch');
    return { serverId: value.serverId, apiVersion: 1 };
  }
  async accounts() {
    const value = await this.request('v1/accounts');
    if (!plain(value) || !Array.isArray(value.items) || value.items.length > 1000) invalid();
    const items = value.items.map(item => safeAccount(item));
    if (new Set(items.map(item => item.id)).size !== items.length) invalid();
    return items;
  }
  async account(id: string) { return safeAccount(await this.request(`v1/accounts/${nativeIdentifier(id)}`), id); }
  async create(id: string, alias: string) {
    const value = await this.request('v1/accounts', { method: 'POST', body: { id, alias } });
    if (!plain(value) || value.id !== id || value.storageMode !== 'managed') invalid();
    return this.account(id);
  }
  async login(accountId: string, body: unknown, key: string) {
    return safeOperation(await this.request(`v1/accounts/${nativeIdentifier(accountId)}/login-attempts`, { method: 'POST', body, key }), accountId);
  }
  async operation(accountId: string, id: string) {
    return safeOperation(await this.request(`v1/accounts/${nativeIdentifier(accountId)}/login-attempts/${nativeIdentifier(id)}`), accountId, id);
  }
  async cancel(accountId: string, id: string) {
    return safeOperation(await this.request(`v1/accounts/${nativeIdentifier(accountId)}/login-attempts/${nativeIdentifier(id)}`, { method: 'DELETE' }), accountId, id);
  }
  qr(accountId: string, id: string, generation: number) {
    return this.request(`v1/accounts/${nativeIdentifier(accountId)}/login-attempts/${nativeIdentifier(id)}/qr?generation=${generation}`, { png: true }) as Promise<Buffer>;
  }
  async disconnect(accountId: string) {
    const value = await this.request(`v1/accounts/${nativeIdentifier(accountId)}/disconnect`, { method: 'POST' });
    if (!plain(value) || value.state !== 'disconnected' || value.trustRetained !== true) invalid();
    return { state: 'disconnected', trustRetained: true };
  }
  async logoutLocal(accountId: string) {
    const value = await this.request(`v1/accounts/${nativeIdentifier(accountId)}/auth/logout-local`, { method: 'POST' });
    if (!plain(value) || value.state !== 'logged_out' || value.serverRevocation !== 'not_requested') invalid();
    return { state: 'logged_out', serverRevocation: 'not_requested' };
  }
}
