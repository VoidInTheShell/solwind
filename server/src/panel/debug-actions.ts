import { AsyncLocalStorage } from 'node:async_hooks';
import type { NativePort } from '../contract/native.ts';
import type { ActionDoc, ActionParam, UpstreamCall } from '../contract/panel-api.ts';

const msgParam: ActionParam = {
  name: 'message',
  type: 'message',
  required: true,
  desc: '消息段数组或 CQ 码字符串',
};

/**
 * Canonical OneBot v11 + SolWind extension action catalog for GET /api/debug/actions.
 * Unsupported actions (set_group_ban, set_group_whole_ban, set_group_admin,
 * send_*_forward_msg, send_poke) are intentionally omitted per spec §10 (invocation still returns 1404).
 */
export const DEBUG_ACTIONS: ActionDoc[] = [
  {
    name: 'get_login_info',
    aliases: [],
    category: '账号',
    summary: '当前登录的微信账号',
    readOnly: true,
    support: 'full',
    upstream: 'GET /v1/accounts/{a}',
    phase: 'P1',
    implemented: true,
    params: [],
    returns: '{user_id, nickname, wechat}',
  },
  {
    name: 'get_status',
    aliases: [],
    category: '账号',
    summary: '在线状态',
    readOnly: true,
    support: 'full',
    upstream: 'GET /v1/accounts/{a}',
    phase: 'P1',
    implemented: true,
    params: [],
    returns: '{online, good}',
  },
  {
    name: 'get_version_info',
    aliases: [],
    category: '账号',
    summary: '实现名称与版本',
    readOnly: true,
    support: 'full',
    note: 'app_name 随端点的 compat.identity 变化，platform 恒为 wechat',
    upstream: 'GET /v1/status',
    phase: 'P1',
    implemented: true,
    params: [],
    returns: '{app_name, app_version, protocol_version, platform}',
  },
  {
    name: 'send_msg',
    aliases: ['send_private_msg', 'send_group_msg'],
    category: '消息',
    summary: '发送消息（按段拆成多条微信发送）',
    readOnly: false,
    tracksSend: true,
    support: 'partial',
    note: 'reply 只能跟文本一起发；face/mface/poke/json/xml/node/location 段默认整条拒绝',
    upstream: 'POST /v1/accounts/{a}/uploads → POST /v1/accounts/{a}/sends',
    phase: 'P1',
    implemented: true,
    params: [
      { name: 'message_type', type: 'enum', required: false, values: ['private', 'group'], desc: '缺省时按 group_id / user_id 推断' },
      { name: 'user_id', type: 'number', required: false, role: 'user_id' },
      { name: 'group_id', type: 'number', required: false, role: 'group_id' },
      msgParam,
      { name: 'idempotency_key', type: 'string', required: false, desc: '缺省时调试页生成 debug-<uuid>' },
    ],
    returns: '{message_id, wechat_message_ids[]}',
  },
  {
    name: 'send_private_msg',
    aliases: [],
    category: '消息',
    summary: '发送私聊消息',
    readOnly: false,
    tracksSend: true,
    support: 'partial',
    upstream: 'POST /v1/accounts/{a}/sends',
    phase: 'P1',
    implemented: true,
    params: [
      { name: 'user_id', type: 'number', required: true, role: 'user_id' },
      msgParam,
      { name: 'idempotency_key', type: 'string', required: false, desc: '缺省时调试页生成 debug-<uuid>' },
    ],
    returns: '{message_id, wechat_message_ids[]}',
  },
  {
    name: 'send_group_msg',
    aliases: [],
    category: '消息',
    summary: '发送群聊消息',
    readOnly: false,
    tracksSend: true,
    support: 'partial',
    upstream: 'POST /v1/accounts/{a}/sends',
    phase: 'P1',
    implemented: true,
    params: [
      { name: 'group_id', type: 'number', required: true, role: 'group_id' },
      msgParam,
      { name: 'idempotency_key', type: 'string', required: false, desc: '缺省时调试页生成 debug-<uuid>' },
    ],
    returns: '{message_id, wechat_message_ids[]}',
  },
  {
    name: 'get_msg',
    aliases: [],
    category: '消息',
    summary: '按 message_id 取消息',
    readOnly: true,
    support: 'full',
    upstream: 'GET /v1/accounts/{a}/messages/{id}',
    phase: 'P1',
    implemented: true,
    params: [{ name: 'message_id', type: 'number', required: true, role: 'message_id' }],
    returns: '{time, message_type, message_id, sender, message, raw_message, wechat}',
  },
  {
    name: 'delete_msg',
    aliases: [],
    category: '消息',
    summary: '撤回消息',
    readOnly: false,
    destructive: true,
    support: 'partial',
    note: '只能撤回自己发的',
    upstream: 'POST /v1/accounts/{a}/messages/{id}/recall',
    phase: 'P2',
    implemented: true,
    params: [{ name: 'message_id', type: 'number', required: true, role: 'message_id' }],
  },
  {
    name: 'get_group_msg_history',
    aliases: ['get_friend_msg_history'],
    category: '消息',
    summary: '群历史消息（NapCat 扩展）',
    readOnly: true,
    support: 'ext',
    upstream: 'GET /v1/accounts/{a}/threads/{t}/messages',
    phase: 'P2',
    implemented: true,
    params: [
      { name: 'group_id', type: 'number', required: true, role: 'group_id' },
      { name: 'message_seq', type: 'number', required: false },
      { name: 'count', type: 'number', required: false, default: 20 },
    ],
  },
  {
    name: 'get_friend_msg_history',
    aliases: [],
    category: '消息',
    summary: '私聊历史消息（NapCat 扩展）',
    readOnly: true,
    support: 'ext',
    upstream: 'GET /v1/accounts/{a}/threads/{t}/messages',
    phase: 'P2',
    implemented: true,
    params: [
      { name: 'user_id', type: 'number', required: true, role: 'user_id' },
      { name: 'message_seq', type: 'number', required: false },
      { name: 'count', type: 'number', required: false, default: 20 },
    ],
  },
  {
    name: 'get_friend_list',
    aliases: [],
    category: '联系人',
    summary: '好友列表',
    readOnly: true,
    support: 'full',
    note: '只返回 relation=friend 的个人',
    upstream: 'GET /v1/accounts/{a}/contacts',
    phase: 'P1',
    implemented: true,
    params: [],
  },
  {
    name: 'get_stranger_info',
    aliases: [],
    category: '联系人',
    summary: '用户资料',
    readOnly: true,
    support: 'full',
    upstream: 'GET /v1/accounts/{a}/contacts/{id}',
    phase: 'P1',
    implemented: true,
    params: [
      { name: 'user_id', type: 'number', required: true, role: 'user_id' },
      { name: 'no_cache', type: 'boolean', required: false },
    ],
  },
  {
    name: 'get_group_list',
    aliases: [],
    category: '群',
    summary: '群列表',
    readOnly: true,
    support: 'full',
    upstream: 'GET /v1/accounts/{a}/groups',
    phase: 'P1',
    implemented: true,
    params: [],
  },
  {
    name: 'get_group_info',
    aliases: [],
    category: '群',
    summary: '群信息',
    readOnly: true,
    support: 'full',
    upstream: 'GET /v1/accounts/{a}/groups/{id}',
    phase: 'P1',
    implemented: true,
    params: [
      { name: 'group_id', type: 'number', required: true, role: 'group_id' },
      { name: 'no_cache', type: 'boolean', required: false },
    ],
  },
  {
    name: 'get_group_member_list',
    aliases: [],
    category: '群',
    summary: '群成员列表',
    readOnly: true,
    support: 'partial',
    note: 'join_time / level / title 不提供；card 为空时回退昵称',
    upstream: 'GET /v1/accounts/{a}/groups/{room}/members',
    phase: 'P1',
    implemented: true,
    params: [{ name: 'group_id', type: 'number', required: true, role: 'group_id' }],
  },
  {
    name: 'get_group_member_info',
    aliases: [],
    category: '群',
    summary: '单个群成员',
    readOnly: true,
    support: 'partial',
    note: 'join_time / level / title 不提供；card 为空时回退昵称',
    upstream: 'GET /v1/accounts/{a}/groups/{id}/members/{username}',
    phase: 'P1',
    implemented: true,
    params: [
      { name: 'group_id', type: 'number', required: true, role: 'group_id' },
      { name: 'user_id', type: 'number', required: true, role: 'member_id' },
      { name: 'no_cache', type: 'boolean', required: false },
    ],
  },
  {
    name: 'get_image',
    aliases: [],
    category: '媒体',
    summary: '取图片链接',
    readOnly: true,
    support: 'full',
    upstream: 'GET /v1/accounts/{a}/messages/{id}/media',
    phase: 'P2',
    implemented: true,
    params: [{ name: 'file', type: 'string', required: true, role: 'image' }],
  },
  {
    name: 'get_record',
    aliases: [],
    category: '媒体',
    summary: '取语音（base64 + 链接）',
    readOnly: true,
    support: 'full',
    upstream: 'POST /v1/accounts/{a}/messages/{id}/media-transfers',
    phase: 'P2',
    implemented: true,
    params: [
      { name: 'file', type: 'string', required: true, role: 'record' },
      { name: 'out_format', type: 'enum', required: false, values: ['mp3', 'wav', 'ogg', 'amr', 'raw'], desc: '默认沿用 media.voice.transcodeFormat' },
    ],
  },
  {
    name: 'get_file',
    aliases: ['get_private_file_url', 'get_group_file_url'],
    category: '媒体',
    summary: '取文件链接（可只给 file_id）',
    readOnly: true,
    support: 'full',
    upstream: 'GET /v1/accounts/{a}/messages/{id}/media',
    phase: 'P2',
    implemented: true,
    params: [{ name: 'file_id', type: 'string', required: true, role: 'file' }],
  },
  {
    name: 'can_send_image',
    aliases: ['can_send_record'],
    category: '媒体',
    summary: '能否发图片 / 语音',
    readOnly: true,
    support: 'full',
    upstream: 'GET /v1/accounts/{a}/capabilities',
    phase: 'P2',
    implemented: true,
    params: [],
  },
  {
    name: 'set_group_name',
    aliases: [],
    category: '群管理',
    summary: '改群名',
    readOnly: false,
    support: 'full',
    note: '需 admin scope 且端点策略开启',
    upstream: 'PATCH /v1/accounts/{a}/groups/{id}',
    phase: 'P3',
    implemented: true,
    params: [
      { name: 'group_id', type: 'number', required: true, role: 'group_id' },
      { name: 'group_name', type: 'string', required: true },
    ],
  },
  {
    name: 'set_group_kick',
    aliases: [],
    category: '群管理',
    summary: '移除群成员',
    readOnly: false,
    destructive: true,
    support: 'full',
    upstream: 'DELETE /v1/accounts/{a}/groups/{room}/members',
    phase: 'P3',
    implemented: true,
    params: [
      { name: 'group_id', type: 'number', required: true, role: 'group_id' },
      { name: 'user_id', type: 'number', required: true, role: 'member_id' },
    ],
  },
  {
    name: 'set_group_leave',
    aliases: [],
    category: '群管理',
    summary: '退群',
    readOnly: false,
    destructive: true,
    support: 'full',
    upstream: 'POST /v1/accounts/{a}/groups/{id}/leave',
    phase: 'P3',
    implemented: true,
    params: [{ name: 'group_id', type: 'number', required: true, role: 'group_id' }],
  },
  {
    name: 'set_group_card',
    aliases: [],
    category: '群管理',
    summary: '改群名片（仅自己）',
    readOnly: false,
    support: 'partial',
    note: 'user_id 不是自己就失败',
    upstream: 'PUT /v1/accounts/{a}/groups/{id}/my-name',
    phase: 'P3',
    implemented: true,
    params: [
      { name: 'group_id', type: 'number', required: true, role: 'group_id' },
      { name: 'user_id', type: 'number', required: true, role: 'member_id' },
      { name: 'card', type: 'string', required: true },
    ],
  },
  {
    name: 'set_friend_add_request',
    aliases: [],
    category: '请求',
    summary: '处理好友申请（仅同意）',
    readOnly: false,
    support: 'partial',
    upstream: 'POST /v1/accounts/{a}/contact-requests/{id}/accept',
    phase: 'P3',
    implemented: true,
    params: [
      { name: 'flag', type: 'string', required: true },
      { name: 'approve', type: 'boolean', required: false, default: true },
    ],
  },
  {
    name: 'wechat_resolve_id',
    aliases: [],
    category: 'SolWind 扩展',
    summary: '数字 ID ↔ wxid / chatroom',
    readOnly: true,
    support: 'ext',
    phase: 'P1',
    implemented: true,
    params: [
      { name: 'kind', type: 'enum', required: true, values: ['user', 'group', 'message'] },
      { name: 'id', type: 'number', required: false, desc: '数字 ID（与 wechat_id 二选一）' },
      { name: 'wechat_id', type: 'string', required: false, desc: '原生 wxid / chatroom（与 id 二选一）' },
    ],
    returns: '{id, wechat_id, kind, name?}',
  },
  {
    name: 'wechat_get_send_status',
    aliases: [],
    category: 'SolWind 扩展',
    summary: '查发送状态',
    readOnly: true,
    support: 'ext',
    upstream: 'GET /v1/accounts/{a}/sends/{id}',
    phase: 'P1',
    implemented: true,
    params: [{ name: 'idempotency_key', type: 'string', required: true, desc: '发送时的幂等键' }],
    returns: '{idempotency_key, state, needs_review, parts[]}',
  },
  {
    name: 'wechat_get_capabilities',
    aliases: [],
    category: 'SolWind 扩展',
    summary: '上游能力与媒体上限',
    readOnly: true,
    support: 'ext',
    upstream: 'GET /v1/accounts/{a}/capabilities',
    phase: 'P2',
    implemented: true,
    params: [],
  },
  {
    name: 'wechat_send_share',
    aliases: [],
    category: 'SolWind 扩展',
    summary: '发链接卡片',
    readOnly: false,
    tracksSend: true,
    support: 'ext',
    upstream: 'POST /v1/accounts/{a}/sends {kind:share}',
    phase: 'P2',
    implemented: true,
    params: [
      { name: 'user_id', type: 'number', required: false, role: 'user_id' },
      { name: 'group_id', type: 'number', required: false, role: 'group_id' },
      { name: 'url', type: 'string', required: true },
      { name: 'title', type: 'string', required: true },
      { name: 'content', type: 'string', required: false },
      { name: 'idempotency_key', type: 'string', required: false },
    ],
  },
];

