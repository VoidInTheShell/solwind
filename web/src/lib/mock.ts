// MVP 模拟数据：全部为合成示例，不含真实账号或联系人。

export interface Account {
  wxid: string;
  selfId: number;
  nickname: string;
  alias: string;
  state: "online" | "connecting" | "offline" | "signed_out";
  loginState: string | null;
  daemon: {
    version: string;
    serverId: string;
    url: string;
    mode: "managed" | "headless";
    /** 以下仅托管模式：solwind 管理的 daemon 进程 */
    pid: number;
    startedAt: string;
    restarts24h: number;
    dataDir: string;
  };
  scopes: string[];
  since: string;
  cursor: { current: string; acked: string; newest: string; retainedFrom: string };
  /** SSE 事件流连接本身（与游标分开：落后 0 但长时间无事件也要能看出来） */
  stream: { state: "connected" | "reconnecting"; connectedAt: string; reconnects24h: number; lastEventAt: string };
  pipeline: "running" | "backpressure" | "cursor_expired" | "identity_mismatch";
}

export const account: Account = {
  wxid: "wxid_solwind_demo01",
  selfId: 1847302915,
  nickname: "风铃 Bot",
  alias: "solwind_bot",
  state: "online",
  loginState: null,
  daemon: {
    version: "wx 3.2.1",
    serverId: "srv_7f3a…c21",
    url: "http://127.0.0.1:6174",
    mode: "managed",
    pid: 48211,
    startedAt: "2026-11-24T08:12:36+08:00",
    restarts24h: 0,
    dataDir: "/var/lib/solwind/agent-wechat",
  },
  scopes: ["read", "send", "media"],
  since: "2026-11-24T08:12:40+08:00",
  cursor: { current: "48213", acked: "48210", newest: "48213", retainedFrom: "38214" },
  stream: { state: "connected", connectedAt: "2026-11-24T08:12:40+08:00", reconnects24h: 1, lastEventAt: "2026-11-24T14:31:58+08:00" },
  pipeline: "running",
};

export type EndpointKind = "http-server" | "http-post" | "ws-server" | "ws-reverse";
export const ENDPOINT_KIND_LABEL: Record<EndpointKind, string> = {
  "http-server": "HTTP 服务",
  "http-post": "HTTP 上报",
  "ws-server": "正向 WebSocket",
  "ws-reverse": "反向 WebSocket",
};

export interface Endpoint {
  id: string;
  name: string;
  kind: EndpointKind;
  enabled: boolean;
  target: string;
  backend: string;
  state: string;
  role: "Universal" | "API" | "Event";
  format: "array" | "string";
  reportSelf: boolean;
  heartbeatMs: number;
  outbox: { pending: number; limit: number };
  stats: { eventsOut24h: number; actions24h: number; failed24h: number; lastEventAt: string | null };
  clients: number;
  policy: {
    privateChats: boolean;
    groupMode: "all" | "allowlist" | "denylist";
    groups: string[];
    mentionOnly: boolean;
    officialAsNotice: boolean;
    outboundScope: "mapped" | "replied";
    actions: { send: boolean; recall: boolean; groupAdmin: boolean; friendRequest: boolean };
    rate: { perChatPerMin: number; globalPerMin: number };
    unsupportedSegment: "reject" | "drop";
    identity: "solwind" | "snowluma" | "napcat";
  };
}

const basePolicy = (): Endpoint["policy"] => ({
  privateChats: true,
  groupMode: "allowlist",
  groups: ["1638842017", "1702219453"],
  mentionOnly: true,
  officialAsNotice: false,
  outboundScope: "replied",
  actions: { send: true, recall: false, groupAdmin: false, friendRequest: false },
  rate: { perChatPerMin: 20, globalPerMin: 60 },
  unsupportedSegment: "reject",
  identity: "solwind",
});

