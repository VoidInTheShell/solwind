// 设置分类树：一级=用户视角领域（5 个配置分类 + 关于），二级=分组卡片，组内分“常用”与“高级”。
// 每个端点自己的设置在端点编辑器里（4 个页签），结构见 ENDPOINT_SECTIONS。
import { CONFIG, type ConfigItem } from "@/lib/config-schema";
import { WIRED_PREFERENCES } from "@/lib/preferences";

export type RunMode = "managed" | "headless";
export type EndpointType = "wsClient" | "wsServer" | "httpServer" | "httpPost";

export interface SettingsSection {
  id: string;
  label: string;
  description?: string;
  /** 默认直接展示的常用项 */
  common: string[];
  /** 收在同组“高级设置（N）”折叠区里的项 */
  advanced: string[];
  /** 按运行模式过滤（未列出的项在两种模式下均显示） */
  onlyMode?: Partial<Record<string, RunMode>>;
}

export interface SettingsCategory {
  id: string;
  label: string;
  icon: string;
  description: string;
  sections: SettingsSection[];
}

export const SETTINGS_TREE: SettingsCategory[] = [
  {
    id: "media",
    label: "消息与媒体",
    icon: "image",
    description: "机器人从哪里下载媒体，图片、语音、视频、表情和文件怎么处理，以及机器人发媒体时的限制。",
    sections: [
      {
        id: "inbound-media",
        label: "入站媒体",
        description: "微信收到的图片、语音、视频、表情包和文件如何提供给机器人。",
        common: [
          "media.proxy.publicBaseUrl",
          "media.voice.transcodeFormat",
          "media.video.mode",
          "media.download.when",
        ],
        advanced: [
          "media.sticker.mode",
          "media.download.readyTimeoutMs",
          "media.download.maxBytes",
          "media.proxy.tokenTtlSeconds",
          "media.file.urlInSegment",
        ],
      },
      {
        id: "outbound-media",
        label: "出站媒体",
        description: "机器人通过网址、本地路径或数据发送图片和文件时的大小与来源限制。",
        common: [],
        advanced: [
          "media.upload.maxBytes",
          "media.fileUri.allowedDirs",
          "media.remote.allowPrivateNetwork",
        ],
      },
    ],
  },
  {
    id: "wechat",
    label: "微信连接",
    icon: "smartphone",
    description: "微信登录设备名、收发总开关，以及微信服务连接与超时设置。",
    sections: [
      {
        id: "login",
        label: "账号与登录",
        description: "扫码登录的设备名称、收发总开关和二维码刷新方式。",
        common: [
          "upstream.login.computerName",
          "gateway.autoStart",
        ],
        advanced: [
          "upstream.login.strategy",
          "upstream.login.timeoutSeconds",
          "upstream.login.qrRefreshMode",
          "upstream.login.maxRefreshes",
          "reliability.initialCursor",
        ],
      },
      {
        id: "connection",
        label: "连接与超时",
        description: "微信服务连接地址、超时等待时间和断线重连策略。",
        common: [],
        advanced: [
          "upstream.url",
          "upstream.accountId",
          "upstream.consumerName",
          "upstream.sendTimeoutMs",
          "upstream.requestTimeoutMs",
          "upstream.statusIntervalMs",
          "upstream.sse.reconnectBackoffMs",
        ],
        onlyMode: {
          "upstream.url": "headless",
          "upstream.accountId": "headless",
          "upstream.consumerName": "headless",
        },
      },
    ],
  },
  {
    id: "security",
    label: "安全与访问",
    icon: "shield",
    description: "管理面板密码、局域网或反向代理访问地址，以及全局高风险权限与发送上限。",
    sections: [
      {
        id: "panel-access",
        label: "面板与访问",
        description: "管理密码、允许打开面板的地址以及登录会话超时。",
        common: [
          "manager.password",
          "manager.allowedHosts",
        ],
        advanced: [
          "manager.host",
          "manager.port",
          "manager.session.idleMinutes",
          "manager.session.absoluteHours",
        ],
      },
      {
        id: "global-policy",
        label: "全局权限与限速",
        description: "作用于所有机器人端点的总闸门与总发送频率上限。",
        common: [],
        advanced: [
          "features.groupAdmin",
          "policy.instanceRateLimitPerMinute",
        ],
      },
    ],
  },
  {
    id: "data",
    label: "数据与日志",
    icon: "database",
    description: "消息流水隐私开关、运行日志级别，以及本地数据保留天数。",
    sections: [
      {
        id: "message-log",
        label: "消息日志",
        description: "控制面板“消息”页展示和保存的内容。",
        common: [
          "messageLog.enabled",
          "messageLog.includeBody",
        ],
        advanced: [
          "messageLog.maxEntries",
          "messageLog.persist",
          "messageLog.recordOutbound",
        ],
      },
      {
        id: "run-log",
        label: "运行日志",
        description: "控制面板“运行日志”页记录的详细程度和保留条数。",
        common: [
          "manager.logLevel",
        ],
        advanced: [
          "manager.logMaxEntries",
        ],
      },
      {
        id: "retention",
        label: "数据保留",
        description: "各类历史记录的自动清理周期。",
        common: [],
        advanced: [
          "idMapping.messageRetentionDays",
          "reliability.sendIntentRetentionDays",
          "reliability.postAttemptRetentionDays",
        ],
      },
    ],
  },
  {
    id: "ui",
    label: "界面偏好",
    icon: "palette",
    description: "只保存在当前浏览器，不影响网关本身的运行。",
    sections: [
      {
        id: "preferences",
        label: "外观与视图默认设置",
        common: [
          "preferences.appearance.mode",
          "preferences.messageLog.autoRefresh",
          "preferences.appearance.timeFormat",
        ],
        advanced: [
          "preferences.layout.defaultRoute",
          "preferences.logs.levels",
          "preferences.logs.autoScrollWrap",
        ],
      },
    ],
  },
];

