/** Canonical key spelling: web/src/lib/config-schema.ts. Resolved values after config-load validation.
 * Lists use arrays even where the default is a human-readable label. Secrets are write-only in panel DTOs.
 */
export interface ConfigValues {
  /** 微信服务运行方式; global; restart. */
  "upstream.mode": "managed" | "headless";
  /** 外部微信服务地址; global; restart. */
  "upstream.url": string;
  /** 外部服务账号标识; global; restart; 1..256 字节，无空白/斜杠. */
  "upstream.accountId": string;
  /** 外部服务访问密钥文件; global; restart. */
  "upstream.tokenFile": string;
  /** 微信服务所需权限; global; readonly. */
  "upstream.requiredScopes": string[];
  /** 普通查询超时（毫秒）; global; hot; 1..120000. */
  "upstream.requestTimeoutMs": number;
  /** 消息发送等待超时（毫秒）; global; hot; 1..120000. */
  "upstream.sendTimeoutMs": number;
  /** 在线状态检查间隔（毫秒）; global; hot; 1000..120000. */
  "upstream.statusIntervalMs": number;
  /** 消息通道重连间隔（毫秒）; global; hot. */
  "upstream.sse.reconnectBackoffMs": string;
  /** 消息读取标识名; global; restart. */
  "upstream.consumerName": string;
  /** 内置客户端程序路径; global; restart. */
  "upstream.managed.executable": string;
  /** 内置客户端数据目录; global; readonly. */
  "upstream.managed.dataDir": string;
  /** 内置客户端内部地址; global; readonly. */
  "upstream.managed.listen": string;
  /** 登录方式; global; hot. */
  "upstream.login.strategy": "auto" | "saved-device" | "qr";
  /** 扫码登录等待超时（秒）; global; hot; 10..900. */
  "upstream.login.timeoutSeconds": number;
  /** 手机端显示的设备名; global; hot; 1..100 字符. */
  "upstream.login.computerName": string;
  /** 二维码过期刷新方式; global; hot. */
  "upstream.login.qrRefreshMode": "auto" | "manual";
  /** 二维码最多自动刷新次数; global; hot; 0..3. */
  "upstream.login.maxRefreshes": number;
  /** 允许网关收发消息; global; hot. */
  "gateway.autoStart": boolean;
  /** 允许使用群管理功能（总开关）; global; restart. */
  "features.groupAdmin": boolean;
  /** 端点编号; endpoint; readonly. */
  "endpoints[].id": string;
  /** 端点名称; endpoint; hot; 1..128 字节. */
  "endpoints[].name": string;
  /** 端点类型; endpoint; readonly. */
  "endpoints[].type": "httpServer" | "httpPost" | "wsServer" | "wsClient";
  /** 启用此端点; endpoint; hot. */
  "endpoints[].enabled": boolean;
  /** 监听地址; endpoint; restart. */
  "endpoints[].host": "127.0.0.1" | "::1" | "0.0.0.0";
  /** 监听端口; endpoint; restart; 1..65535. */
  "endpoints[].port": number;
  /** 访问路径; endpoint; restart. */
  "endpoints[].path": string;
  /** 机器人接收地址; endpoint; restart. */
  "endpoints[].url": string;
  /** 访问令牌; endpoint; hot. */
  "endpoints[].accessToken": string;
  /** 允许在网址参数里传令牌; endpoint; hot. */
  "endpoints[].allowQueryToken": boolean;
  /** 消息上报格式; endpoint; hot. */
  "endpoints[].messageFormat": "array" | "string";
  /** 上报自己发出的消息; endpoint; hot. */
  "endpoints[].reportSelfMessage": boolean;
  /** 心跳发送间隔（毫秒）; endpoint; hot; 0 或 1000..120000. */
  "endpoints[].heartbeatIntervalMs": number;
  /** 断线重连间隔（毫秒）; endpoint; hot; 1000..60000. */
  "endpoints[].reconnectIntervalMs": number;
  /** 连接用途; endpoint; restart. */
  "endpoints[].role": "Universal" | "Api" | "Event";
  /** 同端口支持 WebSocket; endpoint; restart. */
  "endpoints[].enableWebSocket": boolean;
  /** 单次请求体上限（MB）; endpoint; restart; 0=自动. */
  "endpoints[].maxPayloadBytes": number;
  /** 最大同时连接数; endpoint; restart; 1..256. */
  "endpoints[].maxConnections": number;
  /** HTTP 推送超时（毫秒）; endpoint; hot; 100..120000. */
  "endpoints[].post.timeoutMs": number;
  /** 推送签名密钥; endpoint; hot. */
  "endpoints[].post.secret": string;
  /** 离线缓存上限（MB）; endpoint; hot; 16..10240. */
  "endpoints[].outbox.maxMB": number;
  /** 离线缓存满了怎么处理; endpoint; hot. */
  "endpoints[].outbox.onFull": "pause_endpoint" | "drop_oldest" | "drop_new";
  /** 停用期间是否暂存消息; endpoint; hot. */
  "endpoints[].outbox.whileDisabled": "skip" | "keep";
  /** 对外声明的网关身份; endpoint; hot. */
  "endpoints[].compat.identity": "solwind" | "snowluma" | "napcat";
  /** 单独指定语音格式; endpoint; hot. */
  "endpoints[].compat.voiceFormat": "inherit" | "mp3" | "wav" | "raw" | "amr" | "ogg";
  /** 接收私聊消息; endpoint; hot. */
  "endpoints[].policy.inbound.privateEnabled": boolean;
  /** 私聊白名单; endpoint; hot. */
  "endpoints[].policy.inbound.privateAllowlist": string[];
  /** 群消息过滤方式; endpoint; hot. */
  "endpoints[].policy.inbound.groupMode": "all" | "allowlist" | "blocklist" | "none";
  /** 群白名单; endpoint; hot. */
  "endpoints[].policy.inbound.groupAllowlist": string[];
  /** 群黑名单; endpoint; hot. */
  "endpoints[].policy.inbound.groupBlocklist": string[];
  /** 屏蔽的用户名单; endpoint; hot. */
  "endpoints[].policy.inbound.userBlocklist": string[];
  /** 允许转发的会话类别; endpoint; hot. */
  "endpoints[].policy.inbound.conversationTypes": ("T01" | "T02" | "T03" | "T04" | "T05")[];
  /** 转发公众号消息（作为通知）; endpoint; hot. */
  "endpoints[].policy.inbound.officialAccountAsNotice": boolean;
  /** 转发系统会话（作为通知）; endpoint; hot. */
  "endpoints[].policy.inbound.systemAsNotice": boolean;
  /** 群聊仅转发 @ 我的消息; endpoint; hot. */
  "endpoints[].policy.inbound.groupAtSelfOnly": boolean;
  /** 转发消息撤回通知; endpoint; hot. */
  "endpoints[].policy.inbound.forwardRecalls": boolean;
  /** 转发新的好友申请; endpoint; hot. */
  "endpoints[].policy.inbound.forwardFriendRequests": boolean;
  /** 允许转发的消息类型; endpoint; hot. */
  "endpoints[].policy.inbound.messageTypes": string[];
  /** 允许发送的对象范围; endpoint; hot. */
  "endpoints[].policy.outbound.targetScope": "mapped_only" | "replied_only";
  /** 允许回复的时间窗口（秒）; endpoint; hot; 60..2592000. */
  "endpoints[].policy.outbound.replyWindowSeconds": number;
  /** 允许发送消息; endpoint; hot. */
  "endpoints[].policy.actions.send": boolean;
  /** 允许撤回消息; endpoint; hot. */
  "endpoints[].policy.actions.recall": boolean;
  /** 允许群管理操作; endpoint; hot. */
  "endpoints[].policy.actions.groupAdmin": boolean;
  /** 允许自动通过好友申请; endpoint; hot. */
  "endpoints[].policy.actions.friendRequest": boolean;
  /** 禁止调用的接口名单; endpoint; hot. */
  "endpoints[].policy.actions.deny": string[];
  /** 单个聊天发送限速（条/分钟）; endpoint; hot; 0..600. */
  "endpoints[].policy.rateLimit.perConversationPerMinute": number;
  /** 此端点总发送限速（条/分钟）; endpoint; hot; 0..3000. */
  "endpoints[].policy.rateLimit.globalPerMinute": number;
  /** 允许连续突发的条数; endpoint; hot; 1..50. */
  "endpoints[].policy.rateLimit.burst": number;
  /** 超过限速时的处理; endpoint; hot. */
  "endpoints[].policy.rateLimit.onExceed": "reject" | "queue";
  /** 拆条发送最小间隔（毫秒）; endpoint; hot; 0..10000. */
  "endpoints[].policy.rateLimit.minIntervalMs": number;
  /** 发送不支持内容时的处理; endpoint; hot. */
  "endpoints[].policy.unsupportedSegment": "reject" | "drop";
  /** 全实例总发送限速（条/分钟）; global; hot; 0..3000. */
  "policy.instanceRateLimitPerMinute": number;
  /** 消息编号保留天数（天）; global; hot; 1..365. */
  "idMapping.messageRetentionDays": number;
  /** 数据目录; global; readonly. */
  "storage.dataDir": string;
  /** 数据库文件路径; global; readonly. */
  "storage.databasePath": string;
  /** 媒体文件访问地址; global; hot. */
  "media.proxy.publicBaseUrl": string;
  /** 媒体链接有效期（秒）; global; hot; 30..86400. */
  "media.proxy.tokenTtlSeconds": number;
  /** 媒体下载时机; global; hot. */
  "media.download.when": "before_push" | "on_request";
  /** 媒体下载等待超时（毫秒）; global; hot; 1000..300000. */
  "media.download.readyTimeoutMs": number;
  /** 接收媒体大小上限（MB）; global; hot; 0..536870912. */
  "media.download.maxBytes": number;
  /** 收到语音的转换格式; global; hot. */
  "media.voice.transcodeFormat": "mp3" | "wav" | "ogg" | "amr" | "raw";
  /** 音频转码工具路径; global; restart. */
  "media.voice.ffmpegPath": string;
  /** 允许发送的本地目录; global; hot. */
  "media.fileUri.allowedDirs": string[];
  /** 允许从内网网址下载待发媒体; global; hot. */
  "media.remote.allowPrivateNetwork": boolean;
  /** 发送媒体大小上限（MB）; global; hot; 0=跟随上游. */
  "media.upload.maxBytes": number;
  /** 文件消息直接附带下载链接; global; hot. */
  "media.file.urlInSegment": boolean;
  /** 收到视频的处理方式; global; hot. */
  "media.video.mode": "token_url" | "text_only";
  /** 收到微信表情包的处理方式; global; hot. */
  "media.sticker.mode": "image" | "text_only";
  /** 首次启动的消息起点; global; restart. */
  "reliability.initialCursor": "zero" | "newest";
  /** 发送记录保留天数（天）; global; hot; 1..90. */
  "reliability.sendIntentRetentionDays": number;
  /** 投递与端点日志保留天数（天）; global; hot; 1..90. */
  "reliability.postAttemptRetentionDays": number;
  /** 面板监听地址; global; restart. */
  "manager.host": "127.0.0.1" | "::1" | "0.0.0.0";
  /** 面板与媒体端口; global; restart; 1..65535. */
  "manager.port": number;
  /** 允许访问面板的域名或地址; global; hot. */
  "manager.allowedHosts": string[];
  /** 管理密码; global; hot; ≥12 字符. */
  "manager.password": string;
  /** 首次初始化令牌位置; global; readonly. */
  "manager.bootstrapTokenFile": string;
  /** 无操作自动退出时间（分钟）; global; hot; 5..1440. */
  "manager.session.idleMinutes": number;
  /** 登录最长有效时间（小时）; global; hot; 1..720. */
  "manager.session.absoluteHours": number;
  /** 运行日志级别; global; hot. */
  "manager.logLevel": "debug" | "info" | "warn" | "error";
  /** 运行日志保留条数; global; hot; 100..5000. */
  "manager.logMaxEntries": number;
  /** 在面板记录消息流水; global; hot. */
  "messageLog.enabled": boolean;
  /** 消息流水最多保留条数; global; hot; 50..10000. */
  "messageLog.maxEntries": number;
  /** 消息流水保存到硬盘; global; hot. */
  "messageLog.persist": boolean;
  /** 记录聊天正文内容; global; hot. */
  "messageLog.includeBody": boolean;
  /** 同时记录发出的消息; global; hot. */
  "messageLog.recordOutbound": boolean;
  /** 主题模式; preference; hot. */
  "preferences.appearance.mode": "light" | "dark" | "system";
  /** 时间格式; preference; hot. */
  "preferences.appearance.timeFormat": "12h" | "24h";
  /** 打开面板时的默认页面; preference; hot. */
  "preferences.layout.defaultRoute": "overview" | "wechat" | "endpoints" | "messages" | "logs" | "settings";
  /** 运行日志默认显示级别; preference; hot. */
  "preferences.logs.levels": ("debug" | "info" | "warn" | "error")[];
  /** 日志默认自动换行并跟随最新; preference; hot. */
  "preferences.logs.autoScrollWrap": boolean;
  /** 消息页默认自动刷新; preference; hot. */
  "preferences.messageLog.autoRefresh": boolean;
}
export type ConfigKey = keyof ConfigValues;
/** Resolved tree; leaves reference ConfigValues so path and value parity can be checked. */
export type ConfigTree = {
  upstream: {
    mode: ConfigValues["upstream.mode"];
    url: ConfigValues["upstream.url"];
    accountId: ConfigValues["upstream.accountId"];
    tokenFile: ConfigValues["upstream.tokenFile"];
    requiredScopes: ConfigValues["upstream.requiredScopes"];
    requestTimeoutMs: ConfigValues["upstream.requestTimeoutMs"];
    sendTimeoutMs: ConfigValues["upstream.sendTimeoutMs"];
    statusIntervalMs: ConfigValues["upstream.statusIntervalMs"];
    sse: {
      reconnectBackoffMs: ConfigValues["upstream.sse.reconnectBackoffMs"];
    };
    consumerName: ConfigValues["upstream.consumerName"];
    managed: {
      executable: ConfigValues["upstream.managed.executable"];
      dataDir: ConfigValues["upstream.managed.dataDir"];
      listen: ConfigValues["upstream.managed.listen"];
    };
    login: {
      strategy: ConfigValues["upstream.login.strategy"];
      timeoutSeconds: ConfigValues["upstream.login.timeoutSeconds"];
      computerName: ConfigValues["upstream.login.computerName"];
      qrRefreshMode: ConfigValues["upstream.login.qrRefreshMode"];
      maxRefreshes: ConfigValues["upstream.login.maxRefreshes"];
    };
  };
  gateway: {
    autoStart: ConfigValues["gateway.autoStart"];
  };
  features: {
    groupAdmin: ConfigValues["features.groupAdmin"];
  };
  endpoints: {
    id: ConfigValues["endpoints[].id"];
    name: ConfigValues["endpoints[].name"];
    type: ConfigValues["endpoints[].type"];
    enabled: ConfigValues["endpoints[].enabled"];
    host: ConfigValues["endpoints[].host"];
    port: ConfigValues["endpoints[].port"];
    path: ConfigValues["endpoints[].path"];
    url: ConfigValues["endpoints[].url"];
    accessToken: ConfigValues["endpoints[].accessToken"];
    allowQueryToken: ConfigValues["endpoints[].allowQueryToken"];
    messageFormat: ConfigValues["endpoints[].messageFormat"];
    reportSelfMessage: ConfigValues["endpoints[].reportSelfMessage"];
    heartbeatIntervalMs: ConfigValues["endpoints[].heartbeatIntervalMs"];
    reconnectIntervalMs: ConfigValues["endpoints[].reconnectIntervalMs"];
    role: ConfigValues["endpoints[].role"];
    enableWebSocket: ConfigValues["endpoints[].enableWebSocket"];
    maxPayloadBytes: ConfigValues["endpoints[].maxPayloadBytes"];
    maxConnections: ConfigValues["endpoints[].maxConnections"];
    post: {
      timeoutMs: ConfigValues["endpoints[].post.timeoutMs"];
      secret: ConfigValues["endpoints[].post.secret"];
    };
    outbox: {
      maxMB: ConfigValues["endpoints[].outbox.maxMB"];
      onFull: ConfigValues["endpoints[].outbox.onFull"];
      whileDisabled: ConfigValues["endpoints[].outbox.whileDisabled"];
    };
    compat: {
      identity: ConfigValues["endpoints[].compat.identity"];
      voiceFormat: ConfigValues["endpoints[].compat.voiceFormat"];
    };
    policy: {
      inbound: {
        privateEnabled: ConfigValues["endpoints[].policy.inbound.privateEnabled"];
        groupMode: ConfigValues["endpoints[].policy.inbound.groupMode"];
        groupAllowlist: ConfigValues["endpoints[].policy.inbound.groupAllowlist"];
        groupBlocklist: ConfigValues["endpoints[].policy.inbound.groupBlocklist"];
        privateAllowlist: ConfigValues["endpoints[].policy.inbound.privateAllowlist"];
        userBlocklist: ConfigValues["endpoints[].policy.inbound.userBlocklist"];
        conversationTypes: ConfigValues["endpoints[].policy.inbound.conversationTypes"];
        officialAccountAsNotice: ConfigValues["endpoints[].policy.inbound.officialAccountAsNotice"];
        systemAsNotice: ConfigValues["endpoints[].policy.inbound.systemAsNotice"];
        groupAtSelfOnly: ConfigValues["endpoints[].policy.inbound.groupAtSelfOnly"];
        forwardRecalls: ConfigValues["endpoints[].policy.inbound.forwardRecalls"];
        forwardFriendRequests: ConfigValues["endpoints[].policy.inbound.forwardFriendRequests"];
        messageTypes: ConfigValues["endpoints[].policy.inbound.messageTypes"];
      };
      outbound: {
        targetScope: ConfigValues["endpoints[].policy.outbound.targetScope"];
        replyWindowSeconds: ConfigValues["endpoints[].policy.outbound.replyWindowSeconds"];
      };
      actions: {
        send: ConfigValues["endpoints[].policy.actions.send"];
        recall: ConfigValues["endpoints[].policy.actions.recall"];
        groupAdmin: ConfigValues["endpoints[].policy.actions.groupAdmin"];
        friendRequest: ConfigValues["endpoints[].policy.actions.friendRequest"];
        deny: ConfigValues["endpoints[].policy.actions.deny"];
      };
      rateLimit: {
        perConversationPerMinute: ConfigValues["endpoints[].policy.rateLimit.perConversationPerMinute"];
        globalPerMinute: ConfigValues["endpoints[].policy.rateLimit.globalPerMinute"];
        burst: ConfigValues["endpoints[].policy.rateLimit.burst"];
        onExceed: ConfigValues["endpoints[].policy.rateLimit.onExceed"];
        minIntervalMs: ConfigValues["endpoints[].policy.rateLimit.minIntervalMs"];
      };
      unsupportedSegment: ConfigValues["endpoints[].policy.unsupportedSegment"];
    };
  }[];
  policy: {
    instanceRateLimitPerMinute: ConfigValues["policy.instanceRateLimitPerMinute"];
  };
  idMapping: {
    messageRetentionDays: ConfigValues["idMapping.messageRetentionDays"];
  };
  storage: {
    dataDir: ConfigValues["storage.dataDir"];
    databasePath: ConfigValues["storage.databasePath"];
  };
  media: {
    proxy: {
      publicBaseUrl: ConfigValues["media.proxy.publicBaseUrl"];
      tokenTtlSeconds: ConfigValues["media.proxy.tokenTtlSeconds"];
    };
    download: {
      when: ConfigValues["media.download.when"];
      readyTimeoutMs: ConfigValues["media.download.readyTimeoutMs"];
      maxBytes: ConfigValues["media.download.maxBytes"];
    };
    voice: {
      transcodeFormat: ConfigValues["media.voice.transcodeFormat"];
      ffmpegPath: ConfigValues["media.voice.ffmpegPath"];
    };
    fileUri: {
      allowedDirs: ConfigValues["media.fileUri.allowedDirs"];
    };
    remote: {
      allowPrivateNetwork: ConfigValues["media.remote.allowPrivateNetwork"];
    };
    upload: {
      maxBytes: ConfigValues["media.upload.maxBytes"];
    };
    file: {
      urlInSegment: ConfigValues["media.file.urlInSegment"];
    };
    video: {
      mode: ConfigValues["media.video.mode"];
    };
    sticker: {
      mode: ConfigValues["media.sticker.mode"];
    };
  };
  reliability: {
    initialCursor: ConfigValues["reliability.initialCursor"];
    sendIntentRetentionDays: ConfigValues["reliability.sendIntentRetentionDays"];
    postAttemptRetentionDays: ConfigValues["reliability.postAttemptRetentionDays"];
  };
  manager: {
    host: ConfigValues["manager.host"];
    port: ConfigValues["manager.port"];
    allowedHosts: ConfigValues["manager.allowedHosts"];
    password: ConfigValues["manager.password"];
    bootstrapTokenFile: ConfigValues["manager.bootstrapTokenFile"];
    session: {
      idleMinutes: ConfigValues["manager.session.idleMinutes"];
      absoluteHours: ConfigValues["manager.session.absoluteHours"];
    };
    logLevel: ConfigValues["manager.logLevel"];
    logMaxEntries: ConfigValues["manager.logMaxEntries"];
  };
  messageLog: {
    enabled: ConfigValues["messageLog.enabled"];
    maxEntries: ConfigValues["messageLog.maxEntries"];
    persist: ConfigValues["messageLog.persist"];
    includeBody: ConfigValues["messageLog.includeBody"];
    recordOutbound: ConfigValues["messageLog.recordOutbound"];
  };
  preferences: {
    appearance: {
      mode: ConfigValues["preferences.appearance.mode"];
      timeFormat: ConfigValues["preferences.appearance.timeFormat"];
    };
    layout: {
      defaultRoute: ConfigValues["preferences.layout.defaultRoute"];
    };
    logs: {
      levels: ConfigValues["preferences.logs.levels"];
      autoScrollWrap: ConfigValues["preferences.logs.autoScrollWrap"];
    };
    messageLog: {
      autoRefresh: ConfigValues["preferences.messageLog.autoRefresh"];
    };
  };
};
export type EndpointConfig = ConfigTree['endpoints'][number];
export type GatewayConfig = Omit<ConfigTree, 'preferences'>;
export type Preferences = ConfigTree['preferences'];
export type TransportKind = EndpointConfig['type'];
export type MessageFormat = EndpointConfig['messageFormat'];
export type CompatIdentity = EndpointConfig['compat']['identity'];
export type EndpointPolicy = EndpointConfig['policy'];

