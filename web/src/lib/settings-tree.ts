// 设置的分类树：一级=领域，二级=小节，叶子=配置项 key。
// 规则：按“这个配置管的是谁”分，而不是按实现模块分。
//   微信侧 = agent-wechat 上游；网络 = 管理面板监听（媒体与面板共用端口）；OneBot 协议 = 协议层语义（ID、返回码、端点）；
//   权限与安全 = 谁能登录面板、谁能做什么；消息与媒体 = 媒体对外地址、令牌、各类媒体怎么交给后端、后端发来的媒体；可靠性 = 断线/重放/不确定；
//   数据与日志 = 存在哪、留多久；界面偏好 = 只存在浏览器。
// 每个端点自己的设置（连接、鉴权、心跳、队列、过滤、权限、限速）在端点编辑器里，结构见 ENDPOINT_SECTIONS。
import { CONFIG, type ConfigItem } from "@/lib/config-schema";

export interface SettingsSection {
  id: string;
  label: string;
  description?: string;
  keys: string[];
  /** 不含配置项、只放说明或操作的小节 */
  kind?: "endpoint-link" | "id-export";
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
    id: "wechat",
    label: "微信侧",
    icon: "smartphone",
    description: "agent-wechat 上游：怎么运行、怎么鉴权、怎么登录、请求多久超时。",
    sections: [
      { id: "runtime", label: "运行方式", description: "使用内置 daemon 还是连接已有的 daemon。", keys: ["upstream.mode", "upstream.url", "upstream.accountId", "upstream.consumerName", "upstream.managed.executable", "upstream.managed.dataDir", "upstream.managed.listen"] },
      { id: "auth", label: "鉴权与证书", description: "solwind 访问上游时使用的 token 和证书。", keys: ["upstream.tokenFile", "upstream.requiredScopes", "upstream.caCertFile"] },
      { id: "login", label: "登录", description: "扫码登录的方式、超时和二维码刷新。", keys: ["upstream.login.strategy", "upstream.login.timeoutSeconds", "upstream.login.computerName", "upstream.login.qrRefreshMode", "upstream.login.maxRefreshes", "upstream.autoConnect", "gateway.autoStart"] },
      { id: "requests", label: "请求与事件流", description: "调用上游接口和订阅事件流的超时、巡检、重连。", keys: ["upstream.requestTimeoutMs", "upstream.sendTimeoutMs", "upstream.statusIntervalMs", "upstream.sse.reconnectBackoffMs"] },
      { id: "account", label: "账号行为", description: "交给上游执行的账号级行为。", keys: ["upstream.accountSettings.autoDownloadMaxBytes", "upstream.readPolicy"] },
    ],
  },
  {
    id: "network",
    label: "网络",
    icon: "network",
    description: "solwind 自己监听在哪里。媒体链接和面板共用同一个端口，对外地址在“消息与媒体”里设置。",
    sections: [
      { id: "manager", label: "管理面板监听", description: "这个页面的监听地址和允许的访问来源。", keys: ["manager.host", "manager.port", "manager.allowedHosts", "manager.trustProxy"] },
      { id: "endpoints", label: "OneBot 端点的端口", description: "每个端点的监听地址、端口和目标 URL 在端点里单独设置。", keys: [], kind: "endpoint-link" },
    ],
  },
  {
    id: "onebot",
    label: "OneBot 协议",
    icon: "cable",
    description: "协议层的约定：微信 ID 如何变成数字 ID、特殊情况返回什么。",
    sections: [
      { id: "id-mapping", label: "ID 映射", description: "wxid 和群 ID 换算成 OneBot 数字号的规则。换机器时要连同哈希盐一起迁移，否则所有数字号都会变。", keys: ["idMapping.scheme", "idMapping.range", "idMapping.salt", "idMapping.messageRetentionDays"] },
      { id: "id-export", label: "导出与导入映射", keys: [], kind: "id-export" },
      { id: "retcode", label: "返回码", description: "OneBot 标准没有覆盖的情况。", keys: ["reliability.uncertainSendRetcode"] },
      { id: "endpoints", label: "WebSocket / HTTP 端点", description: "连接方式、心跳、重连、消息格式、兼容身份都按端点设置。", keys: [], kind: "endpoint-link" },
    ],
  },
  {
    id: "security",
    label: "权限与安全",
    icon: "shield",
    description: "谁能登录这个面板，整个实例允许做什么。",
    sections: [
      { id: "panel-login", label: "面板登录", description: "管理密码、首次初始化和登录会话。", keys: ["manager.password", "manager.bootstrapTokenFile", "manager.session.idleMinutes", "manager.session.absoluteHours", "manager.loginThrottle"] },
      { id: "capabilities", label: "能力开关", description: "全局关闭后，任何端点都不能使用。", keys: ["features.groupAdmin"] },
      { id: "rate", label: "实例限速", description: "所有端点加起来的发送上限，叠加在每个端点自己的限速之上。", keys: ["policy.instanceRateLimitPerMinute"] },
      { id: "endpoints", label: "端点权限", description: "每个后端能收到哪些消息、能调用哪些 action，在端点的“入站过滤”和“出站权限”里设置。", keys: [], kind: "endpoint-link" },
    ],
  },
  {
    id: "features",
    label: "消息与媒体",
    icon: "image",
    description: "后端从哪里下载媒体，图片、语音、文件、视频分别怎么交给后端，以及后端发来的媒体允许读取哪些地方。",
    sections: [
      { id: "media-address", label: "对外地址与链接", description: "所有媒体链接共用的地址和有效期。", keys: ["media.proxy.publicBaseUrl", "media.proxy.tokenTtlSeconds", "media.proxy.singleUse"] },
      { id: "download", label: "下载时机", description: "什么时候向 agent-wechat 要媒体文件。", keys: ["media.download.when", "media.download.readyTimeoutMs", "media.download.maxBytes"] },
      { id: "image", label: "图片", keys: ["media.image.fileField"] },
      { id: "voice", label: "语音", keys: ["media.voice.transcodeFormat", "media.voice.ffmpegPath"] },
      { id: "file-video", label: "文件与视频", keys: ["media.file.urlInSegment", "media.video.mode"] },
      { id: "outbound", label: "后端发来的媒体", description: "后端用链接、本地路径或 Base64 发送图片和文件时，solwind 允许读取的范围和大小。", keys: ["media.remote.allowPrivateNetwork", "media.fileUri.allowedDirs", "media.upload.maxBytes"] },
      { id: "cache", label: "媒体缓存", keys: ["media.cache.maxBytes"] },
    ],
  },
  {
    id: "reliability",
    label: "可靠性",
    icon: "lifebuoy",
    description: "断线、重启、事件过期和发送结果不确定时的处理方式。",
    sections: [
      { id: "cursor", label: "事件游标", description: "solwind 记录自己读到了上游事件流的哪个位置。", keys: ["reliability.initialCursor", "reliability.onCursorExpired", "reliability.resumeFromNewestAction", "reliability.upstreamAckAfter"] },
      { id: "retention", label: "记录保留", keys: ["reliability.sendIntentRetentionDays", "reliability.postAttemptRetentionDays"] },
    ],
  },
  {
    id: "data",
    label: "数据与日志",
    icon: "database",
    description: "数据存在哪里，消息日志和运行日志保留多少。",
    sections: [
      { id: "storage", label: "存储位置", keys: ["storage.dataDir", "storage.databasePath"] },
      { id: "message-log", label: "消息日志", description: "“消息”页显示的内容。", keys: ["messageLog.enabled", "messageLog.maxEntries", "messageLog.persist", "messageLog.includeBody", "messageLog.recordOutbound"] },
      { id: "run-log", label: "运行日志", description: "“运行日志”页显示的内容。", keys: ["manager.logLevel", "manager.logMaxEntries"] },
    ],
  },
  {
    id: "ui",
    label: "界面偏好",
    icon: "palette",
    description: "只保存在当前浏览器，不影响 solwind 本身。",
    sections: [
      { id: "appearance", label: "外观", keys: CONFIG.filter((c) => c.key.startsWith("preferences.appearance.")).map((c) => c.key) },
      { id: "layout", label: "布局与刷新", keys: ["preferences.layout.overviewWidgets", "preferences.layout.navItems", "preferences.layout.defaultRoute", "preferences.pollIntervalSeconds"] },
      { id: "logs-view", label: "运行日志视图", keys: ["preferences.logs.levels", "preferences.logs.autoScrollWrap"] },
      { id: "messages-view", label: "消息视图", keys: CONFIG.filter((c) => c.key.startsWith("preferences.messageLog.")).map((c) => c.key) },
    ],
  },
];