export const endpoints: Endpoint[] = [
  {
    id: "ep-hermes",
    name: "Hermes",
    kind: "ws-reverse",
    enabled: true,
    target: "ws://hermes-gateway:8643/ws",
    backend: "Hermes · onebot-platform",
    state: "connected",
    role: "Universal",
    format: "array",
    reportSelf: false,
    heartbeatMs: 30000,
    outbox: { pending: 0, limit: 10000 },
    stats: { eventsOut24h: 1284, actions24h: 342, failed24h: 0, lastEventAt: "2026-11-24T14:31:52+08:00" },
    clients: 1,
    policy: basePolicy(),
  },
  {
    id: "ep-maibot",
    name: "MaiBot",
    kind: "ws-server",
    enabled: true,
    target: "0.0.0.0:3101",
    backend: "MaiBot · wechat-adapter",
    state: "listening",
    role: "Universal",
    format: "array",
    reportSelf: false,
    heartbeatMs: 30000,
    outbox: { pending: 0, limit: 10000 },
    stats: { eventsOut24h: 1279, actions24h: 611, failed24h: 2, lastEventAt: "2026-11-24T14:31:52+08:00" },
    clients: 1,
    policy: { ...basePolicy(), mentionOnly: false },
  },
  {
    id: "ep-astrbot",
    name: "AstrBot",
    kind: "ws-reverse",
    enabled: true,
    target: "ws://astrbot:6199/ws",
    backend: "AstrBot · aiocqhttp（wechat 实例）",
    state: "reconnecting",
    role: "Universal",
    format: "array",
    reportSelf: false,
    heartbeatMs: 30000,
    outbox: { pending: 37, limit: 10000 },
    stats: { eventsOut24h: 904, actions24h: 128, failed24h: 5, lastEventAt: "2026-11-24T14:12:08+08:00" },
    clients: 0,
    policy: basePolicy(),
  },
  {
    id: "ep-http",
    name: "调试 HTTP",
    kind: "http-server",
    enabled: false,
    target: "127.0.0.1:5700",
    backend: "手动调试",
    state: "disabled",
    role: "API",
    format: "array",
    reportSelf: false,
    heartbeatMs: 0,
    outbox: { pending: 0, limit: 0 },
    stats: { eventsOut24h: 0, actions24h: 0, failed24h: 0, lastEventAt: null },
    clients: 0,
    policy: basePolicy(),
  },
];

export interface Delivery {
  endpoint: string;
  state: "pending" | "delivered" | "filtered" | "unknown";
  reason?: string;
}

export interface Message {
  id: string;
  num: number;
  at: string;
  kind: string; // M01…
  thread: { id: string; num: number; name: string; kind: string; peer: string };
  sender: { id: string; num: number; name: string; card?: string; role?: string; peer: string } | null;
  direction: "incoming" | "outgoing" | null;
  body: string;
  mentionsSelf?: boolean;
  media?: { state: string; size?: string; name?: string; duration?: string };
  link?: { title: string; desc: string; source: string };
  quote?: { name: string; text: string };
  forward?: { title: string; lines: string[] };
  location?: { name: string; address: string; lat: number; lng: number };
  unsupported?: { type: string; app?: string };
  recalledBy?: string;
  deliveries: Delivery[];
}

const g1 = { id: "4589201233@chatroom", num: 1638842017, name: "周末徒步群", kind: "T02", peer: "P04" };
const g2 = { id: "5120934417@chatroom", num: 1702219453, name: "Solwind 测试群", kind: "T02", peer: "P04" };
const dm = { id: "wxid_k8a2demo", num: 1290471336, name: "林间", kind: "T01", peer: "P01" };
const oa = { id: "gh_demo_news", num: 1450021987, name: "城市天气", kind: "T04", peer: "P07" };
const sA = { id: "wxid_k8a2demo", num: 1290471336, name: "林间", peer: "P01" };
const sB = { id: "wxid_r3mqdemo", num: 1366205748, name: "阿禾", card: "领队·阿禾", role: "owner", peer: "P02" };
const sC = { id: "wxid_p0x7demo", num: 1123987421, name: "小满", card: "", role: "admin", peer: "P01" };
const sD = { id: "wxid_u9tzdemo", num: 1588430166, name: "Kite", card: "风筝", role: "member", peer: "P02" };

const all = (s: Delivery["state"] = "delivered"): Delivery[] => [
  { endpoint: "ep-hermes", state: s },
  { endpoint: "ep-maibot", state: s },
  { endpoint: "ep-astrbot", state: s === "delivered" ? "pending" : s },
];