export interface ObservableValues {
  /** 初始化阶段; status. */
  "setup.phase": unknown;
  /** daemon 存活; status. */
  "upstream.daemon.health": unknown;
  /** daemon 版本/API 版本/能力/serverId; status. */
  "upstream.daemon.info": unknown;
  /** 内置 daemon 进程状态/重启次数; status. */
  "upstream.managed.process": unknown;
  /** 账号登录/在线状态; status. */
  "upstream.account.state": unknown;
  /** 当前账号昵称/wxid/头像; status. */
  "upstream.account.profile": unknown;
  /** token 实际 scope 与缺失项; status. */
  "upstream.token.scopes": unknown;
  /** 登录尝试快照（状态/二维码代数/过期时间）; status. */
  "upstream.login.attempt": unknown;
  /** 事件流连接状态/重连次数/最后事件时间; status. */
  "upstream.sse.state": unknown;
  /** 本地游标/上游最新游标/落后量; gauge. */
  "upstream.cursor": number | Record<string, number>;
  /** 游标过期停机标记; status. */
  "upstream.cursorExpired": unknown;
  /** 上游自动下载上限当前值; status. */
  "upstream.accountSettings": unknown;
  /** 入站事件计数（按 E01–E13）; counter. */
  "inbound.events": number | Record<string, number>;
  /** 入站消息计数（按 M 类型 × T 会话类型）; counter. */
  "inbound.messages": number | Record<string, number>;
  /** 被策略过滤数（按端点 × 原因）; counter. */
  "inbound.filtered": number | Record<string, number>;
  /** 端点状态; status. */
  "endpoints[].state": unknown;
  /** 当前连接列表（远端地址/角色/连接时间/X-Self-ID）; list. */
  "endpoints[].connections": unknown[];
  /** 端点 outbox 深度/最旧事件年龄; gauge. */
  "endpoints[].outbox": number | Record<string, number>;
  /** outbox 丢弃数; counter. */
  "endpoints[].outbox.dropped": number | Record<string, number>;
  /** 已投递事件数/最后投递时间; counter. */
  "endpoints[].delivered": number | Record<string, number>;
  /** 上报结果（最后 outcome/code/耗时，accepted/failed/unknown 计数）; counter. */
  "endpoints[].post": number | Record<string, number>;
  /** 最后心跳发送时间; status. */
  "endpoints[].heartbeat": unknown;
  /** 反向 WS 重连次数/最后错误码; counter. */
  "endpoints[].reconnect": number | Record<string, number>;
  /** 鉴权失败次数; counter. */
  "endpoints[].authFailures": number | Record<string, number>;
  /** action 调用计数与耗时（按 action × retcode）; counter. */
  "actions.calls": number | Record<string, number>;
  /** 策略拒绝数（白名单/目标限制/限速/不支持段）; counter. */
  "actions.denied": number | Record<string, number>;
  /** 未实现 action 列表（1404）; list. */
  "actions.unknown": unknown[];
  /** 发送意图状态分布（pending/sent/failed/unknown）; gauge. */
  "send.intents": number | Record<string, number>;
  /** 待核对的不确定发送列表; list. */
  "send.needsReview": unknown[];
  /** 限速命中数（按端点/会话）; counter. */
  "rateLimit.hits": number | Record<string, number>;
  /** 不支持的出站消息段计数（按段类型）; counter. */
  "unsupported.segments": number | Record<string, number>;
  /** 映射数量（用户/群/消息）与最旧消息映射时间; gauge. */
  "idMapping.counts": number | Record<string, number>;
  /** 哈希冲突次数; counter. */
  "idMapping.collisions": number | Record<string, number>;
  /** 媒体令牌签发/命中/过期/ready 超时/字节数; counter. */
  "media.proxy": number | Record<string, number>;
  /** 语音转码成功/失败数; counter. */
  "media.transcode": number | Record<string, number>;
  /** 数据库大小/数据目录剩余空间/媒体缓存占用; gauge. */
  "storage.usage": number | Record<string, number>;
  /** 版本/运行时长/内存/平台; status. */
  "system.process": unknown;
  /** 配置修订号/生效修订号/需重启项/应用错误; status. */
  "config.revision": unknown;
  /** 运行日志（时间/级别/代码/端点）; log. */
  "logs.runtime": unknown[];
  /** 消息日志（方向/会话类型/消息类型/端点/结果）; log. */
  "logs.messages": unknown[];
  /** 管理登录成功/失败与活动会话; list. */
  "security.managerLogins": unknown[];
  /** 支持/不支持能力清单与硬限制; list. */
  "capabilities": unknown[];
}
export type ObservableKey = keyof ObservableValues;
/** Missing metrics are unavailable, never fabricated zero values. */
export type ObservableSnapshot = Partial<ObservableValues>;