/** 端点编辑器的小节；keys 省略 endpoints[]. 前缀。only 表示只对某些端点类型显示。 */
export type EndpointType = "wsClient" | "wsServer" | "httpServer" | "httpPost";
export const ENDPOINT_SECTIONS: { id: string; label: string; description?: string; keys: string[]; only?: Partial<Record<string, EndpointType[]>>; note?: string }[] = [
  { id: "basic", label: "基本", keys: ["name", "enabled", "id", "type"] },
  {
    id: "network",
    label: "网络与连接",
    description: "监听地址或目标 URL，以及 WebSocket 的角色。",
    keys: ["host", "port", "path", "url", "role", "enableWebSocket", "enableSse", "maxConnections", "maxPayloadBytes"],
    only: {
      host: ["wsServer", "httpServer"],
      port: ["wsServer", "httpServer"],
      path: ["wsServer", "httpServer"],
      url: ["wsClient", "httpPost"],
      role: ["wsClient", "wsServer"],
      enableWebSocket: ["httpServer"],
      enableSse: ["httpServer"],
      maxConnections: ["wsServer", "httpServer"],
      maxPayloadBytes: ["wsClient", "wsServer", "httpServer"],
    },
  },
  {
    id: "auth",
    label: "鉴权",
    description: "后端和 solwind 互相确认身份。",
    keys: ["accessToken", "allowQueryToken", "post.secret"],
    only: { accessToken: ["wsClient", "wsServer", "httpServer"], allowQueryToken: ["wsServer", "httpServer"], "post.secret": ["httpPost"] },
  },
  {
    id: "keepalive",
    label: "心跳与重连",
    keys: ["heartbeatIntervalMs", "reconnectIntervalMs", "post.timeoutMs"],
    only: { heartbeatIntervalMs: ["wsClient", "wsServer"], reconnectIntervalMs: ["wsClient"], "post.timeoutMs": ["httpPost"] },
  },
  {
    id: "compat",
    label: "协议兼容",
    description: "让不同后端把 solwind 当成它认识的实现。",
    keys: ["messageFormat", "reportSelfMessage", "compat.identity", "compat.voiceFormat", "post.quickOperation", "debug"],
    only: { "post.quickOperation": ["httpPost"] },
  },
  {
    id: "queue",
    label: "投递队列",
    description: "后端断开期间先把事件存下来，恢复后按顺序补发。每个端点各有一个队列，互不影响。",
    note: "条数上限和占用上限哪个先到按哪个算。队列满时只影响这个端点，不会拖慢微信收消息，也不会影响其他端点。",
    keys: ["outbox.maxPending", "outbox.maxMB", "outbox.onFull", "outbox.maxAgeSeconds", "outbox.whileDisabled"],
  },
  { id: "inbound", label: "入站过滤", description: "这个后端能收到哪些微信消息。", note: "只影响之后收到的消息。名单填原生 ID（wxid 或 …@chatroom），# 后面可以写备注。", keys: CONFIG.filter((c) => c.key.startsWith("endpoints[].policy.inbound.")).map((c) => c.key.replace("endpoints[].", "")) },
  {
    id: "outbound",
    label: "出站权限",
    description: "这个后端能对微信做什么。",
    note: "这里限制的是这个后端最多能做什么。后端自己的管理员名单仍然有效，两者取交集。",
    keys: [...CONFIG.filter((c) => /^endpoints\[\]\.policy\.(outbound|actions)\./.test(c.key)).map((c) => c.key.replace("endpoints[].", "")), "policy.unsupportedSegment"],
  },
  { id: "rate", label: "限速", keys: CONFIG.filter((c) => c.key.startsWith("endpoints[].policy.rateLimit.")).map((c) => c.key.replace("endpoints[].", "")) },
];

export const endpointItem = (k: string): ConfigItem | undefined => CONFIG.find((c) => c.key === `endpoints[].${k}`) ?? CONFIG.find((c) => c.key === k);
export const itemsOf = (keys: string[]) => keys.map((k) => CONFIG.find((c) => c.key === k)).filter(Boolean) as ConfigItem[];

/** 开发期自检：每个配置项都必须出现在某个位置。 */
export function uncoveredKeys(): string[] {
  const used = new Set<string>();
  SETTINGS_TREE.forEach((c) => c.sections.forEach((s) => s.keys.forEach((k) => used.add(k))));
  ENDPOINT_SECTIONS.forEach((s) => s.keys.forEach((k) => used.add(endpointItem(k)?.key ?? k)));
  return CONFIG.map((c) => c.key).filter((k) => !used.has(k));
}