export const messages: Message[] = [
  { id: "m-1001", num: 1840021551, at: "2026-11-24T14:31:52+08:00", kind: "M01", thread: g2, sender: sD, direction: "incoming", body: "@风铃 Bot 明天北山的天气怎么样？[微笑]", mentionsSelf: true, deliveries: all() },
  { id: "m-1002", num: 1840021552, at: "2026-11-24T14:31:58+08:00", kind: "M16", thread: g2, sender: null, direction: "outgoing", body: "明天北山多云转晴，12–19°C，午后有 3 级北风。", quote: { name: "Kite", text: "@风铃 Bot 明天北山的天气怎么样？" }, deliveries: [] },
  { id: "m-1003", num: 1840021553, at: "2026-11-24T14:29:10+08:00", kind: "M02", thread: g1, sender: sB, direction: "incoming", body: "[图片]", media: { state: "available", size: "1.8 MB" }, deliveries: [{ endpoint: "ep-hermes", state: "filtered", reason: "群白名单外" }, { endpoint: "ep-maibot", state: "delivered" }, { endpoint: "ep-astrbot", state: "filtered", reason: "群白名单外" }] },
  { id: "m-1004", num: 1840021554, at: "2026-11-24T14:27:41+08:00", kind: "M03", thread: dm, sender: sA, direction: "incoming", body: "[语音] 0:12", media: { state: "available", duration: "0:12" }, deliveries: all() },
  { id: "m-1005", num: 1840021555, at: "2026-11-24T14:25:03+08:00", kind: "M05", thread: g1, sender: sC, direction: "incoming", body: "[视频] 0:38", media: { state: "pending", duration: "0:38", size: "12.4 MB" }, deliveries: all() },
  { id: "m-1006", num: 1840021556, at: "2026-11-24T14:22:17+08:00", kind: "M06", thread: g1, sender: sD, direction: "incoming", body: "[动画表情]", media: { state: "available" }, deliveries: all() },
  { id: "m-1007", num: 1840021557, at: "2026-11-24T14:20:45+08:00", kind: "M09", thread: g1, sender: sB, direction: "incoming", body: "北山环线徒步攻略", link: { title: "北山环线 14 公里徒步攻略", desc: "路线、补给点和下撤口一次说清", source: "山野笔记" }, deliveries: all() },
  { id: "m-1008", num: 1840021558, at: "2026-11-24T14:18:32+08:00", kind: "M10", thread: dm, sender: sA, direction: "incoming", body: "[文件] 装备清单.xlsx", media: { state: "pending", name: "装备清单.xlsx", size: "46 KB" }, deliveries: all() },
  { id: "m-1009", num: 1840021559, at: "2026-11-24T14:15:00+08:00", kind: "M07", thread: g1, sender: sB, direction: "incoming", body: "[位置] 北山游客中心", location: { name: "北山游客中心", address: "北山路 88 号东门停车场", lat: 30.2741, lng: 120.1182 }, deliveries: all() },
  { id: "m-1010", num: 1840021560, at: "2026-11-24T14:12:08+08:00", kind: "M13", thread: g2, sender: sC, direction: "incoming", body: "[聊天记录] 上次活动的讨论", forward: { title: "群聊的聊天记录", lines: ["阿禾：周六 7 点东门集合", "小满：我带两根登山杖", "Kite：[图片]"] }, deliveries: all() },
  { id: "m-1011", num: 1840021561, at: "2026-11-24T14:10:55+08:00", kind: "M04", thread: dm, sender: sA, direction: "incoming", body: "[名片] 山野向导·老周", deliveries: all() },
  { id: "m-1012", num: 1840021562, at: "2026-11-24T14:08:30+08:00", kind: "M15", thread: g1, sender: sD, direction: "incoming", body: "[视频号] 秋天的北山", link: { title: "秋天的北山，一次走完 9 个观景台", desc: "时长 2:41", source: "山野笔记" }, deliveries: all() },
  { id: "m-1013", num: 1840021563, at: "2026-11-24T14:05:12+08:00", kind: "M18", thread: g1, sender: sB, direction: "incoming", body: "本周六活动改为 7:30 集合，雨天顺延。", deliveries: all() },
  { id: "m-1014", num: 1840021564, at: "2026-11-24T14:02:44+08:00", kind: "M19", thread: g1, sender: null, direction: null, body: "\"阿禾\"邀请\"Kite\"加入了群聊", deliveries: all() },
  { id: "m-1015", num: 1840021565, at: "2026-11-24T13:58:21+08:00", kind: "M21", thread: g2, sender: sD, direction: "incoming", body: "已撤回", recalledBy: "Kite", deliveries: all() },
  { id: "m-1016", num: 1840021566, at: "2026-11-24T13:55:02+08:00", kind: "M99", thread: dm, sender: sA, direction: "incoming", body: "[红包] 恭喜发财，大吉大利", unsupported: { type: "49", app: "2001" }, deliveries: [{ endpoint: "ep-hermes", state: "filtered", reason: "不支持的消息默认不转发" }, { endpoint: "ep-maibot", state: "filtered", reason: "不支持的消息默认不转发" }, { endpoint: "ep-astrbot", state: "filtered", reason: "不支持的消息默认不转发" }] },
  { id: "m-1017", num: 1840021567, at: "2026-11-24T13:50:40+08:00", kind: "M01", thread: oa, sender: { id: oa.id, num: oa.num, name: oa.name, peer: "P07" }, direction: "incoming", body: "今日空气质量：良，AQI 62。", deliveries: [{ endpoint: "ep-hermes", state: "filtered", reason: "公众号消息默认不转发" }, { endpoint: "ep-maibot", state: "filtered", reason: "公众号消息默认不转发" }, { endpoint: "ep-astrbot", state: "filtered", reason: "公众号消息默认不转发" }] },
  { id: "m-1018", num: 1840021568, at: "2026-11-24T13:47:19+08:00", kind: "M17", thread: g1, sender: sC, direction: "incoming", body: "小满 上传了文件 路线图.pdf", deliveries: [] },
  { id: "m-1019", num: 1840021569, at: "2026-11-24T13:40:03+08:00", kind: "M01", thread: g2, sender: sC, direction: "incoming", body: "收到，谢谢", deliveries: [{ endpoint: "ep-hermes", state: "filtered", reason: "未 @ 机器人" }, { endpoint: "ep-maibot", state: "delivered" }, { endpoint: "ep-astrbot", state: "unknown", reason: "POST 超时，结果未知" }] },
];

