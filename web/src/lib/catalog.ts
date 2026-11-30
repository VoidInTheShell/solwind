// 类型目录（与《Agent WeChat 类型目录》文档编号一一对应）。
// 定稿后由 catalog.yaml 生成；MVP 阶段手写。

export type Level = "ok" | "progress" | "waiting" | "warn" | "error" | "review" | "neutral";

export const LEVEL_LABEL: Record<Level, string> = {
  ok: "正常",
  progress: "进行中",
  waiting: "等待用户",
  warn: "警告",
  error: "错误",
  review: "需人工",
  neutral: "中性",
};

export type FilterCategory = "chat" | "system" | "unsupported";
export const FILTER_CATEGORY_LABEL: Record<FilterCategory, string> = {
  chat: "聊天",
  system: "系统",
  unsupported: "不支持",
};

export type Render =
  | "text"
  | "image"
  | "voice"
  | "card"
  | "video"
  | "sticker"
  | "location"
  | "link"
  | "file"
  | "notice"
  | "forward"
  | "channels"
  | "quote"
  | "announcement"
  | "recalled"
  | "unsupported";

export interface MessageKind {
  id: string;
  code: string;
  name: string;
  render: Render;
  category: FilterCategory;
  onebot: string;
  outbound: string;
  phase: "P1" | "P2" | "P3";
}

export const MESSAGE_KINDS: MessageKind[] = [
  { id: "M01", code: "1", name: "文本", render: "text", category: "chat", onebot: "text + at", outbound: "支持", phase: "P1" },
  { id: "M02", code: "3", name: "图片", render: "image", category: "chat", onebot: "image", outbound: "支持", phase: "P2" },
  { id: "M03", code: "34", name: "语音", render: "voice", category: "chat", onebot: "record", outbound: "支持", phase: "P2" },
  { id: "M04", code: "42", name: "名片", render: "card", category: "chat", onebot: "wechat_contact_card", outbound: "不支持", phase: "P2" },
  { id: "M05", code: "43", name: "视频", render: "video", category: "chat", onebot: "video", outbound: "支持", phase: "P2" },
  { id: "M06", code: "47", name: "表情", render: "sticker", category: "chat", onebot: "image(sub_type=1)", outbound: "待定", phase: "P2" },
  { id: "M07", code: "48", name: "定位", render: "location", category: "chat", onebot: "location", outbound: "不支持", phase: "P2" },
  { id: "M08", code: "49/1", name: "分享文字", render: "text", category: "chat", onebot: "text", outbound: "—", phase: "P1" },
  { id: "M09", code: "49/3·4·5", name: "链接卡片", render: "link", category: "chat", onebot: "share", outbound: "支持", phase: "P2" },
  { id: "M10", code: "49/6", name: "文件", render: "file", category: "chat", onebot: "file", outbound: "支持", phase: "P2" },
  { id: "M11", code: "49/8", name: "分享表情", render: "sticker", category: "chat", onebot: "image(sub_type=1)", outbound: "—", phase: "P2" },
  { id: "M12", code: "49/17", name: "位置共享通知", render: "notice", category: "system", onebot: "notice.wechat_system", outbound: "—", phase: "P1" },
  { id: "M13", code: "49/19", name: "合并转发", render: "forward", category: "chat", onebot: "wechat_forward", outbound: "不支持", phase: "P2" },
  { id: "M14", code: "49/40", name: "转发记录", render: "forward", category: "chat", onebot: "wechat_forward", outbound: "不支持", phase: "P2" },
  { id: "M15", code: "49/51", name: "视频号", render: "channels", category: "chat", onebot: "wechat_channels", outbound: "不支持", phase: "P2" },
  { id: "M16", code: "49/57", name: "引用回复", render: "quote", category: "chat", onebot: "reply + text", outbound: "支持", phase: "P2" },
  { id: "M17", code: "49/74", name: "文件上传通知", render: "notice", category: "system", onebot: "不转发", outbound: "—", phase: "P1" },
  { id: "M18", code: "49/87", name: "群公告", render: "announcement", category: "system", onebot: "notice.wechat_group_announcement", outbound: "—", phase: "P1" },
  { id: "M19", code: "10000", name: "系统提示", render: "notice", category: "system", onebot: "notice.wechat_system", outbound: "—", phase: "P1" },
  { id: "M20", code: "10002", name: "系统消息", render: "notice", category: "system", onebot: "notice.wechat_system", outbound: "—", phase: "P1" },
  { id: "M21", code: "recall", name: "已撤回", render: "recalled", category: "system", onebot: "notice.*_recall", outbound: "撤回自己的", phase: "P2" },
  { id: "M99", code: "其他", name: "不支持的消息", render: "unsupported", category: "unsupported", onebot: "wechat_unsupported", outbound: "—", phase: "P1" },
];

export const messageKind = (id: string) => MESSAGE_KINDS.find((k) => k.id === id) ?? MESSAGE_KINDS[MESSAGE_KINDS.length - 1];

export interface PeerKind {
  id: string;
  name: string;
  badge: string;
  forward: boolean;
}