export function visibleSectionKeys(s: SettingsSection, mode: RunMode): { common: string[]; advanced: string[] } {
  const keep = (k: string) => !s.onlyMode?.[k] || s.onlyMode[k] === mode;
  return {
    common: s.common.filter(keep),
    advanced: s.advanced.filter(keep),
  };
}

export type EndpointValues = Record<string, unknown>;

export function endpointHasEvents(kind: EndpointType, values: EndpointValues): boolean {
  if (kind === "httpPost") return true;
  if (kind === "httpServer") return Boolean(values["endpoints[].enableWebSocket"]);
  return values["endpoints[].role"] !== "Api";
}

export function endpointHasActions(kind: EndpointType, values: EndpointValues): boolean {
  if (kind === "httpPost") return false;
  if (kind === "httpServer") return true;
  return values["endpoints[].role"] !== "Event";
}

export interface EndpointSection {
  id: string;
  label: string;
  description?: string;
  note?: string;
  common: string[];
  advanced: string[];
  /** 页签级显示条件 */
  tabWhen?: (kind: EndpointType, values: EndpointValues) => boolean;
  /** 字段级按端点类型限制 */
  only?: Partial<Record<string, EndpointType[]>>;
  /** 字段级动态条件（按角色、父选项等显隐） */
  when?: Partial<Record<string, (kind: EndpointType, values: EndpointValues) => boolean>>;
}