export interface Send {
  id: string;
  key: string;
  at: string;
  endpoint: string;
  action: string;
  thread: string;
  summary: string;
  parts: number;
  state: "queued" | "submitting" | "accepted" | "failed" | "needs_review" | "cancelled";
  detail?: string;
}

export const sends: Send[] = [
  { id: "s-501", key: "hermes:9f2c…a1#0", at: "2026-11-24T14:31:57+08:00", endpoint: "ep-hermes", action: "send_group_msg", thread: "Solwind 测试群", summary: "明天北山多云转晴，12–19°C…", parts: 1, state: "accepted" },
  { id: "s-502", key: "maibot:7a10…3e#0", at: "2026-11-24T14:28:02+08:00", endpoint: "ep-maibot", action: "send_group_msg", thread: "周末徒步群", summary: "[图片] + 这张拍得真好", parts: 2, state: "needs_review", detail: "第 1 条已受理；第 2 条提交后连接中断，结果未知。核对聊天后再决定是否重发。" },
  { id: "s-503", key: "astrbot:c33d…90#0", at: "2026-11-24T14:12:30+08:00", endpoint: "ep-astrbot", action: "send_private_msg", thread: "林间", summary: "好的，我把装备清单发你", parts: 1, state: "failed", detail: "上游拒绝：rate_limited（每会话 20 条/分钟）" },
  { id: "s-504", key: "hermes:11ab…7c#0", at: "2026-11-24T14:05:44+08:00", endpoint: "ep-hermes", action: "delete_msg", thread: "Solwind 测试群", summary: "撤回 #1840021530", parts: 1, state: "failed", detail: "端点策略未允许“撤回”" },
  { id: "s-505", key: "maibot:52ee…0d#0", at: "2026-11-24T14:01:09+08:00", endpoint: "ep-maibot", action: "send_msg", thread: "周末徒步群", summary: "收到，周六见", parts: 1, state: "accepted" },
  { id: "s-506", key: "maibot:52ee…0e#0", at: "2026-11-24T14:31:59+08:00", endpoint: "ep-maibot", action: "send_group_msg", thread: "Solwind 测试群", summary: "[语音] 0:04", parts: 1, state: "submitting" },
];

export interface Chat {
  id: string;
  num: number;
  name: string;
  kind: string;
  peer: string;
  members?: number;
  myRole?: string;
  lastAt: string;
  in24h: number;
  forward: "default" | "on" | "off";
}

