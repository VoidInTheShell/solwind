import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { CONFIG } from '../../../web/src/lib/config-schema.ts';
import type { ConfigItem } from '../../../web/src/lib/config-schema.ts';
import type {
  ConfigKey,
  ConfigTree,
  ConfigValues,
  EndpointConfig,
  GatewayConfig,
  ObservableSnapshot,
  Preferences,
} from '../contract/config.ts';
import type {
  ConfigSnapshot,
  EndpointEditor,
  EndpointKey,
  GlobalKey,
  PreferenceKey,
  PublicValues,
  SecretKey,
  ValuePatch,
} from '../contract/panel-api.ts';
import { atomicPrivate, plain, privateDir, readPrivate } from '../runtime/private-files.ts';

export class ConfigError extends Error {
  code: string;
  status: number;
  wording: string;
  fields?: Record<string, string>;
  constructor(code: string, status: number, wording: string, fields?: Record<string, string>) {
    super(wording);
    this.name = 'ConfigError';
    this.code = code;
    this.status = status;
    this.wording = wording;
    this.fields = fields;
  }
}

const ALL_MESSAGE_KINDS = [
  'M01', 'M02', 'M03', 'M04', 'M05', 'M06', 'M07', 'M08', 'M09', 'M10', 'M11',
  'M12', 'M13', 'M14', 'M15', 'M16', 'M17', 'M18', 'M19', 'M20', 'M21', 'M99',
];
const ALL_PEER_KINDS = [
  'P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08',
  'P09', 'P10', 'P11', 'P12', 'P13', 'P14', 'P15', 'P99',
];
const ALL_EVENT_KINDS = [
  'E01', 'E02', 'E03', 'E04', 'E05', 'E06', 'E07',
  'E08', 'E09', 'E10', 'E11', 'E12', 'E13',
];

const SECRET_KEYS = new Set<string>([
  'upstream.tokenFile',
  'idMapping.salt',
  'manager.password',
  'endpoints[].accessToken',
  'endpoints[].post.secret',
] satisfies SecretKey[]);

const SCHEMA_BY_KEY = new Map<string, ConfigItem>(CONFIG.map((item) => [item.key, item]));
const GLOBAL_ITEMS = CONFIG.filter((item) => item.scope === 'global');
const ENDPOINT_ITEMS = CONFIG.filter((item) => item.scope === 'endpoint');
const PREFERENCE_ITEMS = CONFIG.filter((item) => item.scope === 'preference');

export type GlobalValues = Pick<ConfigValues, GlobalKey>;
export type EndpointFlatValues = Pick<ConfigValues, EndpointKey>;
export type PreferenceFlatValues = Pick<ConfigValues, PreferenceKey>;

interface StoredConfigFile {
  version: 1;
  revision: number;
  global: Partial<Record<GlobalKey, unknown>>;
  endpoints: Partial<Record<EndpointKey, unknown>>[];
}

export interface ConfigStoreOptions {
  dataDir: string;
  /** Displayed base path for readonly derived paths; defaults to './data'. */
  displayDataDir?: string;
  /** Initial salt from store metadata if already initialized; readonly thereafter. */
  hashSalt?: string;
  /** Allow port 0 for ephemeral listener binding in tests. */
  allowEphemeralPorts?: boolean;
  /** Initial overrides (e.g. host/port CLI or test overrides) applied on first creation. */
  initialOverrides?: Partial<GlobalValues>;
  /** Derive automatic media.proxy.publicBaseUrl from bound panel address or request host. */
  derivePublicBaseUrl?: () => string;
  /** Reports whether manager password has been configured in ManagerAuth. */
  isPasswordConfigured?: () => boolean;
  /** Invoked when manager.password is updated via PATCH /api/config. */
  onPasswordChange?: (newPassword: string) => Promise<void> | void;
  /** Invoked on POST /api/config/apply (and endpoint mutations) to apply hot changes. */
  onApply?: (config: GatewayConfig) => Promise<{ errors?: ConfigSnapshot['applyErrors'] } | void>;
  /** Live observables provider for ConfigSnapshot. */
  observables?: () => ObservableSnapshot;
}

function defaultListValue(item: ConfigItem): string[] {
  if (Array.isArray(item.default)) return [...(item.default as string[])];
  if (typeof item.default === 'string') {
    if (item.key.endsWith('.messageTypes')) return [...ALL_MESSAGE_KINDS];
    if (item.key.endsWith('.peerTypes')) return [...ALL_PEER_KINDS];
    if (item.key.endsWith('.eventTypes')) return [...ALL_EVENT_KINDS];
  }
  return [];
}

function defaultItemValue(item: ConfigItem, displayDataDir: string): unknown {
  if (item.type === 'list') return defaultListValue(item);
  if (item.key === 'storage.dataDir') return displayDataDir;
  if (item.key === 'storage.databasePath') return `${displayDataDir.replace(/\/$/, '')}/solwind.sqlite`;
  if (item.key === 'upstream.managed.dataDir') return `${displayDataDir.replace(/\/$/, '')}/native`;
  if (item.key === 'manager.bootstrapTokenFile') return `${displayDataDir.replace(/\/$/, '')}/panel/manager/bootstrap-token`;
  if (item.key === 'upstream.accountId') return 'default';
  if (item.key === 'upstream.managed.executable') return '/usr/local/bin/wx';
  // Schema shows 内置 for display; the runtime needs an executable name (ffmpeg is on PATH in the images).
  if (item.key === 'media.voice.ffmpegPath') return 'ffmpeg';
  if (item.key === 'media.proxy.publicBaseUrl') return '';
  if (item.default !== undefined) return structuredClone(item.default);
  if (item.type === 'bool') return false;
  if (item.type === 'int') return 0;
  return '';
}

function checkCleanString(value: unknown, field: string, { maxBytes = 4096, allowEmpty = true } = {}): string {
  if (typeof value !== 'string' || !value.isWellFormed() || /[\x00-\x1f\x7f]/.test(value)) {
    throw new ConfigError('invalid_config', 400, `${field} 格式无效`, { [field]: '必须是有效文本且不含控制字符' });
  }
  if (!allowEmpty && value.length === 0) {
    throw new ConfigError('invalid_config', 400, `${field} 不能为空`, { [field]: '不能为空' });
  }
  if (Buffer.byteLength(value, 'utf8') > maxBytes) {
    throw new ConfigError('invalid_config', 400, `${field} 超出长度上限`, { [field]: `长度不能超过 ${maxBytes} 字节` });
  }
  return value;
}

function parseIntRange(range: string | undefined, key: string, uploadMaxBytes: number, allowEphemeralPorts: boolean): (n: number) => boolean {
  if (key === 'endpoints[].heartbeatIntervalMs') {
    return (n) => n === 0 || (n >= 1000 && n <= 120000);
  }
  if (key === 'endpoints[].maxPayloadBytes') {
    return (n) => n >= 0;
  }
  if (key === 'media.upload.maxBytes') {
    return (n) => n >= 0;
  }
  if ((key === 'manager.port' || key === 'endpoints[].port') && allowEphemeralPorts) {
    return (n) => n >= 0 && n <= 65535;
  }
  if (!range) return (n) => n >= 0;
  const match = /^(\d+)(?:\([^)]*\))?\.\.(\d+)$/.exec(range.trim());
  if (match) {
    const min = Number(match[1]);
    const max = Number(match[2]);
    return (n) => n >= min && n <= max;
  }
  return (n) => n >= 0;
}

