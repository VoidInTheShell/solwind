// 调试页的动作目录与示例数据。真实环境由 GET /api/debug/actions 提供目录，
// POST /api/debug/invoke 执行，GET /api/debug/stream 推实时活动。MVP 阶段全部为合成示例。

export type ParamRole = "group_id" | "user_id" | "member_id" | "message_id" | "file" | "image" | "record" | "video";

export interface ActionParam {
  name: string;
  type: "number" | "string" | "boolean" | "message" | "enum";
  required: boolean;
  desc?: string;
  values?: string[];
  default?: unknown;
  role?: ParamRole;
}

/** 支持度：支持 / 部分支持（有字段缺失或限制）/ SolWind 扩展。微信无此能力的动作不进目录（调用仍返回 1404）。 */
export type Support = "full" | "partial" | "ext";
export const SUPPORT_LABEL: Record<Support, string> = { full: "支持", partial: "部分支持", ext: "扩展" };

export interface ActionDoc {
  name: string;
  aliases: string[];
  category: string;
  summary: string;
  readOnly: boolean;
  destructive?: boolean;
  /** 发送类：调用后跟踪 send.updated / job.updated。 */
  tracksSend?: boolean;
  support: Support;
  note?: string;
  upstream?: string;
  phase: "P1" | "P2" | "P3";
  /** MVP 示例：标为未实现的动作在测试台不可执行。 */
  implemented: boolean;
  params: ActionParam[];
  returns?: string;
}

const msgParam: ActionParam = { name: "message", type: "message", required: true, desc: "消息段数组或 CQ 码字符串" };

