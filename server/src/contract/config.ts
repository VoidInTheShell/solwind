/** Canonical key spelling: web/src/lib/config-schema.ts. Resolved values after config-load validation.
 * Lists use arrays even where the MVP default is a human-readable label. Secrets are write-only in panel DTOs.
 * The schema exposes future/unsupported choices too; presence here is not permission to implement them.
 */
export interface ConfigValues {
  /** 上游运行模式; global; restart; P1. */
  "upstream.mode": "managed" | "headless";
  /** 上游 daemon 地址; global; restart; P1. */
  "upstream.url": string;
  /** 微信账号 ID; global; restart; P1; 1..256 字节，无空白/斜杠. */
  "upstream.accountId": string;
  /** 上游 token 文件; global; restart; P1. */
  "upstream.tokenFile": string;
  /** 上游 token 需要的 scope; global; readonly; P1. */
  "upstream.requiredScopes": string[];
  /** 上游自定义 CA 证书; global; restart; P2. */
  "upstream.caCertFile": string;
  /** 上游请求超时(ms); global; hot; P1; 1..120000. */
  "upstream.requestTimeoutMs": number;
  /** 上游发送超时(ms); global; hot; P1; 1..120000. */
  "upstream.sendTimeoutMs": number;
  /** 账号状态巡检间隔(ms); global; hot; P1; 1000..120000. */
  "upstream.statusIntervalMs": number;
  /** 事件流重连退避(ms); global; hot; P2. */
  "upstream.sse.reconnectBackoffMs": string;
  /** 上游消费者名称; global; restart; P1; 安全 slug. */
  "upstream.consumerName": string;
  /** 内置 daemon 可执行文件; global; restart; P2. */
  "upstream.managed.executable": string;
  /** 内置 daemon 数据目录; global; readonly; P1. */
  "upstream.managed.dataDir": string;
  /** 内置 daemon 监听地址; global; readonly; P1. */
  "upstream.managed.listen": string;
  /** daemon 启动时自动连接账号; global; hot; P2. */
  "upstream.autoConnect": boolean;
  /** 登录方式; global; hot; P1. */
  "upstream.login.strategy": "auto" | "saved-device" | "qr";
  /** 登录等待超时(s); global; hot; P1; 10..900. */
  "upstream.login.timeoutSeconds": number;
  /** 登录设备名; global; hot; P1; 1..100 字符. */
  "upstream.login.computerName": string;
  /** 二维码过期刷新方式; global; hot; P1. */
  "upstream.login.qrRefreshMode": "auto" | "manual";
  /** 二维码最多自动刷新次数; global; hot; P1; 0..3. */
  "upstream.login.maxRefreshes": number;
  /** 上游自动下载大小上限; global; hot; P2; 0..536870912. */
  "upstream.accountSettings.autoDownloadMaxBytes": number;
  /** 自动标记已读; global; hot; P3. */
  "upstream.readPolicy": "off" | "on_inbound" | "on_reply";
  /** 微信在线后自动启动网关; global; hot; P1. */
  "gateway.autoStart": boolean;
  /** 启用群管理能力; global; restart; P2. */
  "features.groupAdmin": boolean;
  /** 端点 ID; endpoint; readonly; P1; ≤64 ASCII，[A-Za-z0-9][A-Za-z0-9_.-]*. */
  "endpoints[].id": string;
  /** 端点名称; endpoint; hot; P1; 1..128 字节. */
  "endpoints[].name": string;
  /** 端点类型; endpoint; readonly; P1. */
  "endpoints[].type": "httpServer" | "httpPost" | "wsServer" | "wsClient";
  /** 启用; endpoint; hot; P1. */
  "endpoints[].enabled": boolean;
  /** 监听地址; endpoint; restart; P1. */
  "endpoints[].host": "127.0.0.1" | "::1" | "0.0.0.0";
  /** 监听端口; endpoint; restart; P1; 1..65535. */
  "endpoints[].port": number;
  /** 路径; endpoint; restart; P1; 规范化 pathname，无 query/hash/... */
  "endpoints[].path": string;
  /** 目标 URL; endpoint; restart; P1. */
  "endpoints[].url": string;
  /** 访问令牌; endpoint; hot; P1. */
  "endpoints[].accessToken": string;
  /** 允许 ?access_token= 鉴权; endpoint; hot; P2. */
  "endpoints[].allowQueryToken": boolean;
  /** 消息格式; endpoint; hot; P1. */
  "endpoints[].messageFormat": "array" | "string";
  /** 上报自身消息; endpoint; hot; P2. */
  "endpoints[].reportSelfMessage": boolean;
  /** 心跳间隔(ms); endpoint; hot; P1; 0 或 1000..120000. */
  "endpoints[].heartbeatIntervalMs": number;
  /** 重连间隔(ms); endpoint; hot; P1; 1000..60000. */
  "endpoints[].reconnectIntervalMs": number;
  /** 调试模式; endpoint; hot; P2. */
  "endpoints[].debug": boolean;
  /** WS 角色; endpoint; restart; P1. */
  "endpoints[].role": "Universal" | "Api" | "Event";
  /** HTTP 服务同时接受 WS; endpoint; restart; P1. */
  "endpoints[].enableWebSocket": boolean;
  /** HTTP 服务提供 SSE 事件; endpoint; restart; P3. */
  "endpoints[].enableSse": boolean;
  /** 单帧/请求体上限(bytes); endpoint; restart; P1; 1024..media.upload.maxBytes*1.4. */
  "endpoints[].maxPayloadBytes": number;
  /** 最大并发连接数; endpoint; restart; P2; 1..32. */
  "endpoints[].maxConnections": number;
  /** 上报超时(ms); endpoint; hot; P1; 100..120000. */
  "endpoints[].post.timeoutMs": number;
  /** 上报签名密钥(HMAC); endpoint; hot; P1. */
  "endpoints[].post.secret": string;
  /** 处理上报响应快速操作; endpoint; hot; P3. */
  "endpoints[].post.quickOperation": boolean;
  /** 队列上限（条）; endpoint; hot; P1; 0..100000. */
  "endpoints[].outbox.maxPending": number;
  /** 队列占用上限（MB）; endpoint; hot; P1; 16..10240. */
  "endpoints[].outbox.maxMB": number;
  /** 队列满了怎么办; endpoint; hot; P1. */
  "endpoints[].outbox.onFull": "pause_endpoint" | "drop_oldest" | "drop_new";
  /** 队列消息最长保留（秒）; endpoint; hot; P1; 0..604800. */
  "endpoints[].outbox.maxAgeSeconds": number;
  /** 停用期间是否继续存消息; endpoint; hot; P1. */
  "endpoints[].outbox.whileDisabled": "skip" | "keep";
  /** 对上游展示的身份; endpoint; hot; P1. */
  "endpoints[].compat.identity": "solwind" | "snowluma" | "napcat";
  /** 该端点语音输出格式覆盖; endpoint; hot; P2. */
  "endpoints[].compat.voiceFormat": "inherit" | "mp3" | "wav" | "raw" | "amr" | "ogg";
  /** 转发私聊(T01); endpoint; hot; P1. */
  "endpoints[].policy.inbound.privateEnabled": boolean;
  /** 群过滤模式; endpoint; hot; P1. */
  "endpoints[].policy.inbound.groupMode": "all" | "allowlist" | "blocklist" | "none";
  /** 群白名单; endpoint; hot; P1. */
  "endpoints[].policy.inbound.groupAllowlist": string[];
  /** 群黑名单; endpoint; hot; P1. */
  "endpoints[].policy.inbound.groupBlocklist": string[];
  /** 用户黑名单; endpoint; hot; P2. */
  "endpoints[].policy.inbound.userBlocklist": string[];
  /** 转发的会话类型; endpoint; hot; P1. */
  "endpoints[].policy.inbound.conversationTypes": ("T01" | "T02" | "T03" | "T04" | "T05")[];
  /** 公众号消息以 notice 转发(T04); endpoint; hot; P1. */
  "endpoints[].policy.inbound.officialAccountAsNotice": boolean;
  /** 系统会话以 notice 转发(T05); endpoint; hot; P1. */
  "endpoints[].policy.inbound.systemAsNotice": boolean;
  /** 群消息仅转发@自己; endpoint; hot; P1. */
  "endpoints[].policy.inbound.groupAtSelfOnly": boolean;
  /** 转发的消息类型; endpoint; hot; P2. */
  "endpoints[].policy.inbound.messageTypes": string[];
  /** 转发的对端类型; endpoint; hot; P3. */
  "endpoints[].policy.inbound.peerTypes": string[];
  /** 转发的事件类型(notice/request); endpoint; hot; P2. */
  "endpoints[].policy.inbound.eventTypes": string[];
  /** 无法转换的入站消息; endpoint; hot; P2. */
  "endpoints[].policy.inbound.unsupportedMessage": "notice" | "placeholder_text" | "drop";
  /** 出站目标限制; endpoint; hot; P1. */
  "endpoints[].policy.outbound.targetScope": "any" | "mapped_only" | "replied_only";
  /** 仅回复模式的时间窗口(s); endpoint; hot; P2; 60..2592000. */
  "endpoints[].policy.outbound.replyWindowSeconds": number;
  /** 允许发送类 action; endpoint; hot; P1. */
  "endpoints[].policy.actions.send": boolean;
  /** 允许撤回(delete_msg); endpoint; hot; P2. */
  "endpoints[].policy.actions.recall": boolean;
  /** 允许群管理 action; endpoint; hot; P2. */
  "endpoints[].policy.actions.groupAdmin": boolean;
  /** 允许处理好友申请; endpoint; hot; P2. */
  "endpoints[].policy.actions.friendRequest": boolean;
  /** 额外允许的 action; endpoint; hot; P2. */
  "endpoints[].policy.actions.extraAllow": string[];
  /** 强制禁止的 action; endpoint; hot; P3. */
  "endpoints[].policy.actions.deny": string[];
  /** 每会话发送限速(条/分); endpoint; hot; P1; 0(不限)..600. */
  "endpoints[].policy.rateLimit.perConversationPerMinute": number;
  /** 端点全局发送限速(条/分); endpoint; hot; P1; 0(不限)..3000. */
  "endpoints[].policy.rateLimit.globalPerMinute": number;
  /** 限速突发容量; endpoint; hot; P2; 1..50. */
  "endpoints[].policy.rateLimit.burst": number;
  /** 超限处理; endpoint; hot; P2. */
  "endpoints[].policy.rateLimit.onExceed": "reject" | "queue";
  /** 出站不支持消息段处理; endpoint; hot; P1. */
  "endpoints[].policy.unsupportedSegment": "reject" | "drop";
  /** 实例总发送限速(条/分); global; hot; P2; 0(不限)..3000. */
  "policy.instanceRateLimitPerMinute": number;
  /** ID 映射算法; global; readonly; P1. */
  "idMapping.scheme": "hash_persist";
  /** 用户/群 ID 范围; global; readonly; P1. */
  "idMapping.range": string;
  /** 映射哈希盐; global; readonly; P1. */
  "idMapping.salt": string;
  /** 消息编号保留期（天）; global; hot; P1; 1..365. */
  "idMapping.messageRetentionDays": number;
  /** 数据目录; global; restart; P1. */
  "storage.dataDir": string;
  /** 数据库文件; global; readonly; P1. */
  "storage.databasePath": string;
  /** 媒体对外地址; global; hot; P1. */
  "media.proxy.publicBaseUrl": string;
  /** 媒体令牌有效期(s); global; hot; P1; 30..86400. */
  "media.proxy.tokenTtlSeconds": number;
  /** 链接只能打开一次; global; hot; P1. */
  "media.proxy.singleUse": boolean;
  /** 什么时候下载媒体; global; hot; P1. */
  "media.download.when": "before_push" | "on_request";
  /** 等待下载完成（毫秒）; global; hot; P1; 1000..300000. */
  "media.download.readyTimeoutMs": number;
  /** 代理下载大小上限; global; hot; P2; 0..536870912. */
  "media.download.maxBytes": number;
  /** 语音默认格式; global; hot; P1. */
  "media.voice.transcodeFormat": "mp3" | "wav" | "ogg" | "amr" | "raw";
  /** 转码工具路径; global; restart; P3. */
  "media.voice.ffmpegPath": string;
  /** file:// 允许目录; global; hot; P1. */
  "media.fileUri.allowedDirs": string[];
  /** 允许拉取内网 URL; global; hot; P2. */
  "media.remote.allowPrivateNetwork": boolean;
  /** 出站上传大小上限; global; hot; P1; 1..上游各类型上限. */
  "media.upload.maxBytes": number;
  /** 图片消息段的 file 字段; global; hot; P1. */
  "media.image.fileField": "link" | "name";
  /** 文件消息直接带下载链接; global; hot; P1. */
  "media.file.urlInSegment": boolean;
  /** 视频怎么交给后端; global; hot; P1. */
  "media.video.mode": "token_url" | "text_only";
  /** 媒体缓存上限; global; hot; P3. */
  "media.cache.maxBytes": number;
  /** 首次启动游标; global; restart; P1. */
  "reliability.initialCursor": "zero" | "newest";
  /** 游标过期处理; global; readonly; P1. */
  "reliability.onCursorExpired": "halt_inbound";
  /** 人工确认后跳到最新; global; hot; P1. */
  "reliability.resumeFromNewestAction": boolean;
  /** 不确定发送返回码; global; readonly; P1. */
  "reliability.uncertainSendRetcode": number;
  /** 发送意图保留期(天); global; hot; P2; 1..90. */
  "reliability.sendIntentRetentionDays": number;
  /** 上报尝试账本保留期(天); global; hot; P2; 1..90. */
  "reliability.postAttemptRetentionDays": number;
  /** 上游 ack 时机; global; readonly; P1. */
  "reliability.upstreamAckAfter": "all_outboxes_persisted";
  /** 管理监听地址; global; restart; P1. */
  "manager.host": "127.0.0.1" | "::1" | "0.0.0.0";
  /** 管理端口; global; restart; P1; 1..65535. */
  "manager.port": number;
  /** 允许的 Host/Origin; global; hot; P2. */
  "manager.allowedHosts": string[];
  /** 信任反向代理头; global; restart; P3. */
  "manager.trustProxy": boolean;
  /** 管理密码; global; hot; P1; ≥12 字符. */
  "manager.password": string;
  /** 首次初始化令牌文件; global; restart; P1. */
  "manager.bootstrapTokenFile": string;
  /** 会话空闲超时(分); global; hot; P2; 5..1440. */
  "manager.session.idleMinutes": number;
  /** 会话绝对时长(时); global; hot; P2; 1..720. */
  "manager.session.absoluteHours": number;
  /** 登录失败限流; global; readonly; P2. */
  "manager.loginThrottle": string;
  /** 运行日志级别; global; hot; P1. */
  "manager.logLevel": "debug" | "info" | "warn" | "error";
  /** 运行日志保留条数; global; hot; P1; 100..5000. */
  "manager.logMaxEntries": number;
  /** 记录消息日志; global; hot; P1. */
  "messageLog.enabled": boolean;
  /** 消息日志保留条数; global; hot; P1; 50..10000. */
  "messageLog.maxEntries": number;
  /** 消息日志落盘; global; hot; P2. */
  "messageLog.persist": boolean;
  /** 记录消息正文; global; hot; P2. */
  "messageLog.includeBody": boolean;
  /** 记录出站消息; global; hot; P1. */
  "messageLog.recordOutbound": boolean;
  /** 界面轮询间隔(s); preference; hot; P1; 0..60. */
  "preferences.pollIntervalSeconds": number;
  /** 显示模式; preference; hot; P1. */
  "preferences.appearance.mode": "light" | "dark" | "system";
  /** 强调色; preference; hot; P2; #RRGGBB. */
  "preferences.appearance.accent": string;
  /** 侧栏样式; preference; hot; P3. */
  "preferences.appearance.sidebarStyle": "panel" | "follow" | "accent";
  /** 显示密度; preference; hot; P2. */
  "preferences.appearance.density": "cozy" | "compact";
  /** 圆角(px); preference; hot; P3; 0..24. */
  "preferences.appearance.radius": number;
  /** 界面缩放; preference; hot; P3; 0.9..1.2. */
  "preferences.appearance.scale": string;
  /** 界面/等宽字体; preference; hot; P3. */
  "preferences.appearance.fonts": "system" | "inter" | "serif" | "mono";
  /** 动效; preference; hot; P2. */
  "preferences.appearance.motion": "normal" | "reduce" | "off";
  /** 高对比模式; preference; hot; P3. */
  "preferences.appearance.highContrast": boolean;
  /** 背景; preference; hot; P3. */
  "preferences.appearance.background": "none" | "solid" | "gradient";
  /** 时制; preference; hot; P2. */
  "preferences.appearance.timeFormat": "12h" | "24h";
  /** 总览部件与顺序; preference; hot; P2. */
  "preferences.layout.overviewWidgets": string[];
  /** 导航项显示; preference; hot; P3. */
  "preferences.layout.navItems": string[];
  /** 默认页面; preference; hot; P3. */
  "preferences.layout.defaultRoute": "overview" | "wechat" | "endpoints" | "messages" | "logs" | "settings";
  /** 运行日志显示级别; preference; hot; P1. */
  "preferences.logs.levels": ("debug" | "info" | "warn" | "error")[];
  /** 日志自动滚动/换行; preference; hot; P3. */
  "preferences.logs.autoScrollWrap": boolean;
  /** 消息日志自动刷新; preference; hot; P1. */
  "preferences.messageLog.autoRefresh": boolean;
  /** 消息日志按会话类型筛选; preference; hot; P1. */
  "preferences.messageLog.filter.conversationTypes": ("T01" | "T02" | "T03" | "T04" | "T05")[];
  /** 消息日志按消息类型筛选; preference; hot; P2. */
  "preferences.messageLog.filter.messageTypes": string[];
  /** 消息日志按事件类型筛选; preference; hot; P2. */
  "preferences.messageLog.filter.eventTypes": string[];
  /** 消息日志方向/结果筛选; preference; hot; P2. */
  "preferences.messageLog.filter.direction": string[];
  /** 消息日志按端点筛选; preference; hot; P2. */
  "preferences.messageLog.filter.endpoint": string[];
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
    caCertFile: ConfigValues["upstream.caCertFile"];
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
    autoConnect: ConfigValues["upstream.autoConnect"];
    login: {
      strategy: ConfigValues["upstream.login.strategy"];
      timeoutSeconds: ConfigValues["upstream.login.timeoutSeconds"];
      computerName: ConfigValues["upstream.login.computerName"];
      qrRefreshMode: ConfigValues["upstream.login.qrRefreshMode"];
      maxRefreshes: ConfigValues["upstream.login.maxRefreshes"];
    };
    accountSettings: {
      autoDownloadMaxBytes: ConfigValues["upstream.accountSettings.autoDownloadMaxBytes"];
    };
    readPolicy: ConfigValues["upstream.readPolicy"];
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
    debug: ConfigValues["endpoints[].debug"];
    role: ConfigValues["endpoints[].role"];
    enableWebSocket: ConfigValues["endpoints[].enableWebSocket"];
    enableSse: ConfigValues["endpoints[].enableSse"];
    maxPayloadBytes: ConfigValues["endpoints[].maxPayloadBytes"];
    maxConnections: ConfigValues["endpoints[].maxConnections"];
    post: {
      timeoutMs: ConfigValues["endpoints[].post.timeoutMs"];
      secret: ConfigValues["endpoints[].post.secret"];
      quickOperation: ConfigValues["endpoints[].post.quickOperation"];
    };
    outbox: {
      maxPending: ConfigValues["endpoints[].outbox.maxPending"];
      maxMB: ConfigValues["endpoints[].outbox.maxMB"];
      onFull: ConfigValues["endpoints[].outbox.onFull"];
      maxAgeSeconds: ConfigValues["endpoints[].outbox.maxAgeSeconds"];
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
        userBlocklist: ConfigValues["endpoints[].policy.inbound.userBlocklist"];
        conversationTypes: ConfigValues["endpoints[].policy.inbound.conversationTypes"];
        officialAccountAsNotice: ConfigValues["endpoints[].policy.inbound.officialAccountAsNotice"];
        systemAsNotice: ConfigValues["endpoints[].policy.inbound.systemAsNotice"];
        groupAtSelfOnly: ConfigValues["endpoints[].policy.inbound.groupAtSelfOnly"];
        messageTypes: ConfigValues["endpoints[].policy.inbound.messageTypes"];
        peerTypes: ConfigValues["endpoints[].policy.inbound.peerTypes"];
        eventTypes: ConfigValues["endpoints[].policy.inbound.eventTypes"];
        unsupportedMessage: ConfigValues["endpoints[].policy.inbound.unsupportedMessage"];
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
        extraAllow: ConfigValues["endpoints[].policy.actions.extraAllow"];
        deny: ConfigValues["endpoints[].policy.actions.deny"];
      };
      rateLimit: {
        perConversationPerMinute: ConfigValues["endpoints[].policy.rateLimit.perConversationPerMinute"];
        globalPerMinute: ConfigValues["endpoints[].policy.rateLimit.globalPerMinute"];
        burst: ConfigValues["endpoints[].policy.rateLimit.burst"];
        onExceed: ConfigValues["endpoints[].policy.rateLimit.onExceed"];
      };
      unsupportedSegment: ConfigValues["endpoints[].policy.unsupportedSegment"];
    };
  }[];
  policy: {
    instanceRateLimitPerMinute: ConfigValues["policy.instanceRateLimitPerMinute"];
  };
  idMapping: {
    scheme: ConfigValues["idMapping.scheme"];
    range: ConfigValues["idMapping.range"];
    salt: ConfigValues["idMapping.salt"];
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
      singleUse: ConfigValues["media.proxy.singleUse"];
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
    image: {
      fileField: ConfigValues["media.image.fileField"];
    };
    file: {
      urlInSegment: ConfigValues["media.file.urlInSegment"];
    };
    video: {
      mode: ConfigValues["media.video.mode"];
    };
    cache: {
      maxBytes: ConfigValues["media.cache.maxBytes"];
    };
  };
  reliability: {
    initialCursor: ConfigValues["reliability.initialCursor"];
    onCursorExpired: ConfigValues["reliability.onCursorExpired"];
    resumeFromNewestAction: ConfigValues["reliability.resumeFromNewestAction"];
    uncertainSendRetcode: ConfigValues["reliability.uncertainSendRetcode"];
    sendIntentRetentionDays: ConfigValues["reliability.sendIntentRetentionDays"];
    postAttemptRetentionDays: ConfigValues["reliability.postAttemptRetentionDays"];
    upstreamAckAfter: ConfigValues["reliability.upstreamAckAfter"];
  };
  manager: {
    host: ConfigValues["manager.host"];
    port: ConfigValues["manager.port"];
    allowedHosts: ConfigValues["manager.allowedHosts"];
    trustProxy: ConfigValues["manager.trustProxy"];
    password: ConfigValues["manager.password"];
    bootstrapTokenFile: ConfigValues["manager.bootstrapTokenFile"];
    session: {
      idleMinutes: ConfigValues["manager.session.idleMinutes"];
      absoluteHours: ConfigValues["manager.session.absoluteHours"];
    };
    loginThrottle: ConfigValues["manager.loginThrottle"];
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
    pollIntervalSeconds: ConfigValues["preferences.pollIntervalSeconds"];
    appearance: {
      mode: ConfigValues["preferences.appearance.mode"];
      accent: ConfigValues["preferences.appearance.accent"];
      sidebarStyle: ConfigValues["preferences.appearance.sidebarStyle"];
      density: ConfigValues["preferences.appearance.density"];
      radius: ConfigValues["preferences.appearance.radius"];
      scale: ConfigValues["preferences.appearance.scale"];
      fonts: ConfigValues["preferences.appearance.fonts"];
      motion: ConfigValues["preferences.appearance.motion"];
      highContrast: ConfigValues["preferences.appearance.highContrast"];
      background: ConfigValues["preferences.appearance.background"];
      timeFormat: ConfigValues["preferences.appearance.timeFormat"];
    };
    layout: {
      overviewWidgets: ConfigValues["preferences.layout.overviewWidgets"];
      navItems: ConfigValues["preferences.layout.navItems"];
      defaultRoute: ConfigValues["preferences.layout.defaultRoute"];
    };
    logs: {
      levels: ConfigValues["preferences.logs.levels"];
      autoScrollWrap: ConfigValues["preferences.logs.autoScrollWrap"];
    };
    messageLog: {
      autoRefresh: ConfigValues["preferences.messageLog.autoRefresh"];
      filter: {
        conversationTypes: ConfigValues["preferences.messageLog.filter.conversationTypes"];
        messageTypes: ConfigValues["preferences.messageLog.filter.messageTypes"];
        eventTypes: ConfigValues["preferences.messageLog.filter.eventTypes"];
        direction: ConfigValues["preferences.messageLog.filter.direction"];
        endpoint: ConfigValues["preferences.messageLog.filter.endpoint"];
      };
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
/** Design's message_format/report_self_message/heartbeat/unsupported_segment map respectively to
 * messageFormat/reportSelfMessage/heartbeatIntervalMs/policy.unsupportedSegment. Do not add duplicate keys.
 * Filters contain native IDs. Even targetScope=any does not authorize unmapped numeric IDs.
 * post.quickOperation=true is not supported; rates queue by design. Conflicting schema choices are open questions.
 */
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
  /** outbox 丢弃/过期数; counter. */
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