function validateUrlValue(
  raw: string,
  field: string,
  { protocols, requireTlsNonLoopback }: { protocols: string[]; requireTlsNonLoopback: boolean },
): string {
  if (/[\s\\]/.test(raw)) {
    throw new ConfigError('invalid_config', 400, `${field} URL 格式无效`, { [field]: 'URL 格式无效' });
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ConfigError('invalid_config', 400, `${field} URL 格式无效`, { [field]: '请输入合法的 URL' });
  }
  if (!protocols.includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash) {
    throw new ConfigError('invalid_config', 400, `${field} URL 协议或格式不支持`, {
      [field]: `协议必须是 ${protocols.join('/')}，且不能包含凭据或 # 片段`,
    });
  }
  if (requireTlsNonLoopback && (parsed.protocol === 'http:' || parsed.protocol === 'ws:')) {
    const host = parsed.hostname.toLowerCase();
    if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host)) {
      throw new ConfigError('invalid_config', 400, `${field} 非本机地址必须使用加密协议`, {
        [field]: '非本机 loopback 地址必须使用 https:// 或 wss://',
      });
    }
  }
  return parsed.href;
}

function validatePathname(raw: string, field: string): string {
  const s = checkCleanString(raw, field, { maxBytes: 512, allowEmpty: false });
  if (!s.startsWith('/') || s.startsWith('//') || /[?#\\]/.test(s)) {
    throw new ConfigError('invalid_config', 400, `${field} 路径无效`, { [field]: '必须以 / 开头，不含 query、hash 或 ..' });
  }
  for (const seg of s.split('/')) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      throw new ConfigError('invalid_config', 400, `${field} 路径编码无效`, { [field]: '路径编码无效' });
    }
    if (decoded === '.' || decoded === '..' || /[\x00-\x20\x7f/\\]/.test(decoded)) {
      throw new ConfigError('invalid_config', 400, `${field} 路径无效`, { [field]: '不允许包含 . 或 .. 段' });
    }
  }
  return s === '/' ? '/' : s.replace(/\/$/, '');
}

function validateSingleItem(
  item: ConfigItem,
  raw: unknown,
  context: { uploadMaxBytes: number; allowEphemeralPorts: boolean },
): unknown {
  const key = item.key;
  if (item.type === 'bool') {
    if (typeof raw !== 'boolean') {
      throw new ConfigError('invalid_config', 400, `${key} 必须是布尔值`, { [key]: '必须是布尔值' });
    }
    return raw;
  }
  if (item.type === 'int') {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) {
      throw new ConfigError('invalid_config', 400, `${key} 必须是整数`, { [key]: '必须是安全整数' });
    }
    const checkRange = parseIntRange(item.range, key, context.uploadMaxBytes, context.allowEphemeralPorts);
    if (!checkRange(raw)) {
      throw new ConfigError('invalid_config', 400, `${key} 超出范围（${item.range ?? '>=0'}）`, {
        [key]: `超出允许范围（${item.range ?? '>=0'}）`,
      });
    }
    return raw;
  }
  if (item.type === 'enum') {
    if (typeof raw !== 'string' || !item.enum?.includes(raw)) {
      throw new ConfigError('invalid_config', 400, `${key} 取值无效`, {
        [key]: `允许值：${(item.enum ?? []).join(', ')}`,
      });
    }
    return raw;
  }
  if (item.type === 'list') {
    if (!Array.isArray(raw) || raw.length > 512 || raw.some((entry) => typeof entry !== 'string')) {
      throw new ConfigError('invalid_config', 400, `${key} 必须是字符串列表`, { [key]: '必须是字符串数组' });
    }
    const cleaned = (raw as string[])
      .map((entry) => checkCleanString(entry, key, { maxBytes: 512, allowEmpty: true }).split('#', 1)[0].trim())
      .filter((entry) => entry.length > 0);
    if (item.enum) {
      for (const entry of cleaned) {
        if (!item.enum.includes(entry)) {
          throw new ConfigError('invalid_config', 400, `${key} 包含无效选项`, {
            [key]: `允许值：${item.enum.join(', ')}`,
          });
        }
      }
      return [...new Set(cleaned)];
    }
    return cleaned;
  }
  // string / url / path / secret
  const str = checkCleanString(raw, key, { maxBytes: 4096, allowEmpty: true });
  if (key === 'upstream.accountId') {
    if (!str || Buffer.byteLength(str, 'utf8') > 256 || /[\s/\\]/.test(str)) {
      throw new ConfigError('invalid_config', 400, '微信账号 ID 格式无效', {
        [key]: '1..256 字节，不能包含空白字符或斜杠',
      });
    }
    return str;
  }
  if (key === 'upstream.consumerName' && str !== '') {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(str)) {
      throw new ConfigError('invalid_config', 400, '消费者名称必须是安全 slug', {
        [key]: '仅允许字母、数字、_、.、-，且以字母或数字开头',
      });
    }
    return str;
  }
  if (key === 'upstream.login.computerName') {
    const len = [...str].length;
    if (len < 1 || len > 100) {
      throw new ConfigError('invalid_config', 400, '登录设备名长度须在 1..100 字符之间', {
        [key]: '长度须在 1..100 字符之间',
      });
    }
    return str;
  }
  if (key === 'upstream.url') {
    return validateUrlValue(str, key, { protocols: ['http:', 'https:'], requireTlsNonLoopback: true });
  }
  if (key === 'media.proxy.publicBaseUrl') {
    if (str === '') return '';
    const valid = validateUrlValue(str, key, { protocols: ['http:', 'https:'], requireTlsNonLoopback: false });
    return valid.endsWith('/') ? valid : `${valid}/`;
  }
  if (key === 'manager.password' && str !== '') {
    if ([...str].length < 12) {
      throw new ConfigError('invalid_password', 400, '管理密码长度至少 12 个字符', {
        [key]: '至少 12 个字符',
      });
    }
    return str;
  }
  if (key === 'storage.dataDir') {
    if (!str.trim()) {
      throw new ConfigError('invalid_config', 400, '数据目录不能为空', { [key]: '不能为空' });
    }
    return str.trim();
  }
  if (key === 'endpoints[].id') {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(str)) {
      throw new ConfigError('invalid_config', 400, '端点 ID 格式无效', {
        [key]: '≤64 ASCII，[A-Za-z0-9][A-Za-z0-9_.-]*',
      });
    }
    return str;
  }
  if (key === 'endpoints[].name') {
    const bytes = Buffer.byteLength(str.trim(), 'utf8');
    if (bytes < 1 || bytes > 128) {
      throw new ConfigError('invalid_config', 400, '端点名称长度须为 1..128 字节', {
        [key]: '1..128 字节',
      });
    }
    return str.trim();
  }
  if (key === 'endpoints[].path') {
    return validatePathname(str, key);
  }
  if (key === 'preferences.appearance.accent') {
    if (!/^#[0-9a-fA-F]{6}$/.test(str)) {
      throw new ConfigError('invalid_config', 400, '强调色格式须为 #RRGGBB', { [key]: '格式须为 #RRGGBB' });
    }
    return str;
  }
  return str;
}