export const ACTIONS: ActionDoc[] = [
  { name: "get_login_info", aliases: [], category: "账号", summary: "当前登录的微信账号", readOnly: true, support: "full", upstream: "GET /v1/accounts/{a}", phase: "P1", implemented: true, params: [], returns: "{user_id, nickname}" },
  { name: "get_status", aliases: [], category: "账号", summary: "在线状态", readOnly: true, support: "full", upstream: "GET /v1/accounts/{a}", phase: "P1", implemented: true, params: [], returns: "{online, good}" },
  { name: "get_version_info", aliases: [], category: "账号", summary: "实现名称与版本", readOnly: true, support: "full", note: "app_name 随端点的 compat.identity 变化，platform 恒为 wechat", upstream: "GET /v1/status", phase: "P1", implemented: true, params: [], returns: "{app_name, app_version, protocol_version, platform}" },
  {
    name: "send_msg", aliases: ["send_private_msg", "send_group_msg"], category: "消息", summary: "发送消息（按段拆成多条微信发送）", readOnly: false, tracksSend: true, support: "partial",
    note: "reply 只能跟文本一起发；face/mface/poke/json/xml/node/location 段默认整条拒绝", upstream: "POST /v1/accounts/{a}/uploads → POST /v1/accounts/{a}/sends", phase: "P1", implemented: true,
    params: [
      { name: "message_type", type: "enum", required: false, values: ["private", "group"], desc: "缺省时按 group_id / user_id 推断" },
      { name: "user_id", type: "number", required: false, role: "user_id" },
      { name: "group_id", type: "number", required: false, role: "group_id" },
      msgParam,
      { name: "idempotency_key", type: "string", required: false, desc: "缺省时调试页生成 debug-<uuid>" },
    ],
    returns: "{message_id, wechat_message_ids[]}",
  },
  { name: "get_msg", aliases: [], category: "消息", summary: "按 message_id 取消息", readOnly: true, support: "full", upstream: "GET /v1/accounts/{a}/messages/{id}", phase: "P1", implemented: true, params: [{ name: "message_id", type: "number", required: true, role: "message_id" }] },
  { name: "delete_msg", aliases: [], category: "消息", summary: "撤回消息", readOnly: false, destructive: true, support: "partial", note: "只能撤回自己发的", upstream: "POST /v1/accounts/{a}/messages/{id}/recall", phase: "P2", implemented: false, params: [{ name: "message_id", type: "number", required: true, role: "message_id" }] },
  { name: "get_group_msg_history", aliases: [], category: "消息", summary: "群历史消息（NapCat 扩展）", readOnly: true, support: "ext", upstream: "GET /v1/accounts/{a}/threads/{t}/messages", phase: "P2", implemented: false, params: [{ name: "group_id", type: "number", required: true, role: "group_id" }, { name: "count", type: "number", required: false, default: 20 }] },
  { name: "get_friend_list", aliases: [], category: "联系人", summary: "好友列表", readOnly: true, support: "full", note: "只返回 relation=friend 的个人", upstream: "GET /v1/accounts/{a}/contacts", phase: "P1", implemented: true, params: [] },
  { name: "get_stranger_info", aliases: [], category: "联系人", summary: "用户资料", readOnly: true, support: "full", upstream: "GET /v1/accounts/{a}/contacts/{id}", phase: "P1", implemented: true, params: [{ name: "user_id", type: "number", required: true, role: "user_id" }] },
  { name: "get_group_list", aliases: [], category: "群", summary: "群列表", readOnly: true, support: "full", upstream: "GET /v1/accounts/{a}/groups", phase: "P1", implemented: true, params: [] },
  { name: "get_group_info", aliases: [], category: "群", summary: "群信息", readOnly: true, support: "full", upstream: "GET /v1/accounts/{a}/groups/{id}", phase: "P1", implemented: true, params: [{ name: "group_id", type: "number", required: true, role: "group_id" }] },
  { name: "get_group_member_list", aliases: [], category: "群", summary: "群成员列表", readOnly: true, support: "partial", note: "join_time / level / title 不提供；card 为空时回退昵称", upstream: "GET /v1/accounts/{a}/groups/{room}/members", phase: "P1", implemented: true, params: [{ name: "group_id", type: "number", required: true, role: "group_id" }] },
  { name: "get_group_member_info", aliases: [], category: "群", summary: "单个群成员", readOnly: true, support: "partial", note: "同上", upstream: "GET /v1/accounts/{a}/groups/{id}/members/{username}", phase: "P1", implemented: true, params: [{ name: "group_id", type: "number", required: true, role: "group_id" }, { name: "user_id", type: "number", required: true, role: "member_id" }] },
  { name: "get_image", aliases: [], category: "媒体", summary: "取图片链接", readOnly: true, support: "full", upstream: "GET /v1/accounts/{a}/messages/{id}/media", phase: "P2", implemented: false, params: [{ name: "file", type: "string", required: true, role: "image" }] },
  { name: "get_record", aliases: [], category: "媒体", summary: "取语音（base64 + 链接）", readOnly: true, support: "full", upstream: "POST /v1/accounts/{a}/messages/{id}/media-transfers", phase: "P2", implemented: false, params: [{ name: "file", type: "string", required: true, role: "record" }, { name: "out_format", type: "enum", required: false, values: ["mp3", "wav", "amr"] }] },
  { name: "get_file", aliases: ["get_private_file_url"], category: "媒体", summary: "取文件链接（可只给 file_id）", readOnly: true, support: "full", upstream: "GET /v1/accounts/{a}/messages/{id}/media", phase: "P2", implemented: false, params: [{ name: "file_id", type: "string", required: true, role: "file" }] },
  { name: "can_send_image", aliases: ["can_send_record"], category: "媒体", summary: "能否发图片 / 语音", readOnly: true, support: "full", upstream: "GET /v1/accounts/{a}/capabilities", phase: "P2", implemented: false, params: [] },
  { name: "set_group_name", aliases: [], category: "群管理", summary: "改群名", readOnly: false, support: "full", note: "需 admin scope 且端点策略开启", upstream: "PATCH /v1/accounts/{a}/groups/{id}", phase: "P3", implemented: false, params: [{ name: "group_id", type: "number", required: true, role: "group_id" }, { name: "group_name", type: "string", required: true }] },
  { name: "set_group_kick", aliases: [], category: "群管理", summary: "移除群成员", readOnly: false, destructive: true, support: "full", upstream: "DELETE /v1/accounts/{a}/groups/{room}/members", phase: "P3", implemented: false, params: [{ name: "group_id", type: "number", required: true, role: "group_id" }, { name: "user_id", type: "number", required: true, role: "member_id" }] },
  { name: "set_group_leave", aliases: [], category: "群管理", summary: "退群", readOnly: false, destructive: true, support: "full", upstream: "POST /v1/accounts/{a}/groups/{id}/leave", phase: "P3", implemented: false, params: [{ name: "group_id", type: "number", required: true, role: "group_id" }] },
  { name: "set_group_card", aliases: [], category: "群管理", summary: "改群名片（仅自己）", readOnly: false, support: "partial", note: "user_id 不是自己就失败", upstream: "PUT /v1/accounts/{a}/groups/{id}/my-name", phase: "P3", implemented: false, params: [{ name: "group_id", type: "number", required: true, role: "group_id" }, { name: "user_id", type: "number", required: true, role: "member_id" }, { name: "card", type: "string", required: true }] },
  { name: "set_friend_add_request", aliases: [], category: "请求", summary: "处理好友申请（仅同意）", readOnly: false, support: "partial", upstream: "POST /v1/accounts/{a}/contact-requests/{id}/accept", phase: "P3", implemented: false, params: [{ name: "flag", type: "string", required: true }, { name: "approve", type: "boolean", required: false, default: true }] },
  { name: "wechat_resolve_id", aliases: [], category: "SolWind 扩展", summary: "数字 ID ↔ wxid / chatroom", readOnly: true, support: "ext", phase: "P1", implemented: true, params: [{ name: "id", type: "string", required: true, desc: "数字 ID 或 wxid" }] },
  { name: "wechat_get_send_status", aliases: [], category: "SolWind 扩展", summary: "查发送状态", readOnly: true, support: "ext", upstream: "GET /v1/accounts/{a}/sends/{id}", phase: "P1", implemented: true, params: [{ name: "message_id", type: "number", required: true, role: "message_id" }] },
  { name: "wechat_get_capabilities", aliases: [], category: "SolWind 扩展", summary: "上游能力与媒体上限", readOnly: true, support: "ext", upstream: "GET /v1/accounts/{a}/capabilities", phase: "P2", implemented: false, params: [] },
  { name: "wechat_send_share", aliases: [], category: "SolWind 扩展", summary: "发链接卡片", readOnly: false, tracksSend: true, support: "ext", upstream: "POST /v1/accounts/{a}/sends {kind:share}", phase: "P2", implemented: false, params: [{ name: "user_id", type: "number", required: false, role: "user_id" }, { name: "group_id", type: "number", required: false, role: "group_id" }, { name: "url", type: "string", required: true }, { name: "title", type: "string", required: true }, { name: "description", type: "string", required: false }] },
];