/** 端点编辑器的 4 个核心页签；keys 省略 endpoints[]. 前缀。 */
export const ENDPOINT_SECTIONS: EndpointSection[] = [
  {
    id: "connection",
    label: "连接与鉴权",
    description: "端点名称、连接地址、访问令牌，以及路径、心跳和重连参数。",
    common: ["name", "enabled", "host", "port", "url", "accessToken", "post.secret"],
    advanced: [
      "accessToken",
      "path",
      "role",
      "enableWebSocket",
      "allowQueryToken",
      "heartbeatIntervalMs",
      "reconnectIntervalMs",
      "post.timeoutMs",
      "maxConnections",
      "maxPayloadBytes",
    ],
    only: {
      host: ["wsServer", "httpServer"],
      port: ["wsServer", "httpServer"],
      path: ["wsServer", "httpServer"],
      url: ["wsClient", "httpPost"],
      role: ["wsClient", "wsServer"],
      enableWebSocket: ["httpServer"],
      allowQueryToken: ["wsServer", "httpServer"],
      "post.secret": ["httpPost"],
      "post.timeoutMs": ["httpPost"],
      reconnectIntervalMs: ["wsClient", "httpPost"],
      maxConnections: ["wsServer", "httpServer"],
      maxPayloadBytes: ["wsClient", "wsServer", "httpServer"],
    },
    when: {
      heartbeatIntervalMs: (kind, values) =>
        kind === "wsClient" || kind === "wsServer" || kind === "httpPost" || (kind === "httpServer" && Boolean(values["endpoints[].enableWebSocket"])),
    },
  },
  {
    id: "inbound",
    label: "入站过滤",
    description: "控制哪些微信消息、撤回通知和好友申请会转发给这个机器人。",
    note: "只影响之后收到的消息。名单填原生 ID（wxid 或 …@chatroom），# 后面可以写备注。",
    tabWhen: endpointHasEvents,
    common: [
      "policy.inbound.groupMode",
      "policy.inbound.groupAllowlist",
      "policy.inbound.groupBlocklist",
      "policy.inbound.groupAtSelfOnly",
      "policy.inbound.privateEnabled",
      "policy.inbound.privateAllowlist",
    ],
    advanced: [
      "policy.inbound.userBlocklist",
      "policy.inbound.conversationTypes",
      "policy.inbound.officialAccountAsNotice",
      "policy.inbound.systemAsNotice",
      "policy.inbound.forwardRecalls",
      "policy.inbound.forwardFriendRequests",
      "policy.inbound.messageTypes",
    ],
    when: {
      "policy.inbound.groupAllowlist": (_kind, v) => v["endpoints[].policy.inbound.groupMode"] === "allowlist",
      "policy.inbound.groupBlocklist": (_kind, v) => v["endpoints[].policy.inbound.groupMode"] === "blocklist",
      "policy.inbound.groupAtSelfOnly": (_kind, v) => v["endpoints[].policy.inbound.groupMode"] !== "none",
      "policy.inbound.privateAllowlist": (_kind, v) => Boolean(v["endpoints[].policy.inbound.privateEnabled"]),
    },
  },
  {
    id: "outbound",
    label: "出站权限与限速",
    description: "限制这个机器人可以对微信做什么，以及最多发多快。",
    note: "这里限制的是这个机器人最多能做什么；机器人自己的管理员名单仍然有效，两者同时生效。",
    tabWhen: endpointHasActions,
    common: [
      "policy.actions.send",
      "policy.outbound.targetScope",
      "policy.actions.recall",
      "policy.rateLimit.perConversationPerMinute",
    ],
    advanced: [
      "policy.outbound.replyWindowSeconds",
      "policy.actions.groupAdmin",
      "policy.actions.friendRequest",
      "policy.actions.deny",
      "policy.unsupportedSegment",
      "policy.rateLimit.globalPerMinute",
      "policy.rateLimit.burst",
      "policy.rateLimit.onExceed",
      "policy.rateLimit.minIntervalMs",
    ],
    when: {
      "policy.outbound.replyWindowSeconds": (_kind, v) => v["endpoints[].policy.outbound.targetScope"] === "replied_only",
    },
  },
  {
    id: "compat",
    label: "兼容与队列",
    description: "消息格式、兼容身份以及机器人离线时的暂存队列设置。",
    note: "每个端点拥有独立的离线暂存队列，互不影响；占满时不会拖慢微信收消息，也不会影响其他机器人。",
    common: [],
    advanced: [
      "messageFormat",
      "reportSelfMessage",
      "compat.identity",
      "compat.voiceFormat",
      "outbox.maxMB",
      "outbox.onFull",
      "outbox.whileDisabled",
    ],
    when: {
      reportSelfMessage: endpointHasEvents,
      "compat.identity": endpointHasActions,
      "outbox.maxMB": endpointHasEvents,
      "outbox.onFull": endpointHasEvents,
      "outbox.whileDisabled": endpointHasEvents,
    },
  },
];