export function defaultPreferences(): PreferenceFlatValues {
  const out: Record<string, unknown> = {};
  for (const item of PREFERENCE_ITEMS) {
    out[item.key] = defaultItemValue(item, './data');
  }
  return out as PreferenceFlatValues;
}

export function buildPreferencesTree(flat: PreferenceFlatValues = defaultPreferences()): Preferences {
  return {
    pollIntervalSeconds: flat['preferences.pollIntervalSeconds'],
    appearance: {
      mode: flat['preferences.appearance.mode'],
      accent: flat['preferences.appearance.accent'],
      sidebarStyle: flat['preferences.appearance.sidebarStyle'],
      density: flat['preferences.appearance.density'],
      radius: flat['preferences.appearance.radius'],
      scale: flat['preferences.appearance.scale'],
      fonts: flat['preferences.appearance.fonts'],
      motion: flat['preferences.appearance.motion'],
      highContrast: flat['preferences.appearance.highContrast'],
      background: flat['preferences.appearance.background'],
      timeFormat: flat['preferences.appearance.timeFormat'],
    },
    layout: {
      overviewWidgets: [...flat['preferences.layout.overviewWidgets']],
      navItems: [...flat['preferences.layout.navItems']],
      defaultRoute: flat['preferences.layout.defaultRoute'],
    },
    logs: {
      levels: [...flat['preferences.logs.levels']],
      autoScrollWrap: flat['preferences.logs.autoScrollWrap'],
    },
    messageLog: {
      autoRefresh: flat['preferences.messageLog.autoRefresh'],
      filter: {
        conversationTypes: [...flat['preferences.messageLog.filter.conversationTypes']],
        messageTypes: [...flat['preferences.messageLog.filter.messageTypes']],
        eventTypes: [...flat['preferences.messageLog.filter.eventTypes']],
        direction: [...flat['preferences.messageLog.filter.direction']],
        endpoint: [...flat['preferences.messageLog.filter.endpoint']],
      },
    },
  };
}

export function buildEndpointConfig(flat: EndpointFlatValues): EndpointConfig {
  return {
    id: flat['endpoints[].id'],
    name: flat['endpoints[].name'],
    type: flat['endpoints[].type'],
    enabled: flat['endpoints[].enabled'],
    host: flat['endpoints[].host'],
    port: flat['endpoints[].port'],
    path: flat['endpoints[].path'],
    url: flat['endpoints[].url'],
    accessToken: flat['endpoints[].accessToken'],
    allowQueryToken: flat['endpoints[].allowQueryToken'],
    messageFormat: flat['endpoints[].messageFormat'],
    reportSelfMessage: flat['endpoints[].reportSelfMessage'],
    heartbeatIntervalMs: flat['endpoints[].heartbeatIntervalMs'],
    reconnectIntervalMs: flat['endpoints[].reconnectIntervalMs'],
    debug: flat['endpoints[].debug'],
    role: flat['endpoints[].role'],
    enableWebSocket: flat['endpoints[].enableWebSocket'],
    enableSse: flat['endpoints[].enableSse'],
    maxPayloadBytes: flat['endpoints[].maxPayloadBytes'],
    maxConnections: flat['endpoints[].maxConnections'],
    post: {
      timeoutMs: flat['endpoints[].post.timeoutMs'],
      secret: flat['endpoints[].post.secret'],
      quickOperation: flat['endpoints[].post.quickOperation'],
    },
    outbox: {
      maxMB: flat['endpoints[].outbox.maxMB'],
      onFull: flat['endpoints[].outbox.onFull'],
      whileDisabled: flat['endpoints[].outbox.whileDisabled'],
    },
    compat: {
      identity: flat['endpoints[].compat.identity'],
      voiceFormat: flat['endpoints[].compat.voiceFormat'],
    },
    policy: {
      inbound: {
        privateEnabled: flat['endpoints[].policy.inbound.privateEnabled'],
        groupMode: flat['endpoints[].policy.inbound.groupMode'],
        groupAllowlist: [...flat['endpoints[].policy.inbound.groupAllowlist']],
        groupBlocklist: [...flat['endpoints[].policy.inbound.groupBlocklist']],
        privateAllowlist: [...flat['endpoints[].policy.inbound.privateAllowlist']],
        userBlocklist: [...flat['endpoints[].policy.inbound.userBlocklist']],
        conversationTypes: [...flat['endpoints[].policy.inbound.conversationTypes']],
        officialAccountAsNotice: flat['endpoints[].policy.inbound.officialAccountAsNotice'],
        systemAsNotice: flat['endpoints[].policy.inbound.systemAsNotice'],
        groupAtSelfOnly: flat['endpoints[].policy.inbound.groupAtSelfOnly'],
        messageTypes: [...flat['endpoints[].policy.inbound.messageTypes']],
        peerTypes: [...flat['endpoints[].policy.inbound.peerTypes']],
        eventTypes: [...flat['endpoints[].policy.inbound.eventTypes']],
        unsupportedMessage: flat['endpoints[].policy.inbound.unsupportedMessage'],
      },
      outbound: {
        targetScope: flat['endpoints[].policy.outbound.targetScope'],
        replyWindowSeconds: flat['endpoints[].policy.outbound.replyWindowSeconds'],
      },
      actions: {
        send: flat['endpoints[].policy.actions.send'],
        recall: flat['endpoints[].policy.actions.recall'],
        groupAdmin: flat['endpoints[].policy.actions.groupAdmin'],
        friendRequest: flat['endpoints[].policy.actions.friendRequest'],
        extraAllow: [...flat['endpoints[].policy.actions.extraAllow']],
        deny: [...flat['endpoints[].policy.actions.deny']],
      },
      rateLimit: {
        perConversationPerMinute: flat['endpoints[].policy.rateLimit.perConversationPerMinute'],
        globalPerMinute: flat['endpoints[].policy.rateLimit.globalPerMinute'],
        burst: flat['endpoints[].policy.rateLimit.burst'],
        onExceed: flat['endpoints[].policy.rateLimit.onExceed'],
      },
      unsupportedSegment: flat['endpoints[].policy.unsupportedSegment'],
    },
  };
}