export const GROUP_MEMBERS = [
  { num: 1366205748, name: "领队·阿禾", wxid: "wxid_r3mqdemo" },
  { num: 1123987421, name: "小满", wxid: "wxid_p0x7demo" },
  { num: 1588430166, name: "风筝", wxid: "wxid_u9tzdemo" },
];

export const CATEGORIES = [...new Set(ACTIONS.map((a) => a.category))];

/** 调用身份：面板（不套端点策略）或某个端点。 */
export interface Identity {
  value: string;
  label: string;
  sub: string;
}

export interface UpstreamCall {
  method: string;
  path: string;
  status: number;
  ms: number;
  key?: string;
}

export interface InvokeResult {
  response: Record<string, unknown>;
  upstream: UpstreamCall[];
  ms: number;
  /** 发送类动作：后续的发送状态阶段。 */
  sendStages?: { state: string; at: number; progress?: number }[];
}

const uuid = () => (crypto.randomUUID?.() ?? Math.random().toString(16).slice(2)).slice(0, 8);

/** MVP：按动作名返回合成结果。 */
export function mockInvoke(action: string, params: Record<string, unknown>): InvokeResult {
  const key = `debug-${uuid()}`;
  const ok = (data: unknown) => ({ status: "ok", retcode: 0, data, message: "", wording: "" });
  switch (action) {
    case "get_login_info":
      return { response: ok({ user_id: 1100293847, nickname: "风铃 Bot" }), upstream: [{ method: "GET", path: "/v1/accounts/main", status: 200, ms: 4 }], ms: 6 };
    case "get_status":
      return { response: ok({ online: true, good: true }), upstream: [{ method: "GET", path: "/v1/accounts/main", status: 200, ms: 3 }], ms: 4 };
    case "get_version_info":
      // 端点 compat.identity 为 snowluma / napcat 时 app_name 改报对应名称，app_version 为 "SolWind <ver>"。
      return { response: ok({ app_name: "SolWind", app_version: "0.1.0", protocol_version: "v11", platform: "wechat" }), upstream: [{ method: "GET", path: "/v1/status", status: 200, ms: 2 }], ms: 3 };
    case "get_group_member_list":
      return {
        response: ok([
          { group_id: params.group_id, user_id: 1366205748, nickname: "阿禾", card: "领队·阿禾", role: "owner" },
          { group_id: params.group_id, user_id: 1123987421, nickname: "小满", card: "小满", role: "admin" },
          { group_id: params.group_id, user_id: 1588430166, nickname: "Kite", card: "风筝", role: "member" },
        ]),
        upstream: [{ method: "GET", path: "/v1/accounts/main/groups/5120934417@chatroom/members?limit=200", status: 200, ms: 18 }],
        ms: 21,
      };
    case "send_msg":
    case "send_group_msg":
    case "send_private_msg": {
      const segs = Array.isArray(params.message) ? (params.message as { type: string }[]) : [{ type: "text" }];
      const media = segs.filter((s) => ["image", "record", "video", "file"].includes(s.type));
      const sendsCount = Math.max(1, media.length + (segs.some((s) => ["text", "at", "reply"].includes(s.type)) ? 1 : 0));
      const upstream: UpstreamCall[] = [
        ...media.map(() => ({ method: "POST", path: "/v1/accounts/main/uploads", status: 201, ms: 140 })),
        ...Array.from({ length: sendsCount }, (_, i) => ({ method: "POST", path: "/v1/accounts/main/sends", status: 202, ms: 12, key: `${key}#${i}` })),
      ];
      return {
        response: ok({ message_id: 1840021601, wechat_message_ids: Array.from({ length: sendsCount }, (_, i) => 1840021601 - sendsCount + 1 + i) }),
        upstream,
        ms: upstream.reduce((a, c) => a + c.ms, 0),
        sendStages: [
          { state: "queued", at: 0 },
          { state: "submitting", at: 400, progress: media.length ? 0.4 : undefined },
          { state: "accepted", at: 1400 },
        ],
      };
    }
    case "wechat_resolve_id":
      return { response: ok({ id: 1702219453, wechat_id: "5120934417@chatroom", kind: "group", name: "Solwind 测试群" }), upstream: [], ms: 1 };
    default:
      return { response: ok(null), upstream: [], ms: 2 };
  }
}