// Give every supported wire action a canonical name for runtime action logging.
for (const name of ['get_private_file_url', 'get_group_file_url', 'can_send_record']) {
  const base = DEBUG_ACTIONS.find(action => action.aliases.includes(name))!;
  DEBUG_ACTIONS.push({ ...base, name, aliases: [], returns: name.endsWith('_file_url') ? '{url}' : '{yes}' });
}

export class UpstreamCallRecorder {
  private readonly als = new AsyncLocalStorage<UpstreamCall[]>();

  async run<T>(fn: () => Promise<T>): Promise<{ result: T; upstream: UpstreamCall[] }> {
    const calls: UpstreamCall[] = [];
    const result = await this.als.run(calls, fn);
    return { result, upstream: calls };
  }

  record(call: UpstreamCall): void {
    this.als.getStore()?.push(call);
  }
}

const NATIVE_ROUTE_META: Partial<Record<keyof NativePort, { method: string; path: (...args: unknown[]) => string; status: number }>> = {
  status: { method: 'GET', path: () => '/v1/status', status: 200 },
  account: { method: 'GET', path: () => '/v1/accounts/{a}', status: 200 },
  capabilities: { method: 'GET', path: () => '/v1/accounts/{a}/capabilities', status: 200 },
  message: { method: 'GET', path: (id) => `/v1/accounts/{a}/messages/${String(id)}`, status: 200 },
  contacts: { method: 'GET', path: () => '/v1/accounts/{a}/contacts', status: 200 },
  contact: { method: 'GET', path: (id) => `/v1/accounts/{a}/contacts/${String(id)}`, status: 200 },
  groups: { method: 'GET', path: () => '/v1/accounts/{a}/groups', status: 200 },
  group: { method: 'GET', path: (id) => `/v1/accounts/{a}/groups/${String(id)}`, status: 200 },
  members: { method: 'GET', path: (id) => `/v1/accounts/{a}/groups/${String(id)}/members`, status: 200 },
  member: { method: 'GET', path: (gid, u) => `/v1/accounts/{a}/groups/${String(gid)}/members/${String(u)}`, status: 200 },
  threads: { method: 'GET', path: () => '/v1/accounts/{a}/threads', status: 200 },
  history: { method: 'GET', path: (tid) => `/v1/accounts/{a}/threads/${String(tid)}/messages`, status: 200 },
  send: { method: 'POST', path: () => '/v1/accounts/{a}/sends', status: 202 },
  sendStatus: { method: 'GET', path: (id) => `/v1/accounts/{a}/sends/${String(id)}`, status: 200 },
  sendByKey: { method: 'GET', path: () => '/v1/accounts/{a}/sends/by-idempotency-key', status: 200 },
  upload: { method: 'POST', path: () => '/v1/accounts/{a}/uploads', status: 201 },
  media: { method: 'GET', path: (id) => `/v1/accounts/{a}/messages/${String(id)}/media`, status: 200 },
  transfer: { method: 'POST', path: (id) => `/v1/accounts/{a}/messages/${String(id)}/media-transfers`, status: 202 },
  recall: { method: 'POST', path: (id) => `/v1/accounts/{a}/messages/${String(id)}/recall`, status: 202 },
  renameGroup: { method: 'PATCH', path: (id) => `/v1/accounts/{a}/groups/${String(id)}`, status: 202 },
  leaveGroup: { method: 'POST', path: (id) => `/v1/accounts/{a}/groups/${String(id)}/leave`, status: 202 },
  removeGroupMembers: { method: 'DELETE', path: (id) => `/v1/accounts/{a}/groups/${String(id)}/members`, status: 202 },
  setMyGroupName: { method: 'PUT', path: (id) => `/v1/accounts/{a}/groups/${String(id)}/my-name`, status: 202 },
  acceptContactRequest: { method: 'POST', path: (id) => `/v1/accounts/{a}/contact-requests/${String(id)}/accept`, status: 202 },
};