export const PEER_KINDS: PeerKind[] = [
  { id: "P01", name: "好友", badge: "好友", forward: true },
  { id: "P02", name: "非好友", badge: "陌生人", forward: true },
  { id: "P03", name: "关系未知", badge: "未知", forward: true },
  { id: "P04", name: "普通群", badge: "群", forward: true },
  { id: "P05", name: "企业微信互通群", badge: "互通群", forward: false },
  { id: "P06", name: "企业微信群", badge: "企微群", forward: false },
  { id: "P07", name: "公众号", badge: "公众号", forward: false },
  { id: "P08", name: "服务号", badge: "服务号", forward: false },
  { id: "P09", name: "企业号", badge: "企业号", forward: false },
  { id: "P10", name: "图片号", badge: "图片号", forward: false },
  { id: "P11", name: "系统号", badge: "系统", forward: false },
  { id: "P12", name: "企业微信联系人", badge: "企微", forward: false },
  { id: "P13", name: "企业微信客服", badge: "客服", forward: false },
  { id: "P14", name: "企业微信个人", badge: "企微", forward: false },
  { id: "P15", name: "weclaw 对端", badge: "其他", forward: false },
  { id: "P99", name: "未归类", badge: "未归类", forward: false },
];
export const peerKind = (id: string) => PEER_KINDS.find((k) => k.id === id) ?? PEER_KINDS[PEER_KINDS.length - 1];

export interface ThreadKind {
  id: string;
  name: string;
  short: string;
  defaultForward: boolean;
}
export const THREAD_KINDS: ThreadKind[] = [
  { id: "T01", name: "个人私聊", short: "私聊", defaultForward: true },
  { id: "T02", name: "普通群聊", short: "群聊", defaultForward: true },
  { id: "T03", name: "企业微信群", short: "企微群", defaultForward: false },
  { id: "T04", name: "公众号/服务号会话", short: "公众号", defaultForward: false },
  { id: "T05", name: "系统会话", short: "系统", defaultForward: false },
];
export const threadKind = (id: string) => THREAD_KINDS.find((k) => k.id === id) ?? THREAD_KINDS[0];

export const ROLE_LABEL: Record<string, string> = {
  owner: "群主",
  admin: "管理员",
  member: "成员",
  unknown: "角色未知",
};

// 状态枚举 S01–S08 → 语义级别
export const STATE_LEVEL: Record<string, Record<string, Level>> = {
  media: { pending: "progress", available: "ok", expired: "warn", unsupported: "neutral", unknown: "neutral" },
  // 发送记录汇总状态 + 上游 send-status 的分段状态（prepared/inflight/running/conflict）
  send: { queued: "progress", prepared: "progress", submitting: "progress", inflight: "progress", running: "progress", accepted: "ok", failed: "error", conflict: "error", needs_review: "review", cancelled: "neutral" },
  operation: { queued: "progress", running: "progress", succeeded: "ok", failed: "error", cancelled: "neutral", needs_review: "review", awaiting_scan: "waiting", awaiting_approval: "waiting", starting: "progress", authenticating: "progress", syncing: "progress", expired: "error" },
  pipeline: { running: "ok", backpressure: "warn", cursor_expired: "error", identity_mismatch: "error" },
  endpoint: { connected: "ok", connecting: "progress", reconnecting: "progress", disabled: "neutral", auth_failed: "error", error: "error", listening: "ok" },
  delivery: { pending: "progress", delivered: "ok", filtered: "neutral", unknown: "review" },
};

export const STATE_LABEL: Record<string, string> = {
  pending: "待下载",
  available: "可用",
  expired: "已过期",
  unsupported: "不支持",
  queued: "排队中",
  submitting: "提交中",
  accepted: "已受理",
  failed: "失败",
  needs_review: "需核对",
  prepared: "已准备",
  inflight: "上游处理中",
  conflict: "幂等键冲突",
  cancelled: "已取消",
  running: "运行中",
  succeeded: "成功",
  awaiting_scan: "等待扫码",
  awaiting_approval: "等待手机确认",
  starting: "获取二维码中",
  authenticating: "正在登录",
  syncing: "正在同步",
  backpressure: "积压",
  cursor_expired: "游标过期",
  identity_mismatch: "身份不匹配",
  connected: "已连接",
  listening: "监听中",
  connecting: "连接中",
  reconnecting: "重连中",
  disabled: "已停用",
  auth_failed: "鉴权失败",
  error: "错误",
  delivered: "已投递",
  filtered: "已过滤",
  unknown: "结果未知",
};

/** 同一个取值在不同领域含义不同时，按领域覆盖文案。 */
export const STATE_LABEL_BY_DOMAIN: Record<string, Record<string, string>> = {
  delivery: { pending: "待投递" },
  media: { pending: "待下载", unknown: "状态未知" },
  endpoint: { error: "连接错误" },
  operation: { expired: "已失效" },
};
export const stateLabel = (domain: string, state: string) => STATE_LABEL_BY_DOMAIN[domain]?.[state] ?? STATE_LABEL[state] ?? state;

export const EVENT_KINDS = [
  { id: "E01", kind: "message.committed" },
  { id: "E02", kind: "message.updated" },
  { id: "E03", kind: "message.recalled" },
  { id: "E04", kind: "thread.updated" },
  { id: "E05", kind: "group.updated" },
  { id: "E06", kind: "contact.updated" },
  { id: "E07", kind: "send.updated" },
  { id: "E08", kind: "job.updated" },
  { id: "E09", kind: "media.ready" },
  { id: "E10", kind: "operation.updated" },
  { id: "E11", kind: "account.connection" },
  { id: "E12", kind: "account.updated" },
  { id: "E13", kind: "login.progress" },
];

/** 后端对没有文字的媒体给 “[image]” 这类占位（会话预览、发送摘要）：换成中文。 */
const MEDIA_PLACEHOLDER: Record<string, string> = { image: "图片", voice: "语音", record: "语音", video: "视频", file: "文件" };
export const mediaPlaceholders = (text: string) => text.replace(/\[(image|voice|record|video|file)\]/g, (_, k: string) => `[${MEDIA_PLACEHOLDER[k]}]`);
