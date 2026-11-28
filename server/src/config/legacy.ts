export interface SettingsOptions { dataRoot?: string; allowEphemeralPorts?: boolean }
export interface LegacyNetwork {
  id: string; name: string; enabled: boolean; accessToken: string; messageFormat: string;
  host?: string; port?: number; path?: string; url?: string; enableWebSocket?: boolean;
  maxPayloadBytes?: number; timeoutMs?: number; role?: string; reconnectIntervalMs?: number;
}
export type NetworkKind = 'httpServers' | 'httpClients' | 'wsServers' | 'wsClients';
import { isAbsolute, relative, resolve, sep } from 'node:path';

const HOSTS = new Set(['127.0.0.1', '::1', '0.0.0.0']);
const KINDS = ['httpServers', 'httpClients', 'wsServers', 'wsClients'] as const;
const MAX_NETWORKS = 32;
const MAX_PAYLOAD = 262144;
const plain = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

export class SettingsValidationError extends Error {
  code: string; fields: string[];
  constructor(field: string) {
    super('Invalid settings');
    this.name = 'SettingsValidationError';
    this.code = 'invalid_settings';
    this.fields = [field];
  }
}
function invalid(field: string): never { throw new SettingsValidationError(field); }
function record(value: unknown, allowed: readonly string[], at: string) {
  if (!plain(value)) invalid(at);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!,  'value')) invalid(at);
  }
  return value;
}
function integer(value: unknown, fallback: number, min: number, max: number, at: string) {
  const n = value === undefined ? fallback : value;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < min || n > max) invalid(at);
  return n;
}
function boolean(value: unknown, fallback: boolean, at: string) {
  const result = value === undefined ? fallback : value;
  if (typeof result !== 'boolean') invalid(at);
  return result;
}
function text(value: unknown, fallback: string, max: number, at: string, { empty = false } = {}) {
  const result = value === undefined ? fallback : value;
  if (typeof result !== 'string' || !result.isWellFormed() || result.trim() !== result ||
    (!empty && !result) || Buffer.byteLength(result) > max || /[\x00-\x1f\x7f-\x9f]/.test(result)) invalid(at);
  return result;
}
function choice(value: unknown, fallback: string, values: readonly string[], at: string) {
  const result = value === undefined ? fallback : value;
  if (typeof result !== "string" || !values.includes(result)) invalid(at);
  return result;
}
function token(value: unknown, required: boolean, at: string) {
  const result = value === undefined ? '' : value;
  if (typeof result !== 'string' || result.length > 4096 || /[^\x21-\x7e]/.test(result) ||
    (required && result.length < 16) || (result && result.length < 16)) invalid(at);
  return result;
}

/** Validate URL spelling before WHATWG normalization can erase traversal or a
 * nonliteral loopback address. No URL credentials, fragments or query secrets. */