export const endpointItem = (k: string): ConfigItem | undefined =>
  CONFIG.find((c) => c.key === `endpoints[].${k}`) ?? CONFIG.find((c) => c.key === k);

export const itemsOf = (keys: string[]) => keys.map((k) => CONFIG.find((c) => c.key === k)).filter(Boolean) as ConfigItem[];

/** 按端点类型和当前表单值过滤某页签中实际展示的常用项与高级项。 */
export function visibleEndpointSectionItems(
  sec: EndpointSection,
  kind: EndpointType,
  values: EndpointValues,
  _isNew?: boolean,
): { common: ConfigItem[]; advanced: ConfigItem[] } {
  const allowed = (k: string) => {
    if (sec.only?.[k] && !sec.only[k]!.includes(kind)) return false;
    if (sec.when?.[k] && !sec.when[k]!(kind, values)) return false;
    return true;
  };
  // httpPost: accessToken 在高级区，其余类型在常用区
  const commonKeys = sec.common.filter((k) => !(sec.id === "connection" && k === "accessToken" && kind === "httpPost") && allowed(k));
  const commonSet = new Set(commonKeys);
  const advancedKeys = sec.advanced.filter((k) => !commonSet.has(k) && allowed(k));
  return {
    common: commonKeys.map(endpointItem).filter(Boolean) as ConfigItem[],
    advanced: advancedKeys.map(endpointItem).filter(Boolean) as ConfigItem[],
  };
}

/** 所有可能由端点编辑器编辑的 ConfigItem（不依赖动态显隐，用于初始化表单值）。 */
export function allEndpointItemsForKind(kind: EndpointType): ConfigItem[] {
  const keys = new Set<string>();
  for (const sec of ENDPOINT_SECTIONS) {
    for (const k of [...sec.common, ...sec.advanced]) {
      if (sec.only?.[k] && !sec.only[k]!.includes(kind)) continue;
      keys.add(k);
    }
  }
  return [...keys].map(endpointItem).filter(Boolean) as ConfigItem[];
}

/** 保留在 schema/store 中但不在管理面板设置表单渲染的键（8 项部署路径 + 4 项只读状态）。 */
export const HIDDEN_PANEL_KEYS = new Set<string>([
  "upstream.managed.executable",
  "upstream.managed.dataDir",
  "upstream.managed.listen",
  "upstream.tokenFile",
  "media.voice.ffmpegPath",
  "storage.dataDir",
  "storage.databasePath",
  "manager.bootstrapTokenFile",
  "upstream.mode",
  "upstream.requiredScopes",
  "endpoints[].id",
  "endpoints[].type",
]);

/** 开发期自检：除有意隐藏项外，每个配置项都必须出现在某个位置。 */
export function uncoveredKeys(): string[] {
  const used = new Set<string>();
  SETTINGS_TREE.forEach((c) =>
    c.sections.forEach((s) => {
      s.common.forEach((k) => used.add(k));
      s.advanced.forEach((k) => used.add(k));
    }),
  );
  ENDPOINT_SECTIONS.forEach((s) => {
    s.common.forEach((k) => used.add(endpointItem(k)?.key ?? k));
    s.advanced.forEach((k) => used.add(endpointItem(k)?.key ?? k));
  });
  return CONFIG.map((c) => c.key).filter(
    (k) => !used.has(k) && !HIDDEN_PANEL_KEYS.has(k) && !(k.startsWith("preferences.") && !WIRED_PREFERENCES.includes(k)),
  );
}