export const chats: Chat[] = [
  { id: g2.id, num: g2.num, name: g2.name, kind: "T02", peer: "P04", members: 6, myRole: "owner", lastAt: "2026-11-24T14:31:58+08:00", in24h: 214, forward: "on" },
  { id: g1.id, num: g1.num, name: g1.name, kind: "T02", peer: "P04", members: 183, myRole: "member", lastAt: "2026-11-24T14:29:10+08:00", in24h: 652, forward: "on" },
  { id: dm.id, num: dm.num, name: dm.name, kind: "T01", peer: "P01", lastAt: "2026-11-24T14:27:41+08:00", in24h: 38, forward: "default" },
  { id: "wxid_r3mqdemo", num: 1366205748, name: "阿禾", kind: "T01", peer: "P02", lastAt: "2026-11-24T11:02:13+08:00", in24h: 4, forward: "default" },
  { id: "8812004431@im.chatroom", num: 1975530014, name: "供应商对接群", kind: "T03", peer: "P05", members: 24, myRole: "member", lastAt: "2026-11-24T10:40:00+08:00", in24h: 17, forward: "default" },
  { id: oa.id, num: oa.num, name: oa.name, kind: "T04", peer: "P07", lastAt: "2026-11-24T13:50:40+08:00", in24h: 3, forward: "default" },
  { id: "filehelper", num: 1009431220, name: "文件传输助手", kind: "T05", peer: "P11", lastAt: "2026-11-23T22:14:09+08:00", in24h: 0, forward: "off" },
];

// 额外的合成会话，用于演示分页和列选择。
{
  const groups = ["读书会", "羽毛球周三场", "城西租房互助", "AI 工具交流", "露营装备二手", "小区业主群", "前端技术沙龙", "跑团晨跑打卡", "摄影后期交流", "家长群·三年二班", "咖啡豆团购", "桌游周末局", "骑行川藏线", "猫咪领养互助"];
  const people = ["青禾", "南枝", "阿远", "Momo", "老陈", "Echo", "小鹿", "Rain", "晚舟", "大熊", "Yuki", "木子", "听澜", "Leo", "阿土", "星河", "Nana", "白杨"];
  const oas = ["城市地铁", "山野笔记", "每日英语", "快递助手"];
  let seed = 42;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
  const at = (h: number) => new Date(Date.parse("2026-11-24T14:30:00+08:00") - h * 3600_000 - rnd(3600) * 1000).toISOString();
  groups.forEach((name, i) => {
    const id = `${5300000000 + i * 7919}@chatroom`;
    chats.push({ id, num: 1100000000 + rnd(900000000), name, kind: "T02", peer: "P04", members: 8 + rnd(480), myRole: ["member", "member", "member", "admin", "owner"][rnd(5)], lastAt: at(i * 2 + 1), in24h: rnd(400), forward: (["default", "default", "on", "off"] as const)[rnd(4)] });
  });
  people.forEach((name, i) => {
    chats.push({ id: `wxid_${name.length}${i}x${rnd(9999)}demo`, num: 1100000000 + rnd(900000000), name, kind: "T01", peer: ["P01", "P01", "P01", "P02", "P03"][rnd(5)], lastAt: at(i * 3 + 2), in24h: rnd(60), forward: "default" });
  });
  oas.forEach((name, i) => {
    chats.push({ id: `gh_demo_${i}${rnd(999)}`, num: 1100000000 + rnd(900000000), name, kind: "T04", peer: ["P07", "P08"][rnd(2)], lastAt: at(i * 5 + 4), in24h: rnd(6), forward: "default" });
  });
  chats.push({ id: "9930018812@im.chatroom", num: 1912004471, name: "外部合作·企微", kind: "T03", peer: "P06", members: 41, myRole: "member", lastAt: at(30), in24h: 9, forward: "off" });
}

export interface LogLine {
  at: string;
  level: "debug" | "info" | "warn" | "error";
  source: "native" | "pipeline" | "endpoint" | "media" | "manager";
  text: string;
}