/** Wraps a NativePort so calls occurring inside UpstreamCallRecorder.run() are automatically recorded. */
export function traceNativePort(port: NativePort, recorder: UpstreamCallRecorder): NativePort {
  return new Proxy(port, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      const meta = NATIVE_ROUTE_META[prop as keyof NativePort];
      if (!meta) return value.bind(target);
      return async (...args: unknown[]) => {
        const started = Date.now();
        const lastArg = args.at(-1);
        const key =
          lastArg && typeof lastArg === 'object' && 'Idempotency-Key' in lastArg
            ? String((lastArg as Record<string, unknown>)['Idempotency-Key'])
            : undefined;
        try {
          const out = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          recorder.record({
            method: meta.method,
            path: meta.path(...args),
            status: meta.status,
            ms: Math.max(0, Date.now() - started),
            ...(key ? { key } : {}),
          });
          return out;
        } catch (err) {
          const status =
            err && typeof err === 'object' && 'status' in err && typeof (err as { status: unknown }).status === 'number'
              ? (err as { status: number }).status
              : 502;
          recorder.record({
            method: meta.method,
            path: meta.path(...args),
            status,
            ms: Math.max(0, Date.now() - started),
            ...(key ? { key } : {}),
          });
          throw err;
        }
      };
    },
  });
}
