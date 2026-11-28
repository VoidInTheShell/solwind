import type { ManagerStorage } from '../runtime/private-files.ts';
import type { SettingsOptions, LegacyNetwork, NetworkKind } from './legacy.ts';
type LegacySettings = ReturnType<typeof validateSettings>;
type SettingsInput = Omit<Partial<LegacySettings>, 'native' | 'onebot'> & {
  native?: Omit<Partial<LegacySettings['native']>, 'token'> & { token?: string | null };
  onebot?: Omit<Partial<LegacySettings['onebot']>, 'networks'> & {
    networks?: Partial<Record<NetworkKind, (Omit<Partial<LegacyNetwork>, 'accessToken'> & { accessToken?: string | null })[]>>;
  };
};
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { validateSettings, createDefaultSettings } from './legacy.ts';
import { fail, safeInteger } from '../runtime/private-files.ts';

const KINDS = ['httpServers', 'httpClients', 'wsServers', 'wsClients'] as const;
function at(object: unknown, path: string): unknown { return path.split('.').reduce((value, key) => (value as Record<string, unknown>)?.[key], object); }
function set(object: object, path: string, value: unknown) {
  const names = path.split('.'), key = names.pop();
  let target = object as Record<string, unknown>;
  for (const name of names) target = target[name] as Record<string, unknown>;
  target[key!] = value;
}
function envSecret(env: NodeJS.ProcessEnv, key: string) {
  if (env[key] !== undefined && env[`${key}_FILE`]) fail('invalid_environment', 503);
  if (env[`${key}_FILE`]) {
    try { return readFileSync(env[`${key}_FILE`]!, 'utf8').replace(/\r?\n$/, ''); }
    catch { fail('invalid_environment', 503); }
  }
  return env[key];
}
export function validateManagerSettings(value: unknown, options?: SettingsOptions) {
  try {
    const normalized = validateSettings(value, options);
    const login = normalized.native.login;
    if (login.timeoutSeconds < 30 || login.timeoutSeconds > 900 || Buffer.byteLength(login.computerName) > 100 || login.maxRefreshes > 3) {
      fail('invalid_settings', 400, ['native.login']);
    }
    return normalized;
  } catch (error) {
    if ((error as { code?: string; fields?: unknown }).code === 'invalid_settings') fail('invalid_settings', 400, (error as { fields?: unknown }).fields);
    throw error;
  }
}
function mergeSecrets(input: SettingsInput, old: LegacySettings) {
  const result = structuredClone(input);
  if (result.native) {
    if (result.native.token === '' || result.native.token === undefined) result.native.token = old.native.token;
    if (result.native.token === null) result.native.token = '';
  }
  for (const kind of KINDS) {
    for (const entry of result.onebot?.networks?.[kind] ?? []) {
      const prior = KINDS.flatMap(key => old.onebot.networks[key]).find(value => value.id === entry.id);
      if (entry.accessToken === '' || entry.accessToken === undefined) entry.accessToken = prior?.accessToken ?? '';
      if (entry.accessToken === null) {
        if (entry.enabled !== false && kind.endsWith('Servers')) fail('required_secret', 400, [`onebot.networks.${kind}`]);
        entry.accessToken = '';
      }
    }
  }
  return result;
}
export class ManagerSettings {
  storage: ManagerStorage; managed: boolean; options: SettingsOptions;
  record: { version: number; revision: number; config: LegacySettings };
  locks: Map<string, unknown>; sources: Map<string, string | undefined>; reverseFallback?: boolean;
  constructor(storage: ManagerStorage, options: SettingsOptions & { bundledNative?: boolean; env?: NodeJS.ProcessEnv; host?: string; port?: number } = {}) {
    this.storage = storage; this.managed = options.bundledNative === true;
    this.options = { dataRoot: storage.root, allowEphemeralPorts: options.allowEphemeralPorts === true };
    this.record = storage.read('settings.json', { version: 1, revision: 0, config: createDefaultSettings(this.options) });
    if (this.record.version !== 1 || !Number.isSafeInteger(this.record.revision) || this.record.revision < 0) fail('corrupt_storage', 503);
    this.record.config = validateManagerSettings(this.record.config, this.options);
    this.locks = new Map(); this.sources = new Map();
    const env = options.env ?? {};
    const fields: Record<string, [string, (value: string | undefined) => string | number]> = {
      WECHAT_URL: ['native.url', String], WECHAT_ACCOUNT_ID: ['native.accountId', String],
      WECHAT_REQUEST_TIMEOUT_MS: ['native.requestTimeoutMs', Number], WECHAT_SEND_TIMEOUT_MS: ['native.sendTimeoutMs', Number],
      WECHAT_INITIAL_CURSOR: ['gateway.initialCursor', String], ONEBOT_DB: ['gateway.databasePath', String],
      ONEBOT_MAX_PENDING: ['gateway.maxPending', Number], ONEBOT_HEARTBEAT_MS: ['onebot.heartbeatMs', Number],
      MANAGER_HOST: ['system.host', String], MANAGER_PORT: ['system.port', Number],
    };
    for (const [key, [path, parse]] of Object.entries(fields)) {
      if (env[key] !== undefined) { if (env[key] === '') fail('invalid_environment', 503); this.locks.set(path, parse(env[key])); }
    }
    const nativeToken = envSecret(env, 'WECHAT_TOKEN');
    if (nativeToken !== undefined) { this.locks.set('native.token', nativeToken); this.sources.set('native.token', env.WECHAT_TOKEN_FILE ? 'environment-file' : 'environment'); }
    if (this.managed) {
      if (env.WECHAT_ACCOUNT_ID !== undefined && env.WECHAT_ACCOUNT_ID !== 'default') fail('invalid_environment', 503);
      // A bundled deployment never inherits an old externally configured native
      // authority or login policy. Only the supervisor can supply these values.
      const native = createDefaultSettings(this.options).native;
      for (const [path, value] of this.locks) if (path.startsWith('native.')) set({ native }, path, structuredClone(value));
      native.accountId = 'default';
      this.locks.set('native', native);
      this.sources.set('native.token', nativeToken === undefined ? 'deployment' : this.sources.get('native.token'));
    }
    if (options.host !== undefined) this.locks.set('system.host', options.host);
    if (options.port !== undefined) this.locks.set('system.port', options.port);
    const legacyKeys = ['ONEBOT_ACCESS_TOKEN', 'ONEBOT_ACCESS_TOKEN_FILE', 'ONEBOT_HOST', 'ONEBOT_PORT', 'ONEBOT_REVERSE_URL', 'ONEBOT_REVERSE_TOKEN', 'ONEBOT_REVERSE_TOKEN_FILE'];
    if (legacyKeys.some(key => env[key] !== undefined)) {
      const token = envSecret(env, 'ONEBOT_ACCESS_TOKEN') ?? '';
      const reverse = envSecret(env, 'ONEBOT_REVERSE_TOKEN') || token;
      const topology: Record<NetworkKind, LegacyNetwork[]> = { httpServers: [], httpClients: [], wsServers: [], wsClients: [] };
      if (env.ONEBOT_HOST !== undefined || env.ONEBOT_PORT !== undefined || token) topology.httpServers.push({ id: 'env-http', name: 'Environment HTTP',
        enabled: true, accessToken: token, messageFormat: 'array', host: env.ONEBOT_HOST ?? '127.0.0.1', port: Number(env.ONEBOT_PORT ?? 5700), path: '/', enableWebSocket: true, maxPayloadBytes: 262144 });
      if (env.ONEBOT_REVERSE_URL) topology.wsClients.push({ id: 'env-reverse', name: 'Environment reverse WS', enabled: true,
        accessToken: reverse, messageFormat: 'array', url: env.ONEBOT_REVERSE_URL, role: 'Universal', reconnectIntervalMs: 1000, maxPayloadBytes: 262144 });
      this.locks.set('onebot.networks', topology);
      this.sources.set('onebot.networks', env.ONEBOT_ACCESS_TOKEN_FILE || env.ONEBOT_REVERSE_TOKEN_FILE ? 'environment-file' : 'environment');
      this.reverseFallback = !env.ONEBOT_REVERSE_TOKEN && !env.ONEBOT_REVERSE_TOKEN_FILE;
    }
    this.effective();
  }
  get revision() { return this.record.revision; }
  effective() {
    const value = structuredClone(this.record.config);
    for (const [path, override] of this.locks) set(value, path, structuredClone(override));
    return validateManagerSettings(value, this.options);
  }
  save(revision: unknown, input: SettingsInput) {
    revision = safeInteger(revision, 0, Number.MAX_SAFE_INTEGER - 1);
    if (revision !== this.revision) fail('revision_conflict', 409);
    const previous = this.effective();
    if (this.managed && input && input.native === undefined) input = { ...input, native: structuredClone(previous.native) };
    if (previous.native.token && input?.native?.url !== previous.native.url && !input?.native?.token && input?.native?.token !== null) fail('credential_target_changed', 400, ['native.token']);
    for (const kind of ['httpClients', 'wsClients'] as const) for (const entry of input?.onebot?.networks?.[kind] ?? []) {
      const prior = previous.onebot.networks[kind].find(item => item.id === entry.id);
      if (prior?.accessToken && prior.url !== entry.url && !entry.accessToken && entry.accessToken !== null) fail('credential_target_changed', 400, [`onebot.networks.${kind}`]);
    }
    let merged;
    try { merged = mergeSecrets(input, previous); }
    catch (error) { if ((error as { code?: string })?.code) throw error; fail('invalid_settings'); }
    const candidate = validateManagerSettings(merged, this.options), effective = this.effective();
    for (const path of this.locks.keys()) {
      if (!isDeepStrictEqual(at(candidate, path), at(effective, path))) fail('field_locked', 409, [path]);
    }
    // Compare all locks before restoring any: parent/child locks may overlap.
    // Deployment overrides remain in memory, not copied into persistent state.
    for (const path of this.locks.keys()) set(candidate, path, structuredClone(at(this.record.config, path)));
    const record = { version: 1, revision: (revision as number) + 1, config: candidate };
    this.storage.write('settings.json', record); this.record = record;
    return this.revision;
  }
  public(effectiveRevision: number | null, restartRequired: boolean, errors: unknown) {
    const config = this.effective(), secretState: Record<string, { configured: boolean; source: string; fallback: boolean }> = {};
    secretState['native.token'] = { configured: !!config.native.token, source: this.sources.get('native.token') ?? 'saved', fallback: false };
    config.native.token = '';
    for (const kind of KINDS) for (const entry of config.onebot.networks[kind]) {
      secretState[`onebot.networks.${kind}.${entry.id}.accessToken`] = { configured: !!entry.accessToken,
        source: this.sources.get('onebot.networks') ?? 'saved', fallback: entry.id === 'env-reverse' && !!this.reverseFallback };
      entry.accessToken = '';
    }
    return { managed: this.managed, revision: this.revision, effectiveRevision, restartRequired, config, secretState,
      lockedFields: [...this.locks.keys()], applyErrors: structuredClone(errors) };
  }
}