export const logs: LogLine[] = [
  { at: "2026-11-24T14:31:59.204+08:00", level: "info", source: "endpoint", text: "MaiBot ← send_group_msg（Solwind 测试群）已提交，等待受理" },
  { at: "2026-11-24T14:31:58.112+08:00", level: "info", source: "pipeline", text: "E01 message.committed #48213 → M16 outgoing，未上报（report_self_message 关闭）" },
  { at: "2026-11-24T14:31:52.880+08:00", level: "info", source: "pipeline", text: "E01 message.committed #48212 → M01 群聊 @self，写入 3 个端点 outbox" },
  { at: "2026-11-24T14:28:05.441+08:00", level: "warn", source: "native", text: "send s-502 第 2 条状态 needs_review，已停止后续拆条，返回 retcode 1504" },
  { at: "2026-11-24T14:25:03.019+08:00", level: "info", source: "media", text: "M05 视频 12.4 MB：等待后端请求时再下载" },
  { at: "2026-11-24T14:12:31.700+08:00", level: "error", source: "endpoint", text: "AstrBot 反向 WS 断开：ECONNREFUSED astrbot:6199，8 秒后重连（第 6 次）" },
  { at: "2026-11-24T14:12:30.002+08:00", level: "warn", source: "endpoint", text: "AstrBot send_private_msg 触发限速：林间 20 条/分钟" },
  { at: "2026-11-24T14:05:44.300+08:00", level: "warn", source: "endpoint", text: "Hermes delete_msg 被拒绝：端点策略未允许撤回" },
  { at: "2026-11-24T08:12:40.010+08:00", level: "info", source: "native", text: "账号 wxid_solwind_demo01 在线，事件流从游标 47950 续读" },
  { at: "2026-11-24T08:12:38.551+08:00", level: "info", source: "manager", text: "solwind 0.1.0 启动，管理面板监听 0.0.0.0:5180" },
];

export const metrics = {
  inbound24h: 1931,
  forwarded24h: 1284,
  filtered24h: 647,
  outbound24h: 1081,
  needsReview: 1,
  failed24h: 7,
  idMap: { users: 412, groups: 9, messages: 18233 },
  storage: { dbMB: 38.4, mediaCacheMB: 612, mediaCacheLimitMB: 2048 },
  lagEvents: 3,
};

/**
 * agent-wechat 账号控制库（GET /v1/accounts/{a}/storage → StorageUsage）。
 * unresolved 的键与上游一致；这些记录在完成或过期前不会被清理，也是“卡在上游”的工作。
 */
export interface UpstreamStorage {
  fileBytes: number;
  freeBytes: number;
  retiredKeys: number;
  unresolved: Record<string, number>;
  blockedControls: { messageType: number | null; systemKind: string | null; peerKind: string | null; reason: string | null; commands: number; batches: number }[];
  skippedControls: { classification: string | null; messageType: number | null; peerKind: string | null; reason: string | null; commands: number; batches: number }[];
  tables: { name: string; rows: number; bytes: number }[];
  checkedAt: string;
}

export const upstreamStorage: UpstreamStorage = {
  fileBytes: 186_400_768,
  freeBytes: 21_037_056,
  retiredKeys: 5_312,
  unresolved: {
    syncBatchesPending: 0,
    syncBatchesBlocked: 2,
    sendsNeedReview: 1,
    sendsAwaitingProfile: 0,
    mediaJobsNeedReview: 0,
    mediaJobsUnfinished: 3,
    groupMutationsNeedReview: 0,
    contactMutationsNeedReview: 0,
    contactMutationsAwaitingSync: 0,
    recallsNeedReview: 0,
    callsUnresolved: 0,
  },
  blockedControls: [{ messageType: 10002, systemKind: "dynacfg", peerKind: "group", reason: "无法识别的系统控制消息，所在同步批次暂停应用", commands: 3, batches: 2 }],
  skippedControls: [
    { classification: "status_notification", messageType: 51, peerKind: "ordinary", reason: "当前版本不支持此状态通知，已跳过并保留原始数据", commands: 412, batches: 167 },
    { classification: "system_notification", messageType: 10002, peerKind: "group", reason: "当前版本不支持此系统消息，已跳过并保留原始数据", commands: 28, batches: 21 },
  ],
  tables: [
    { name: "events", rows: 10_000, bytes: 61_210_112 },
    { name: "media_assets", rows: 4_212, bytes: 38_904_320 },
    { name: "runtime", rows: 22_840, bytes: 24_117_248 },
    { name: "outbox", rows: 3_108, bytes: 9_830_400 },
    { name: "media_jobs", rows: 1_877, bytes: 5_242_880 },
    { name: "apply_intents", rows: 96, bytes: 1_048_576 },
  ],
  checkedAt: "2026-11-24T14:30:00+08:00",
};