export function buildGatewayConfig(globalFlat: GlobalValues, endpointsFlat: EndpointFlatValues[]): GatewayConfig {
  return {
    upstream: {
      mode: globalFlat['upstream.mode'],
      url: globalFlat['upstream.url'],
      accountId: globalFlat['upstream.accountId'],
      tokenFile: globalFlat['upstream.tokenFile'],
      requiredScopes: [...globalFlat['upstream.requiredScopes']],
      caCertFile: globalFlat['upstream.caCertFile'],
      requestTimeoutMs: globalFlat['upstream.requestTimeoutMs'],
      sendTimeoutMs: globalFlat['upstream.sendTimeoutMs'],
      statusIntervalMs: globalFlat['upstream.statusIntervalMs'],
      sse: {
        reconnectBackoffMs: globalFlat['upstream.sse.reconnectBackoffMs'],
      },
      consumerName: globalFlat['upstream.consumerName'],
      managed: {
        executable: globalFlat['upstream.managed.executable'],
        dataDir: globalFlat['upstream.managed.dataDir'],
        listen: globalFlat['upstream.managed.listen'],
      },
      autoConnect: globalFlat['upstream.autoConnect'],
      login: {
        strategy: globalFlat['upstream.login.strategy'],
        timeoutSeconds: globalFlat['upstream.login.timeoutSeconds'],
        computerName: globalFlat['upstream.login.computerName'],
        qrRefreshMode: globalFlat['upstream.login.qrRefreshMode'],
        maxRefreshes: globalFlat['upstream.login.maxRefreshes'],
      },
      accountSettings: {
        autoDownloadMaxBytes: globalFlat['upstream.accountSettings.autoDownloadMaxBytes'],
      },
      readPolicy: globalFlat['upstream.readPolicy'],
    },
    gateway: {
      autoStart: globalFlat['gateway.autoStart'],
    },
    features: {
      groupAdmin: globalFlat['features.groupAdmin'],
    },
    endpoints: endpointsFlat.map(buildEndpointConfig),
    policy: {
      instanceRateLimitPerMinute: globalFlat['policy.instanceRateLimitPerMinute'],
    },
    idMapping: {
      scheme: globalFlat['idMapping.scheme'],
      range: globalFlat['idMapping.range'],
      salt: globalFlat['idMapping.salt'],
      messageRetentionDays: globalFlat['idMapping.messageRetentionDays'],
    },
    storage: {
      dataDir: globalFlat['storage.dataDir'],
      databasePath: globalFlat['storage.databasePath'],
    },
    media: {
      proxy: {
        publicBaseUrl: globalFlat['media.proxy.publicBaseUrl'],
        tokenTtlSeconds: globalFlat['media.proxy.tokenTtlSeconds'],
        singleUse: globalFlat['media.proxy.singleUse'],
      },
      download: {
        when: globalFlat['media.download.when'],
        readyTimeoutMs: globalFlat['media.download.readyTimeoutMs'],
        maxBytes: globalFlat['media.download.maxBytes'],
      },
      voice: {
        transcodeFormat: globalFlat['media.voice.transcodeFormat'],
        ffmpegPath: globalFlat['media.voice.ffmpegPath'] === '内置' ? 'ffmpeg' : globalFlat['media.voice.ffmpegPath'],
      },
      fileUri: {
        allowedDirs: [...globalFlat['media.fileUri.allowedDirs']],
      },
      remote: {
        allowPrivateNetwork: globalFlat['media.remote.allowPrivateNetwork'],
      },
      upload: {
        maxBytes: globalFlat['media.upload.maxBytes'],
      },
      image: {
        fileField: globalFlat['media.image.fileField'],
      },
      file: {
        urlInSegment: globalFlat['media.file.urlInSegment'],
      },
      video: {
        mode: globalFlat['media.video.mode'],
      },
      cache: {
        maxBytes: globalFlat['media.cache.maxBytes'],
      },
    },
    reliability: {
      initialCursor: globalFlat['reliability.initialCursor'],
      onCursorExpired: globalFlat['reliability.onCursorExpired'],
      resumeFromNewestAction: globalFlat['reliability.resumeFromNewestAction'],
      uncertainSendRetcode: globalFlat['reliability.uncertainSendRetcode'],
      sendIntentRetentionDays: globalFlat['reliability.sendIntentRetentionDays'],
      postAttemptRetentionDays: globalFlat['reliability.postAttemptRetentionDays'],
      upstreamAckAfter: globalFlat['reliability.upstreamAckAfter'],
    },
    manager: {
      host: globalFlat['manager.host'],
      port: globalFlat['manager.port'],
      allowedHosts: [...globalFlat['manager.allowedHosts']],
      trustProxy: globalFlat['manager.trustProxy'],
      password: '',
      bootstrapTokenFile: globalFlat['manager.bootstrapTokenFile'],
      session: {
        idleMinutes: globalFlat['manager.session.idleMinutes'],
        absoluteHours: globalFlat['manager.session.absoluteHours'],
      },
      loginThrottle: globalFlat['manager.loginThrottle'],
      logLevel: globalFlat['manager.logLevel'],
      logMaxEntries: globalFlat['manager.logMaxEntries'],
    },
    messageLog: {
      enabled: globalFlat['messageLog.enabled'],
      maxEntries: globalFlat['messageLog.maxEntries'],
      persist: globalFlat['messageLog.persist'],
      includeBody: globalFlat['messageLog.includeBody'],
      recordOutbound: globalFlat['messageLog.recordOutbound'],
    },
  };
}

function hostsOverlap(a: string, b: string): boolean {
  return a === b || a === '0.0.0.0' || b === '0.0.0.0';
}

export class ConfigStore {
  readonly rootDir: string;
  readonly configPath: string;
  private readonly displayDataDir: string;
  private readonly hashSalt: string;
  private readonly allowEphemeralPorts: boolean;
  private derivePublicBaseUrlFn?: () => string;
  private isPasswordConfiguredFn: () => boolean;
  private onPasswordChangeFn?: (newPassword: string) => Promise<void> | void;
  private onApplyFn?: (config: GatewayConfig) => Promise<{ errors?: ConfigSnapshot['applyErrors'] } | void>;
  private observablesFn: () => ObservableSnapshot;

  private rev: number;
  private effectiveRev: number;
  private globalOverrides: Partial<Record<GlobalKey, unknown>>;
  private endpointList: EndpointFlatValues[] = [];
  private bootGlobal: GlobalValues;
  private bootEndpoints: Map<string, EndpointFlatValues>;
  private lastApplyErrors: ConfigSnapshot['applyErrors'] = [];
  private passwordConfiguredLocal = false;