export function validateEndpoint(value: unknown, { websocket = false, allowEmpty = false, field = 'url' } = {}) {
  if (allowEmpty && value === '') return '';
  if (typeof value !== 'string' || value.length > 2048 || !value.isWellFormed() ||
    /[\x00-\x20\x7f-\x9f\\?#]/.test(value)) invalid(field);
  const match = /^(https?|wss?):\/\/([^/]+)(\/.*)?$/i.exec(value);
  if (!match || match[2].includes('@')) invalid(field);
  let url;
  try { url = new URL(value); } catch { invalid(field); }
  if (!(websocket ? ['ws:', 'wss:'] : ['http:', 'https:']).includes(url.protocol) ||
    url.username || url.password || url.hash || url.search) invalid(field);
  const host = match[2].replace(/:\d+$/, '').toLowerCase();
  if ((url.protocol === 'http:' || url.protocol === 'ws:') &&
    !['localhost', '127.0.0.1', '[::1]'].includes(host)) invalid(field);
  const path = match[3] ?? '/';
  for (const part of path.split('/')) {
    let decoded;
    try { decoded = decodeURIComponent(part); } catch { invalid(field); }
    if (decoded === '.' || decoded === '..' || /[\x00-\x20\x7f-\x9f/\\]/.test(decoded)) invalid(field);
  }
  return url.href;
}
function pathname(value: unknown, at: string) {
  const path = text(value, '/', 512, at);
  if (!path.startsWith('/') || path.startsWith('//') || /[?#\\]/.test(path)) invalid(at);
  let parsed;
  try { parsed = new URL(`http://localhost${path}`); } catch { invalid(at); }
  if (parsed.pathname !== path) invalid(at);
  for (const part of path.split('/')) {
    let decoded;
    try { decoded = decodeURIComponent(part); } catch { invalid(at); }
    if (decoded === '.' || decoded === '..' || /[\x00-\x20\x7f/\\]/.test(decoded)) invalid(at);
  }
  return path === '/' ? path : path.replace(/\/$/, '');
}
function bindHost(value: unknown, fallback: string, at: string) {
  const host = value === undefined ? fallback : value;
  if (typeof host !== "string" || !HOSTS.has(host)) invalid(at);
  return host;
}
function databasePath(value: unknown, dataRoot: string | undefined) {
  const path = text(value, './data/gateway.sqlite', 4096, 'gateway.databasePath');
  const root = resolve(dataRoot ?? '.');
  const target = isAbsolute(path) ? resolve(path) : resolve(root, path);
  const rel = relative(root, target);
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) invalid('gateway.databasePath');
  // Pure lexical validation; the Store verifies symlink-free private paths,
  // file ownership and exclusive locking when it actually acquires storage.
  return target;
}

export function validateNetworks(input: unknown = {}, { allowEphemeralPorts = false } = {}) {
  const networks = record(input, KINDS, 'onebot.networks');
  const ids = new Set<string>(), names = new Set<string>(), bindings: LegacyNetwork[] = [];
  let count = 0;
  const output = {} as Record<NetworkKind, LegacyNetwork[]>;
  for (const kind of KINDS) {
    const entries = networks[kind] === undefined ? [] : networks[kind];
    if (!Array.isArray(entries) || (count += entries.length) > MAX_NETWORKS ||
      Object.keys(entries).length !== entries.length ||
      Array.from({ length: entries.length }, (_, i) => i).some(i => !Object.hasOwn(entries, i))) invalid('onebot.networks');
    output[kind] = entries.map((raw, i) => {
      const at = `onebot.networks.${kind}.${i}`;
      const listener = kind.endsWith('Servers');
      const fields = ['id', 'name', 'enabled', 'accessToken', 'messageFormat',
        ...(listener ? ['host', 'port', 'path'] : ['url']),
        ...(kind === 'httpServers' ? ['enableWebSocket', 'maxPayloadBytes'] : []),
        ...(kind === 'httpClients' ? ['timeoutMs'] : []),
        ...(kind === 'wsServers' || kind === 'wsClients' ? ['role', 'maxPayloadBytes'] : []),
        ...(kind === 'wsClients' ? ['reconnectIntervalMs'] : [])];
      const value = record(raw, fields, at);
      const id = text(value.id, '', 64, `${at}.id`);
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id) || ids.has(id)) invalid(`${at}.id`);
      ids.add(id);
      const name = text(value.name, id, 128, `${at}.name`);
      if (names.has(name)) invalid(`${at}.name`);
      names.add(name);
      const enabled = boolean(value.enabled, true, `${at}.enabled`);
      const entry: LegacyNetwork = { id, name, enabled, accessToken: token(value.accessToken, listener && enabled, `${at}.accessToken`),
        messageFormat: choice(value.messageFormat, 'array', ['array', 'string'], `${at}.messageFormat`) };
      if (listener) {
        entry.host = bindHost(value.host, '127.0.0.1', `${at}.host`);
        entry.port = integer(value.port, kind === 'httpServers' ? 5700 : 5701, allowEphemeralPorts ? 0 : 1, 65535, `${at}.port`);
        entry.path = pathname(value.path, `${at}.path`);
        if (enabled && entry.port !== 0) {
          if (bindings.some(b => b.port === entry.port &&
            (b.host === entry.host || b.host === '0.0.0.0' || entry.host === '0.0.0.0'))) invalid(`${at}.port`);
          bindings.push(entry);
        }
      } else {
        entry.url = validateEndpoint(value.url === undefined ? '' : value.url, { websocket: kind === 'wsClients', allowEmpty: !enabled, field: `${at}.url` });
      }
      if (kind === 'httpServers') entry.enableWebSocket = boolean(value.enableWebSocket, false, `${at}.enableWebSocket`);
      if (kind !== 'httpClients') entry.maxPayloadBytes = integer(value.maxPayloadBytes, MAX_PAYLOAD, 1024, MAX_PAYLOAD, `${at}.maxPayloadBytes`);
      if (kind === 'httpClients') entry.timeoutMs = integer(value.timeoutMs, 5000, 100, 120000, `${at}.timeoutMs`);
      if (kind === 'wsServers' || kind === 'wsClients') entry.role = choice(value.role, 'Universal', ['Universal', 'Api', 'Event'], `${at}.role`);
      if (kind === 'wsClients') entry.reconnectIntervalMs = integer(value.reconnectIntervalMs, 1000, 1000, 30000, `${at}.reconnectIntervalMs`);
      return entry;
    });
  }
  return output;
}

/** Complete normalized version-1 desired state. Empty account/token and network
 * topology are valid setup states; starting a gateway has stricter prerequisites.
 * No input object is mutated, no secret merge or persistence is performed. */
export function validateMessageFilter(input: unknown = {}) {
  const value = record(input, ['chat', 'other'], 'onebot.messageFilter');
  return { chat: boolean(value.chat, true, 'onebot.messageFilter.chat'),
    other: boolean(value.other, true, 'onebot.messageFilter.other') };
}

export function validateSettings(input: unknown = {}, { dataRoot, allowEphemeralPorts = false }: SettingsOptions = {}) {
  const value = record(input, ['version', 'native', 'gateway', 'onebot', 'system'], '$');
  if (value.version !== undefined && value.version !== 1) invalid('version');
  const native = record(value.native === undefined ? {} : value.native, ['url', 'token', 'accountId', 'requestTimeoutMs', 'sendTimeoutMs', 'login'], 'native');
  const login = record(native.login === undefined ? {} : native.login, ['timeoutSeconds', 'computerName', 'qrRefreshMode', 'maxRefreshes'], 'native.login');
  const gateway = record(value.gateway === undefined ? {} : value.gateway, ['autoStart', 'databasePath', 'maxPending', 'initialCursor', 'statusIntervalMs'], 'gateway');
  const onebot = record(value.onebot === undefined ? {} : value.onebot, ['heartbeatMs', 'networks', 'messageFilter'], 'onebot');
  const system = record(value.system === undefined ? {} : value.system, ['host', 'port', 'logLevel', 'logMaxEntries'], 'system');
  const accountId = text(native.accountId, '', 256, 'native.accountId', { empty: true });
  if (/[\s/\\]/.test(accountId)) invalid('native.accountId');
  const initialCursor = gateway.initialCursor ?? null;
  if (initialCursor !== null && (typeof initialCursor !== 'string' || !/^\d{1,19}$/.test(initialCursor))) invalid('gateway.initialCursor');
  const normalized = {
    version: 1,
    native: { url: validateEndpoint(native.url === undefined ? 'http://127.0.0.1:6174/' : native.url, { field: 'native.url' }),
      token: token(native.token, false, 'native.token'), accountId,
      requestTimeoutMs: integer(native.requestTimeoutMs, 10000, 1, 120000, 'native.requestTimeoutMs'),
      sendTimeoutMs: integer(native.sendTimeoutMs, 30000, 1, 120000, 'native.sendTimeoutMs'),
      login: { timeoutSeconds: integer(login.timeoutSeconds, 180, 30, 900, 'native.login.timeoutSeconds'),
        computerName: text(login.computerName, 'WeChat Gateway', 100, 'native.login.computerName'),
        qrRefreshMode: choice(login.qrRefreshMode, 'auto', ['auto', 'manual'], 'native.login.qrRefreshMode'),
        maxRefreshes: integer(login.maxRefreshes, 3, 0, 3, 'native.login.maxRefreshes') } },
    gateway: { autoStart: boolean(gateway.autoStart, true, 'gateway.autoStart'),
      databasePath: databasePath(gateway.databasePath, dataRoot),
      maxPending: integer(gateway.maxPending, 10000, 1, 100000, 'gateway.maxPending'), initialCursor,
      statusIntervalMs: integer(gateway.statusIntervalMs, 15000, 1000, 120000, 'gateway.statusIntervalMs') },
    onebot: { heartbeatMs: integer(onebot.heartbeatMs, 15000, 1000, 120000, 'onebot.heartbeatMs'),
      messageFilter: validateMessageFilter(onebot.messageFilter),
      networks: validateNetworks(onebot.networks === undefined ? {} : onebot.networks, { allowEphemeralPorts }) },
    system: { host: bindHost(system.host, '127.0.0.1', 'system.host'),
      port: integer(system.port, 5088, allowEphemeralPorts ? 0 : 1, 65535, 'system.port'),
      logLevel: choice(system.logLevel, 'info', ['debug', 'info', 'warn', 'error'], 'system.logLevel'),
      logMaxEntries: integer(system.logMaxEntries, 1000, 100, 5000, 'system.logMaxEntries') },
  };
  for (const listener of [...normalized.onebot.networks.httpServers, ...normalized.onebot.networks.wsServers]) {
    if (listener.enabled && listener.port !== 0 && listener.port === normalized.system.port &&
      (listener.host === normalized.system.host || listener.host === '0.0.0.0' || normalized.system.host === '0.0.0.0')) invalid('system.port');
  }
  return normalized;
}

export const createDefaultSettings = (options?: SettingsOptions) => validateSettings({}, options);
export const defaultSettings = createDefaultSettings;

/** Map desired settings to startGateway's new network-group config. Callers
 * must pass the same dataRoot used to validate/store absolute database paths. */
export function settingsToGateway(input: unknown, options: SettingsOptions = {}) {
  const settings = validateSettings(input, options);
  if (!settings.native.accountId || !settings.native.token) invalid('native');
  return { nativeUrl: settings.native.url, nativeToken: settings.native.token, accountId: settings.native.accountId,
    databasePath: settings.gateway.databasePath, initialCursor: settings.gateway.initialCursor,
    maxPending: settings.gateway.maxPending, requestTimeoutMs: settings.native.requestTimeoutMs,
    sendTimeoutMs: settings.native.sendTimeoutMs, statusIntervalMs: settings.gateway.statusIntervalMs,
    heartbeatMs: settings.onebot.heartbeatMs, networks: structuredClone(settings.onebot.networks),
    messageFilter: structuredClone(settings.onebot.messageFilter) };
}

export const NETWORK_LIMITS = Object.freeze({ maxNetworks: MAX_NETWORKS, maxPayloadBytes: MAX_PAYLOAD,
  maxBufferBytes: 1048576, maxConnectionsPerNetwork: 32, maxActions: 32, maxActionsPerConnection: 8,
  maxConcurrentPosts: 8, maxPostResponseBytes: 65536 });