/** unresolved 键 → 面板文案。group：同步 / 发送 / 媒体 / 其他；review=true 表示要人工核对。 */
export const UNRESOLVED_META: Record<string, { label: string; group: "同步" | "发送" | "媒体" | "其他"; level: "info" | "warn" | "review" | "error" }> = {
  syncBatchesPending: { label: "同步批次待应用", group: "同步", level: "info" },
  syncBatchesBlocked: { label: "同步批次被阻塞", group: "同步", level: "error" },
  sendsNeedReview: { label: "发送待核对", group: "发送", level: "review" },
  sendsAwaitingProfile: { label: "已受理、未写回资料库", group: "发送", level: "info" },
  mediaJobsNeedReview: { label: "媒体任务待核对", group: "媒体", level: "review" },
  mediaJobsUnfinished: { label: "媒体任务进行中/可重试", group: "媒体", level: "info" },
  groupMutationsNeedReview: { label: "群操作待核对", group: "其他", level: "review" },
  contactMutationsNeedReview: { label: "联系人操作待核对", group: "其他", level: "review" },
  contactMutationsAwaitingSync: { label: "联系人操作等待同步", group: "其他", level: "info" },
  recallsNeedReview: { label: "撤回待核对", group: "其他", level: "review" },
  callsUnresolved: { label: "未结束的通话", group: "其他", level: "info" },
};

/** 端点发送日志：solwind 推给该端点的事件、该端点调用的 action、连接变化。 */
export interface EndpointLog {
  at: string;
  kind: "event" | "action" | "conn";
  name: string;
  summary: string;
  result: "ok" | "filtered" | "pending" | "unknown" | "failed" | "info";
  detail?: string;
  ms?: number;
}

const EVENT_NAME = (m: Message) => (m.thread.kind === "T01" ? "message.private" : m.kind === "M19" ? "notice.group_increase" : m.kind === "M21" ? "notice.group_recall" : "message.group");
const SEND_RESULT: Record<Send["state"], EndpointLog["result"]> = { queued: "pending", submitting: "pending", accepted: "ok", failed: "failed", needs_review: "unknown", cancelled: "info" };

export function endpointLogs(id: string): EndpointLog[] {
  const ep = endpoints.find((e) => e.id === id);
  if (!ep) return [];
  const rows: EndpointLog[] = [];
  let n = id.length;
  const ms = () => ((n = (n * 1103515245 + 12345) & 0x7fffffff) % 40) + 3;
  for (const m of messages) {
    const d = m.deliveries.find((x) => x.endpoint === id);
    if (!d) continue;
    rows.push({
      at: m.at,
      kind: "event",
      name: EVENT_NAME(m),
      summary: `${m.thread.name} · ${m.sender?.card || m.sender?.name || "系统"}：${m.body}`,
      result: d.state === "delivered" ? "ok" : d.state,
      detail: d.reason ?? (d.state === "pending" ? "端点未连接，留在投递队列" : undefined),
      ms: d.state === "delivered" ? ms() : undefined,
    });
  }
  for (const s of sends.filter((x) => x.endpoint === id)) {
    rows.push({ at: s.at, kind: "action", name: s.action, summary: `${s.thread} · ${s.summary}`, result: SEND_RESULT[s.state], detail: s.detail, ms: s.state === "accepted" ? ms() * 9 : undefined });
  }
  const extra: Record<string, EndpointLog[]> = {
    "ep-hermes": [
      { at: "2026-11-24T14:30:40+08:00", kind: "action", name: "get_group_member_info", summary: "周末徒步群 · 阿禾", result: "ok", ms: 12 },
      { at: "2026-11-24T14:27:44+08:00", kind: "action", name: "get_record", summary: "#1840021554 · out_format=mp3", result: "ok", ms: 318 },
      { at: "2026-11-24T08:12:41+08:00", kind: "conn", name: "connected", summary: "已连接 ws://hermes-gateway:8643/ws", result: "info" },
    ],
    "ep-maibot": [
      { at: "2026-11-24T14:29:12+08:00", kind: "action", name: "get_image", summary: "#1840021553", result: "ok", ms: 41 },
      { at: "2026-11-24T08:13:02+08:00", kind: "conn", name: "client_connected", summary: "客户端 172.18.0.4:51022 已连接，X-Self-ID 1847302915", result: "info" },
    ],
    "ep-astrbot": [
      { at: "2026-11-24T14:12:31+08:00", kind: "conn", name: "disconnected", summary: "反向 WS 断开：ECONNREFUSED astrbot:6199，8 秒后重连（第 6 次）", result: "failed" },
    ],
  };
  rows.push(...(extra[id] ?? []));
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