  constructor(options: ConfigStoreOptions) {
    this.rootDir = privateDir(options.dataDir);
    this.configPath = join(this.rootDir, 'config.json');
    this.displayDataDir = options.displayDataDir ?? './data';
    this.hashSalt = options.hashSalt ?? '';
    this.allowEphemeralPorts = options.allowEphemeralPorts === true;
    this.derivePublicBaseUrlFn = options.derivePublicBaseUrl;
    this.isPasswordConfiguredFn = options.isPasswordConfigured ?? (() => this.passwordConfiguredLocal);
    this.onPasswordChangeFn = options.onPasswordChange;
    this.onApplyFn = options.onApply;
    this.observablesFn = options.observables ?? (() => ({}));

    const existingBytes = readPrivate(this.configPath);
    if (existingBytes) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(existingBytes.toString('utf8'));
      } catch {
        throw new ConfigError('corrupt_config', 503, '配置文件损坏，无法解析 JSON');
      }
      if (!plain(parsed) || parsed.version !== 1 || typeof parsed.revision !== 'number' || !Number.isSafeInteger(parsed.revision) || parsed.revision < 0) {
        throw new ConfigError('corrupt_config', 503, '配置文件版本或修订号无效');
      }
      if (!plain(parsed.global) || !Array.isArray(parsed.endpoints)) {
        throw new ConfigError('corrupt_config', 503, '配置文件结构无效');
      }
      this.rev = parsed.revision;
      this.globalOverrides = {};
      for (const [k, v] of Object.entries(parsed.global)) {
        const item = SCHEMA_BY_KEY.get(k);
        if (!item || item.scope !== 'global' || item.apply === 'readonly' || k === 'manager.password') continue;
        this.globalOverrides[k as GlobalKey] = validateSingleItem(item, v, {
          uploadMaxBytes: typeof parsed.global['media.upload.maxBytes'] === 'number' ? parsed.global['media.upload.maxBytes'] : 0,
          allowEphemeralPorts: this.allowEphemeralPorts,
        });
      }
      const resolvedGlobal = this.resolveGlobal(this.globalOverrides);
      this.endpointList = (parsed.endpoints as unknown[]).map((rawEp) =>
        this.validateEndpointObject(rawEp, resolvedGlobal['media.upload.maxBytes']),
      );
      this.validateTopology(resolvedGlobal, this.endpointList);
    } else {
      this.rev = 0;
      this.globalOverrides = {};
      if (options.initialOverrides) {
        for (const [k, v] of Object.entries(options.initialOverrides)) {
          const item = SCHEMA_BY_KEY.get(k);
          if (item && item.scope === 'global' && item.apply !== 'readonly' && k !== 'manager.password' && v !== undefined) {
            this.globalOverrides[k as GlobalKey] = v;
          }
        }
      }
      this.endpointList = [];
    }

    this.effectiveRev = this.rev;
    this.bootGlobal = this.resolveGlobal(this.globalOverrides);
    this.bootEndpoints = new Map(this.endpointList.map((ep) => [ep['endpoints[].id'], structuredClone(ep)]));
  }

  get revision(): number {
    return this.rev;
  }

  get effectiveRevision(): number {
    return this.effectiveRev;
  }

  setDerivePublicBaseUrl(fn: () => string): void {
    this.derivePublicBaseUrlFn = fn;
  }

  setPasswordHooks(hooks: { isConfigured: () => boolean; onChange?: (newPassword: string) => Promise<void> | void }): void {
    this.isPasswordConfiguredFn = hooks.isConfigured;
    this.onPasswordChangeFn = hooks.onChange;
  }

  setOnApply(fn: (config: GatewayConfig) => Promise<{ errors?: ConfigSnapshot['applyErrors'] } | void>): void {
    this.onApplyFn = fn;
  }

  setObservables(fn: () => ObservableSnapshot): void {
    this.observablesFn = fn;
  }

  private defaultEndpointFlat(): EndpointFlatValues {
    const out: Record<string, unknown> = {};
    for (const item of ENDPOINT_ITEMS) {
      out[item.key] = defaultItemValue(item, this.displayDataDir);
    }
    return out as EndpointFlatValues;
  }

  private validateEndpointObject(raw: unknown, uploadMaxBytes: number): EndpointFlatValues {
    if (!plain(raw)) {
      throw new ConfigError('corrupt_config', 503, '端点配置项无效');
    }
    const ep = this.defaultEndpointFlat() as Record<string, unknown>;
    for (const [k, v] of Object.entries(raw)) {
      const item = SCHEMA_BY_KEY.get(k);
      if (!item || item.scope !== 'endpoint' || v === undefined) continue;
      ep[k] = validateSingleItem(item, v, { uploadMaxBytes, allowEphemeralPorts: this.allowEphemeralPorts });
    }
    this.validateEndpointRules(ep as EndpointFlatValues);
    return ep as EndpointFlatValues;
  }

  private validateEndpointRules(ep: EndpointFlatValues): void {
    const type = ep['endpoints[].type'];
    const enabled = ep['endpoints[].enabled'];
    const isClient = type === 'wsClient' || type === 'httpPost';
    if (isClient) {
      const url = ep['endpoints[].url'];
      if (!url) {
        if (enabled) {
          throw new ConfigError('invalid_config', 400, '客户端型端点必须填写目标 URL', {
            'endpoints[].url': '必填',
          });
        }
      } else {
        ep['endpoints[].url'] = validateUrlValue(url, 'endpoints[].url', {
          protocols: type === 'wsClient' ? ['ws:', 'wss:'] : ['http:', 'https:'],
          requireTlsNonLoopback: true,
        });
      }
    } else {
      // Schema: binding 0.0.0.0 requires an access token.
      if (enabled && ep['endpoints[].host'] === '0.0.0.0' && !ep['endpoints[].accessToken']) {
        throw new ConfigError('invalid_config', 400, '监听 0.0.0.0 时必须设置访问令牌', {
          'endpoints[].accessToken': '监听 0.0.0.0 时必须设置访问令牌',
        });
      }
    }
  }

  private validateTopology(globalValues: GlobalValues, endpoints: EndpointFlatValues[]): void {
    const ids = new Set<string>();
    const names = new Set<string>();
    const listeners: { id: string; host: string; port: number }[] = [];
    const mgrHost = globalValues['manager.host'];
    const mgrPort = globalValues['manager.port'];

    for (const ep of endpoints) {
      const id = ep['endpoints[].id'];
      const name = ep['endpoints[].name'];
      if (ids.has(id)) {
        throw new ConfigError('invalid_config', 409, `端点 ID "${id}" 已存在`, { 'endpoints[].id': '端点 ID 重复' });
      }
      ids.add(id);
      if (names.has(name)) {
        throw new ConfigError('invalid_config', 409, `端点名称 "${name}" 已存在`, { 'endpoints[].name': '端点名称重复' });
      }
      names.add(name);

      const type = ep['endpoints[].type'];
      const isServer = type === 'wsServer' || type === 'httpServer';
      if (isServer && ep['endpoints[].enabled'] && ep['endpoints[].port'] !== 0) {
        const host = ep['endpoints[].host'];
        const port = ep['endpoints[].port'];
        if (mgrPort !== 0 && port === mgrPort && hostsOverlap(host, mgrHost)) {
          throw new ConfigError('invalid_config', 400, `端点端口 ${port} 与管理面板端口冲突`, {
            'endpoints[].port': '不能与管理面板端口冲突',
          });
        }
        const conflict = listeners.find((l) => l.port === port && hostsOverlap(l.host, host));
        if (conflict) {
          throw new ConfigError('invalid_config', 400, `端点端口 ${port} 与端点 ${conflict.id} 冲突`, {
            'endpoints[].port': `与端点 ${conflict.id} 监听端口冲突`,
          });
        }
        listeners.push({ id, host, port });
      }
    }
  }

  private computeRequiredScopes(globalMap: Record<string, unknown>, endpoints = this.endpointList): string[] {
    const scopes = ['read', 'send', 'media'];
    const needsAdmin =
      Boolean(globalMap['features.groupAdmin']) ||
      endpoints.some((e) => e['endpoints[].policy.actions.groupAdmin'] || e['endpoints[].policy.actions.friendRequest']);
    if (needsAdmin) scopes.push('admin');
    if (globalMap['upstream.readPolicy'] && globalMap['upstream.readPolicy'] !== 'off') {
      scopes.push('read-state');
    }
    return scopes;
  }

  private defaultDerivedPublicBaseUrl(globalMap: Record<string, unknown>): string {
    if (this.derivePublicBaseUrlFn) return this.derivePublicBaseUrlFn();
    const host = String(globalMap['manager.host'] ?? '0.0.0.0');
    const port = Number(globalMap['manager.port'] ?? 5180);
    const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host === '::1' ? '[::1]' : host;
    return `http://${displayHost}:${port}/media/`;
  }

  private resolveGlobal(overrides: Partial<Record<GlobalKey, unknown>>, publicBaseOverride?: string): GlobalValues {
    const out: Record<string, unknown> = {};
    for (const item of GLOBAL_ITEMS) {
      out[item.key] = defaultItemValue(item, this.displayDataDir);
    }
    for (const [k, v] of Object.entries(overrides)) {
      if (v !== undefined) out[k] = structuredClone(v);
    }
    out['storage.dataDir'] = this.displayDataDir;
    const dataDir = this.displayDataDir.replace(/\/$/, '') || '.';
    out['storage.databasePath'] = `${dataDir}/solwind.sqlite`;
    out['upstream.managed.dataDir'] = `${dataDir}/native`;
    out['idMapping.salt'] = this.hashSalt;
    out['manager.password'] = '';
    out['upstream.requiredScopes'] = this.computeRequiredScopes(out);

    const hasExplicitBase = typeof overrides['media.proxy.publicBaseUrl'] === 'string' && overrides['media.proxy.publicBaseUrl'] !== '';
    if (!hasExplicitBase) {
      out['media.proxy.publicBaseUrl'] = publicBaseOverride ?? this.defaultDerivedPublicBaseUrl(out);
    }
    return out as GlobalValues;
  }

  getGlobal<K extends GlobalKey>(key: K): GlobalValues[K] {
    return this.resolveGlobal(this.globalOverrides)[key];
  }

  getAllGlobal(publicBaseOverride?: string): GlobalValues {
    return this.resolveGlobal(this.globalOverrides, publicBaseOverride);
  }

  getEndpoints(): EndpointFlatValues[] {
    return this.endpointList.map((ep) => structuredClone(ep));
  }

  getEndpoint(id: string): EndpointFlatValues | undefined {
    const found = this.endpointList.find((ep) => ep['endpoints[].id'] === id);
    return found ? structuredClone(found) : undefined;
  }

  gatewayConfig(): GatewayConfig {
    return buildGatewayConfig(this.resolveGlobal(this.globalOverrides), this.endpointList);
  }

  configTree(preferences = defaultPreferences()): ConfigTree {
    return {
      ...this.gatewayConfig(),
      preferences: buildPreferencesTree(preferences),
    };
  }

  secretValues(): string[] {
    const g = this.resolveGlobal(this.globalOverrides);
    const list = [g['upstream.tokenFile'], this.hashSalt];
    for (const ep of this.endpointList) {
      list.push(ep['endpoints[].accessToken'], ep['endpoints[].post.secret']);
    }
    return list.filter((s) => typeof s === 'string' && s.length >= 4);
  }

  private saveFile(nextRev: number, globalOverrides: Partial<Record<GlobalKey, unknown>>, endpoints: EndpointFlatValues[]): void {
    const payload: StoredConfigFile = {
      version: 1,
      revision: nextRev,
      global: globalOverrides,
      endpoints,
    };
    atomicPrivate(this.configPath, payload);
  }

  private computeGlobalRestartRequired(resolved: GlobalValues): GlobalKey[] {
    const list: GlobalKey[] = [];
    for (const item of GLOBAL_ITEMS) {
      if (item.apply !== 'restart') continue;
      const key = item.key as GlobalKey;
      if (!isDeepStrictEqual(resolved[key], this.bootGlobal[key])) {
        list.push(key);
      }
    }
    return list;
  }

  private computeEndpointRestartRequired(ep: EndpointFlatValues): EndpointKey[] {
    const boot = this.bootEndpoints.get(ep['endpoints[].id']);
    if (!boot) return [];
    const list: EndpointKey[] = [];
    for (const item of ENDPOINT_ITEMS) {
      if (item.apply !== 'restart') continue;
      const key = item.key as EndpointKey;
      if (!isDeepStrictEqual(ep[key], boot[key])) {
        list.push(key);
      }
    }
    return list;
  }

  publicGlobalValues(publicBaseOverride?: string): PublicValues<GlobalKey> {
    const resolved = this.resolveGlobal(this.globalOverrides, publicBaseOverride);
    const out: Record<string, unknown> = {};
    for (const item of GLOBAL_ITEMS) {
      const k = item.key as GlobalKey;
      if (k === 'manager.password') {
        out[k] = { configured: this.isPasswordConfiguredFn() };
      } else if (SECRET_KEYS.has(k)) {
        out[k] = { configured: Boolean(resolved[k]) };
      } else if (k === 'manager.bootstrapTokenFile') {
        // Never echo local bootstrap token path; keep string type per PublicValues<GlobalKey>.
        out[k] = '';
      } else {
        out[k] = resolved[k];
      }
    }
    return out as PublicValues<GlobalKey>;
  }

  publicEndpointValues(ep: EndpointFlatValues): PublicValues<EndpointKey> {
    const out: Record<string, unknown> = {};
    for (const item of ENDPOINT_ITEMS) {
      const k = item.key as EndpointKey;
      if (SECRET_KEYS.has(k)) {
        out[k] = { configured: Boolean(ep[k]) };
      } else {
        out[k] = structuredClone(ep[k]);
      }
    }
    return out as PublicValues<EndpointKey>;
  }

  snapshot(publicBaseOverride?: string): ConfigSnapshot {
    const baseGlobal = this.resolveGlobal(this.globalOverrides, publicBaseOverride);
    const derivedBase = publicBaseOverride ?? this.defaultDerivedPublicBaseUrl(baseGlobal as unknown as Record<string, unknown>);
    const resolved = this.resolveGlobal(this.globalOverrides, derivedBase);
    return {
      revision: this.rev,
      effectiveRevision: this.effectiveRev,
      values: this.publicGlobalValues(derivedBase),
      restartRequired: this.computeGlobalRestartRequired(resolved),
      applyErrors: structuredClone(this.lastApplyErrors),
      automatic: {
        'media.proxy.publicBaseUrl': { value: derivedBase },
      },
      observables: this.observablesFn(),
    };
  }

  private checkRevision(revision: unknown): void {
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
      throw new ConfigError('invalid_request', 400, 'revision 必须是非负整数', { revision: '必须是非负整数' });
    }
    if (revision !== this.rev) {
      throw new ConfigError('revision_conflict', 409, '配置已被其他操作更新，请刷新后重试');
    }
  }

  async patchGlobal(revision: unknown, patch: ValuePatch<GlobalKey>, publicBaseOverride?: string): Promise<ConfigSnapshot> {
    this.checkRevision(revision);
    if (!plain(patch)) {
      throw new ConfigError('invalid_request', 400, 'values 必须是对象');
    }

    const nextOverrides: Partial<Record<GlobalKey, unknown>> = structuredClone(this.globalOverrides);
    const derivedBase = publicBaseOverride ?? this.defaultDerivedPublicBaseUrl(this.resolveGlobal(this.globalOverrides, 'http://127.0.0.1:5180/media/') as unknown as Record<string, unknown>);
    const candidateUploadMax =
      typeof patch['media.upload.maxBytes'] === 'number'
        ? patch['media.upload.maxBytes']
        : typeof nextOverrides['media.upload.maxBytes'] === 'number'
          ? (nextOverrides['media.upload.maxBytes'] as number)
          : 0;

    let pendingPassword: string | null = null;

    for (const [rawKey, rawVal] of Object.entries(patch)) {
      if (rawVal === undefined) continue;
      const item = SCHEMA_BY_KEY.get(rawKey);
      if (!item || item.scope !== 'global') {
        throw new ConfigError('invalid_config', 400, `未知或非全局配置项：${rawKey}`, {
          [rawKey]: '不是有效的全局配置项',
        });
      }
      if (item.apply === 'readonly') {
        throw new ConfigError('readonly_field', 400, `${rawKey} 是只读配置项，不可修改`, {
          [rawKey]: '只读配置项不可修改',
        });
      }
      const key = rawKey as GlobalKey;

      // Secret retention semantics: empty string retains existing value.
      if (SECRET_KEYS.has(key) || item.secret) {
        if (rawVal === '') continue;
        const validated = validateSingleItem(item, rawVal, {
          uploadMaxBytes: candidateUploadMax,
          allowEphemeralPorts: this.allowEphemeralPorts,
        }) as string;
        if (key === 'manager.password') {
          pendingPassword = validated;
          continue;
        }
        nextOverrides[key] = validated;
        continue;
      }

      // Automatic publicBaseUrl: empty string or matching derived value stores as automatic (omitted from overrides).
      if (key === 'media.proxy.publicBaseUrl') {
        const str = checkCleanString(rawVal, key, { maxBytes: 2048, allowEmpty: true }).trim();
        if (str === '' || str === derivedBase) {
          delete nextOverrides[key];
        } else {
          nextOverrides[key] = validateSingleItem(item, str, {
            uploadMaxBytes: candidateUploadMax,
            allowEphemeralPorts: this.allowEphemeralPorts,
          });
        }
        continue;
      }

      nextOverrides[key] = validateSingleItem(item, rawVal, {
        uploadMaxBytes: candidateUploadMax,
        allowEphemeralPorts: this.allowEphemeralPorts,
      });
    }

    const candidateResolved = this.resolveGlobal(nextOverrides, derivedBase);
    this.validateTopology(candidateResolved, this.endpointList);

    if (pendingPassword !== null) {
      if (this.onPasswordChangeFn) {
        await this.onPasswordChangeFn(pendingPassword);
      } else {
        this.passwordConfiguredLocal = true;
      }
    }

    const nextRev = this.rev + 1;
    this.saveFile(nextRev, nextOverrides, this.endpointList);
    this.rev = nextRev;
    this.globalOverrides = nextOverrides;

    return this.snapshot(derivedBase);
  }

  private hasPendingRestart(): boolean {
    return this.computeGlobalRestartRequired(this.getAllGlobal()).length > 0 ||
      this.endpointList.some(ep => this.computeEndpointRestartRequired(ep).length > 0);
  }

  private hotGatewayConfig(): GatewayConfig {
    const global = this.getAllGlobal();
    for (const key of this.computeGlobalRestartRequired(global)) {
      Object.assign(global, { [key]: structuredClone(this.bootGlobal[key]) });
    }
    const endpoints = this.getEndpoints();
    for (const ep of endpoints) {
      const boot = this.bootEndpoints.get(ep['endpoints[].id']);
      if (boot) for (const key of this.computeEndpointRestartRequired(ep)) {
        Object.assign(ep, { [key]: structuredClone(boot[key]) });
      }
    }
    return buildGatewayConfig(global, endpoints);
  }

  async apply(publicBaseOverride?: string): Promise<ConfigSnapshot> {
    const gw = this.hotGatewayConfig();
    let errors: ConfigSnapshot['applyErrors'] = [];
    if (this.onApplyFn) {
      try {
        const res = await this.onApplyFn(gw);
        if (res?.errors?.length) errors = res.errors;
      } catch (err) {
        const code = err instanceof ConfigError ? err.code : 'apply_failed';
        const wording = err instanceof Error ? err.message : '应用配置失败';
        errors = [{ code, wording }];
      }
    }
    this.lastApplyErrors = errors;
    const derivedBase = publicBaseOverride ?? this.defaultDerivedPublicBaseUrl(this.resolveGlobal(this.globalOverrides, 'http://127.0.0.1:5180/media/') as unknown as Record<string, unknown>);
    const resolved = this.resolveGlobal(this.globalOverrides, derivedBase);
    const restartReq = this.computeGlobalRestartRequired(resolved);
    // Saves/applies never silently imply restart succeeded.
    if (errors.length === 0 && !this.hasPendingRestart()) {
      this.effectiveRev = this.rev;
    }
    return this.snapshot(derivedBase);
  }

  private generateEndpointId(preferredName?: string): string {
    const existing = new Set(this.endpointList.map((e) => e['endpoints[].id']));
    if (preferredName) {
      const slug = preferredName
        .toLowerCase()
        .replace(/[^a-z0-9_.-]+/g, '-')
        .replace(/^[^a-z0-9]+/, '')
        .replace(/-+$/, '')
        .slice(0, 48);
      if (slug && !existing.has(`ep-${slug}`)) return `ep-${slug}`;
    }
    for (let i = 0; i < 32; i++) {
      const candidate = `ep-${randomBytes(4).toString('hex')}`;
      if (!existing.has(candidate)) return candidate;
    }
    return `ep-${Date.now()}`;
  }

  async createEndpoint(
    patch: ValuePatch<EndpointKey>,
  ): Promise<{ flat: EndpointFlatValues; restartRequired: EndpointKey[]; applyErrors: ConfigSnapshot['applyErrors'] }> {
    if (!plain(patch)) {
      throw new ConfigError('invalid_request', 400, 'values 必须是对象');
    }
    const resolvedGlobal = this.resolveGlobal(this.globalOverrides);
    const uploadMax = resolvedGlobal['media.upload.maxBytes'];
    const nextEp = this.defaultEndpointFlat() as Record<string, unknown>;

    // Allow endpoints[].type and optional endpoints[].id on creation
    if (patch['endpoints[].type'] !== undefined) {
      const typeItem = SCHEMA_BY_KEY.get('endpoints[].type')!;
      nextEp['endpoints[].type'] = validateSingleItem(typeItem, patch['endpoints[].type'], {
        uploadMaxBytes: uploadMax,
        allowEphemeralPorts: this.allowEphemeralPorts,
      });
    }

    const rawName = typeof patch['endpoints[].name'] === 'string' && patch['endpoints[].name'] !== '同 ID'
      ? patch['endpoints[].name'].trim()
      : '';
    const rawId = typeof patch['endpoints[].id'] === 'string' && patch['endpoints[].id'] !== '' && patch['endpoints[].id'] !== '自动生成'
      ? patch['endpoints[].id'].trim()
      : '';

    const idItem = SCHEMA_BY_KEY.get('endpoints[].id')!;
    const finalId = rawId
      ? (validateSingleItem(idItem, rawId, { uploadMaxBytes: uploadMax, allowEphemeralPorts: this.allowEphemeralPorts }) as string)
      : this.generateEndpointId(rawName);
    nextEp['endpoints[].id'] = finalId;
    nextEp['endpoints[].name'] = rawName || finalId;

    // Pick a free default port for server-type endpoints if port wasn't explicitly specified
    const epType = nextEp['endpoints[].type'] as EndpointFlatValues['endpoints[].type'];
    if ((epType === 'wsServer' || epType === 'httpServer') && patch['endpoints[].port'] === undefined) {
      const usedPorts = new Set<number>([
        resolvedGlobal['manager.port'],
        ...this.endpointList
          .filter((e) => e['endpoints[].type'] === 'wsServer' || e['endpoints[].type'] === 'httpServer')
          .map((e) => e['endpoints[].port']),
      ]);
      let candidatePort = 3001;
      while (usedPorts.has(candidatePort) && candidatePort < 65535) candidatePort++;
      nextEp['endpoints[].port'] = candidatePort;
    }

    for (const [rawKey, rawVal] of Object.entries(patch)) {
      if (rawVal === undefined || rawKey === 'endpoints[].id' || rawKey === 'endpoints[].type') continue;
      if (rawKey === 'endpoints[].name' && (rawVal === '' || rawVal === '同 ID')) continue;
      const item = SCHEMA_BY_KEY.get(rawKey);
      if (!item || item.scope !== 'endpoint') {
        throw new ConfigError('invalid_config', 400, `未知端点配置项：${rawKey}`, {
          [rawKey]: '不是有效的端点配置项',
        });
      }
      if (item.apply === 'readonly') {
        throw new ConfigError('readonly_field', 400, `${rawKey} 不可修改`, { [rawKey]: '只读配置项不可修改' });
      }
      if (SECRET_KEYS.has(rawKey) || item.secret) {
        if (rawVal === '') continue;
      }
      nextEp[rawKey] = validateSingleItem(item, rawVal, {
        uploadMaxBytes: uploadMax,
        allowEphemeralPorts: this.allowEphemeralPorts,
      });
    }

    const typedEp = nextEp as EndpointFlatValues;
    this.validateEndpointRules(typedEp);
    const nextList = [...this.endpointList, typedEp];
    this.validateTopology(resolvedGlobal, nextList);

    const nextRev = this.rev + 1;
    this.saveFile(nextRev, this.globalOverrides, nextList);
    this.rev = nextRev;
    this.endpointList = nextList;
    this.bootEndpoints.set(finalId, structuredClone(typedEp));

    const applied = await this.applyEndpointChange();
    if (applied.errors.length === 0 && !this.hasPendingRestart()) {
      this.effectiveRev = this.rev;
    }
    return {
      flat: structuredClone(typedEp),
      restartRequired: [],
      applyErrors: applied.errors,
    };
  }

  async patchEndpoint(
    id: string,
    revision: unknown,
    patch: ValuePatch<EndpointKey>,
  ): Promise<{ flat: EndpointFlatValues; restartRequired: EndpointKey[]; applyErrors: ConfigSnapshot['applyErrors'] }> {
    this.checkRevision(revision);
    if (!plain(patch)) {
      throw new ConfigError('invalid_request', 400, 'values 必须是对象');
    }
    const idx = this.endpointList.findIndex((e) => e['endpoints[].id'] === id);
    if (idx === -1) {
      throw new ConfigError('not_found', 404, `端点 ${id} 不存在`);
    }
    const resolvedGlobal = this.resolveGlobal(this.globalOverrides);
    const uploadMax = resolvedGlobal['media.upload.maxBytes'];
    const current = this.endpointList[idx];
    const nextEp = structuredClone(current) as Record<string, unknown>;

    for (const [rawKey, rawVal] of Object.entries(patch)) {
      if (rawVal === undefined) continue;
      const item = SCHEMA_BY_KEY.get(rawKey);
      if (!item || item.scope !== 'endpoint') {
        throw new ConfigError('invalid_config', 400, `未知端点配置项：${rawKey}`, {
          [rawKey]: '不是有效的端点配置项',
        });
      }
      if (item.apply === 'readonly') {
        if (isDeepStrictEqual(rawVal, current[rawKey as EndpointKey])) continue;
        throw new ConfigError('readonly_field', 400, `${rawKey} 创建后不可修改`, {
          [rawKey]: '只读配置项不可修改',
        });
      }
      if (SECRET_KEYS.has(rawKey) || item.secret) {
        if (rawVal === '') continue;
      }
      nextEp[rawKey] = validateSingleItem(item, rawVal, {
        uploadMaxBytes: uploadMax,
        allowEphemeralPorts: this.allowEphemeralPorts,
      });
    }

    const typedEp = nextEp as EndpointFlatValues;
    this.validateEndpointRules(typedEp);
    const nextList = this.endpointList.map((e, i) => (i === idx ? typedEp : e));
    this.validateTopology(resolvedGlobal, nextList);

    const nextRev = this.rev + 1;
    this.saveFile(nextRev, this.globalOverrides, nextList);
    this.rev = nextRev;
    this.endpointList = nextList;

    const restartReq = this.computeEndpointRestartRequired(typedEp);
    const applied = await this.applyEndpointChange();
    if (applied.errors.length === 0 && !this.hasPendingRestart() && this.computeGlobalRestartRequired(resolvedGlobal).length === 0) {
      this.effectiveRev = this.rev;
    }

    return {
      flat: structuredClone(typedEp),
      restartRequired: restartReq,
      applyErrors: applied.errors,
    };
  }

  async deleteEndpoint(id: string, revision: unknown): Promise<void> {
    this.checkRevision(revision);
    const idx = this.endpointList.findIndex((e) => e['endpoints[].id'] === id);
    if (idx === -1) {
      throw new ConfigError('not_found', 404, `端点 ${id} 不存在`);
    }
    const nextList = this.endpointList.filter((_, i) => i !== idx);
    const nextRev = this.rev + 1;
    this.saveFile(nextRev, this.globalOverrides, nextList);
    this.rev = nextRev;
    this.endpointList = nextList;
    this.bootEndpoints.delete(id);

    const resolvedGlobal = this.resolveGlobal(this.globalOverrides);
    const applied = await this.applyEndpointChange();
    if (applied.errors.length === 0 && !this.hasPendingRestart()) {
      this.effectiveRev = this.rev;
    }
  }

  endpointEditor(id: string, toDto: (flat: EndpointFlatValues) => EndpointEditor['endpoint']): EndpointEditor {
    const ep = this.endpointList.find((e) => e['endpoints[].id'] === id);
    if (!ep) {
      throw new ConfigError('not_found', 404, `端点 ${id} 不存在`);
    }
    return {
      endpoint: toDto(ep),
      revision: this.rev,
      values: this.publicEndpointValues(ep),
      restartRequired: this.computeEndpointRestartRequired(ep),
      applyErrors: structuredClone(this.lastApplyErrors),
    };
  }

  private async applyEndpointChange(): Promise<{ errors: ConfigSnapshot['applyErrors'] }> {
    let errors: ConfigSnapshot['applyErrors'] = [];
    if (this.onApplyFn) {
      try {
        const res = await this.onApplyFn(this.hotGatewayConfig());
        if (res?.errors?.length) errors = res.errors;
      } catch (err) {
        const code = err instanceof ConfigError ? err.code : 'apply_failed';
        const wording = err instanceof Error ? err.message : '应用端点配置失败';
        errors = [{ code, wording }];
      }
    }
    this.lastApplyErrors = errors;
    return { errors };
  }
}

export type { ConfigKey };