// —— 实时活动 ——
export type ActivityKind = "upstream" | "event" | "action";
export interface ActivityRow {
  id: number;
  at: string;
  kind: ActivityKind;
  endpoint?: string;
  label: string;
  summary: string;
  ok?: boolean;
  ms?: number;
  /** 上游事件 cursor，用于关联由它生成的 OneBot 事件。 */
  cursor?: string;
  payload: unknown;
}

let rowSeq = 100;
const now = () => new Date().toISOString();

/** 一次入站：1 条上游事件 + 推给 3 个端点的 OneBot 事件。 */
export function mockInbound(text: string): ActivityRow[] {
  const cursor = String(88231 + rowSeq);
  const at = now();
  const native = {
    cursor,
    kind: "message.committed",
    createdAt: at,
    data: { messageId: `5120934417@chatroom:${cursor}`, threadId: "5120934417@chatroom", origin: "live", direction: "incoming" },
  };
  const ob = {
    post_type: "message",
    message_type: "group",
    sub_type: "normal",
    self_id: 1100293847,
    group_id: 1702219453,
    user_id: 1588430166,
    message_id: 1840021600 + rowSeq,
    message: [{ type: "at", data: { qq: "1100293847" } }, { type: "text", data: { text } }],
    raw_message: `[CQ:at,qq=1100293847]${text}`,
    sender: { user_id: 1588430166, nickname: "Kite", card: "风筝", role: "member" },
  };
  return [
    { id: rowSeq++, at, kind: "upstream", label: "message.committed", summary: `Solwind 测试群 · 风筝：@风铃 Bot${text}`, cursor, payload: native },
    ...["Hermes", "MaiBot", "AstrBot"].map((ep) => ({ id: rowSeq++, at, kind: "event" as const, endpoint: ep, label: "message.group", summary: `→ ${ep} · @风铃 Bot${text}`, cursor, payload: ob })),
  ];
}

export function mockActionRow(endpoint: string, action: string, params: unknown, ok: boolean, ms: number, response: unknown): ActivityRow {
  return { id: rowSeq++, at: now(), kind: "action", endpoint, label: action, summary: `${endpoint} 调用 ${action}`, ok, ms, payload: { params, response } };
}

export function seedActivity(): ActivityRow[] {
  const rows = [
    ...mockInbound(" 明天北山的天气怎么样？"),
    mockActionRow("MaiBot", "get_group_member_info", { group_id: 1702219453, user_id: 1588430166 }, true, 14, { status: "ok", retcode: 0 }),
    mockActionRow("Hermes", "send_group_msg", { group_id: 1702219453, message: "明天北山多云转晴" }, true, 162, { status: "ok", retcode: 0, data: { message_id: 1840021552 } }),
    { id: rowSeq++, at: now(), kind: "upstream" as const, label: "send.updated", summary: "send 7c1e… → accepted", cursor: String(88400), payload: { kind: "send.updated", data: { sendId: "7c1e0a", state: "accepted", serverId: "4823791035512237" } } },
    mockActionRow("AstrBot", "send_group_forward_msg", { group_id: 1702219453 }, false, 1, { status: "failed", retcode: 1404, wording: "微信不支持合并转发" }),
  ];
  return rows.reverse();
}
