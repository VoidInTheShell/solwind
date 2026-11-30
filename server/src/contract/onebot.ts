/** OneBot v11 wire contract. Integers are mapped IDs, native identities stay in `wechat`.
 * Only boundary parsers accept unknown input; these types describe validated requests.
 */
export type OneBotId = number;
export type Echo = unknown;
/** 1500 internal error; 1503 account not ready / busy (transient); 1504 send outcome not
 * confirmed by the deadline (see SendPendingData). The async status / retcode 1 is not used. */
export type Retcode = 0 | 1400 | 1401 | 1402 | 1403 | 1404 | 1500 | 1503 | 1504;
export interface WechatExtension {
  platform: 'wechat';
  user?: string;
  group?: string;
  message_id?: string;
  server_id?: string | null;
  thread_id?: string;
  role_known?: boolean;
  /** get_msg / history: the message was recalled in WeChat. The content is the copy solwind stored
   * at receive time (recall notices friend_recall / group_recall are pushed as before). */
  recalled?: boolean;
  /** Unix seconds of the recall, when known. */
  recalled_at?: number;
  /** Native ID of who recalled it, when known. */
  recalled_by?: string;
  [key: string]: unknown;
}
type Segment<T extends string, D> = { type: T; data: D };
export type TextSegment = Segment<'text', { text: string }>;
export type AtSegment = Segment<'at', { qq: string | OneBotId }>;
export type ReplySegment = Segment<'reply', { id: string | OneBotId }>;
export type ImageSegment = Segment<'image', { file: string; url?: string; type?: string; sub_type?: number; cache?: string; proxy?: string; timeout?: number; image_quality?: 'standard' | 'original' }>;
export type RecordSegment = Segment<'record', { file: string; url?: string; magic?: string; cache?: string; proxy?: string; timeout?: number }>;
export type VideoSegment = Segment<'video', { file: string; url?: string; cover?: string; name?: string; size?: number }>;
export type FileSegment = Segment<'file', { file?: string; file_id?: string; name?: string; size?: number; url?: string }>;
export type ShareSegment = Segment<'share', { url: string; title: string; content?: string; image?: string }>;
export type LocationSegment = Segment<'location', { lat: number; lon: number; title?: string; content?: string }>;
export type ForwardSegment = Segment<'wechat_forward', { summary: string }>;
export type UnsupportedSegment = Segment<'wechat_unsupported', { type: number; app_type?: number | null; summary: string }>;
export type MessageSegment = TextSegment | AtSegment | ReplySegment | ImageSegment | RecordSegment
  | VideoSegment | FileSegment | ShareSegment | LocationSegment | ForwardSegment | UnsupportedSegment;
/** Boundary accepts unknown segment kinds so unsupported_segment=drop can report them. */
export interface UnknownSegment { type: string; data: Record<string, unknown> }
export type OutgoingMessage = string | (MessageSegment | UnknownSegment)[];
export type MessageContent = string | MessageSegment[];
export interface Sender {
  user_id: OneBotId;
  nickname: string;
  sex?: 'male' | 'female' | 'unknown';
  age?: number;
  card?: string;
  area?: string;
  role?: 'owner' | 'admin' | 'member';
  wechat: WechatExtension;
}
export interface EventBase { time: number; self_id: OneBotId; wechat: WechatExtension }
export interface MessageEventBase extends EventBase {
  post_type: 'message' | 'message_sent';
  message_id: OneBotId;
  user_id: OneBotId;
  message: MessageContent;
  raw_message: string;
  font: number;
  sender: Sender;
}
export type MessageEvent = MessageEventBase & (
  | { message_type: 'private'; sub_type: 'friend' | 'other' }
  | { message_type: 'group'; sub_type: 'normal'; group_id: OneBotId; anonymous: null }
);
export type NoticeEvent = EventBase & { post_type: 'notice' } & (
  | { notice_type: 'friend_recall'; user_id: OneBotId; message_id: OneBotId }
  | { notice_type: 'group_recall'; group_id: OneBotId; user_id: OneBotId; operator_id: OneBotId; message_id: OneBotId }
  | { notice_type: 'wechat_system' | 'wechat_official_message'; message_id: OneBotId; message: MessageContent; raw_message: string; user_id?: OneBotId; group_id?: OneBotId }
  // P3: only emit if upstream supplies direct evidence; never infer by member snapshots.
  | { notice_type: 'group_increase' | 'group_decrease'; sub_type: string; group_id: OneBotId; user_id: OneBotId; operator_id: OneBotId }
);
export type RequestEvent = EventBase & {
  post_type: 'request'; request_type: 'friend'; user_id: OneBotId; comment: string; flag: string;
};
export interface OneBotStatus { online: boolean; good: boolean; [key: string]: unknown }
export type MetaEvent = EventBase & { post_type: 'meta_event' } & (
  | { meta_event_type: 'lifecycle'; sub_type: 'connect' | 'enable' | 'disable' }
  | { meta_event_type: 'heartbeat'; status: OneBotStatus; interval: number }
);
export type OneBotEvent = MessageEvent | NoticeEvent | RequestEvent | MetaEvent;
export interface ActionResponse<T = unknown> {
  status: 'ok' | 'failed';
  retcode: Retcode;
  data: T | null;
  message: string;
  /** Stable machine-readable reason including native error code; never raw upstream text. */
  wording: string;
  echo?: Echo;
}
export type EmptyParams = Record<string, never>;
export interface SendParams { message: OutgoingMessage; auto_escape?: boolean; idempotency_key?: string }
export type TargetParams = { message_type?: 'private'; user_id: OneBotId; group_id?: never }
  | { message_type?: 'group'; group_id: OneBotId; user_id?: never };
/** data of a send that returns 1504 at sendTimeoutMs. `message` explains in plain words:
 * state "inflight" = upstream is still processing (query wechat_get_send_status, do not resend);
 * state "needs_review" = outcome unknown, awaiting read-only reconciliation. Never resent. */
export interface SendPendingData {
  message_id: null;
  idempotency_key: string;
  state: 'inflight' | 'needs_review';
  wechat_message_ids: OneBotId[];
}
export interface SendResult {
  message_id: OneBotId;
  wechat_message_ids: OneBotId[];
  /** Types of ignored segments, only when endpoint policy requested drop. */
  dropped_segments?: string[];
}
export interface FriendInfo { user_id: OneBotId; nickname: string; remark: string; wechat: WechatExtension }
export interface GroupInfo { group_id: OneBotId; group_name: string; member_count?: number; wechat: WechatExtension }
export interface GroupMemberInfo {
  group_id: OneBotId; user_id: OneBotId; nickname: string; card: string;
  role: 'owner' | 'admin' | 'member'; wechat: WechatExtension;
}
export interface MessageInfo {
  time: number; message_type: 'private' | 'group'; message_id: OneBotId; real_id?: string;
  sender: Sender; message: MessageContent; raw_message: string; group_id?: OneBotId; wechat: WechatExtension;
}
export interface MediaResult { file: string; url: string; file_size?: number; file_name?: string }
export interface RecordResult extends MediaResult { base64: string }
export interface SendStatusResult {
  idempotency_key: string;
  state: string;
  needs_review: boolean;
  parts: { key: string; state: string; native_send_id?: string; job_id?: string; message_id?: OneBotId; error_code?: string; progress?: number }[];
}
export interface CapabilityResult {
  platform: 'wechat'; actions: ActionName[]; segments: string[]; unsupported_actions: string[];
  media: { image: boolean; record: boolean; video: boolean; file: boolean; upload_max_bytes: number; send_max_bytes: Record<string, number> };
}
/** All designed actions, including deliberate 1404 refusals. Empty mutation results are null.
 * Acceptance means WeChat accepted the send; it never asserts recipient delivery.
 */
export interface ActionMap {
  get_login_info: { params: EmptyParams; result: { user_id: OneBotId; nickname: string; wechat?: WechatExtension } };
  get_status: { params: EmptyParams; result: OneBotStatus };
  get_version_info: { params: EmptyParams; result: { app_name: string; app_version: string; protocol_version: 'v11'; platform: 'wechat' } };
  send_private_msg: { params: SendParams & { user_id: OneBotId }; result: SendResult };
  send_group_msg: { params: SendParams & { group_id: OneBotId }; result: SendResult };
  send_msg: { params: SendParams & TargetParams; result: SendResult };
  get_msg: { params: { message_id: OneBotId }; result: MessageInfo };
  get_friend_list: { params: EmptyParams; result: FriendInfo[] };
  get_stranger_info: { params: { user_id: OneBotId; no_cache?: boolean }; result: FriendInfo };
  get_group_list: { params: EmptyParams; result: GroupInfo[] };
  get_group_info: { params: { group_id: OneBotId; no_cache?: boolean }; result: GroupInfo };
  get_group_member_list: { params: { group_id: OneBotId }; result: GroupMemberInfo[] };
  get_group_member_info: { params: { group_id: OneBotId; user_id: OneBotId; no_cache?: boolean }; result: GroupMemberInfo };
  delete_msg: { params: { message_id: OneBotId }; result: null };
  get_image: { params: { file: string }; result: MediaResult };
  get_record: { params: { file: string; /** default: media.voice.transcodeFormat */ out_format?: 'mp3' | 'wav' | 'ogg' | 'amr' | 'raw' }; result: RecordResult };
  get_file: { params: { file_id: string }; result: MediaResult };
  get_group_file_url: { params: { file_id: string; group_id?: OneBotId; busid?: number }; result: { url: string } };
  get_private_file_url: { params: { file_id: string; user_id?: OneBotId }; result: { url: string } };
  can_send_image: { params: EmptyParams; result: { yes: boolean } };
  can_send_record: { params: EmptyParams; result: { yes: boolean } };
  set_group_name: { params: { group_id: OneBotId; group_name: string }; result: null };
  /** Only leave, not dissolve. is_dismiss=true has no native equivalent. */
  set_group_leave: { params: { group_id: OneBotId; is_dismiss?: boolean }; result: null };
  /** Only remove; the native API has no persistent reject-rejoin option. */
  set_group_kick: { params: { group_id: OneBotId; user_id: OneBotId; reject_add_request?: boolean }; result: null };
  /** user_id must identify self; the gateway cannot edit another member's card. */
  set_group_card: { params: { group_id: OneBotId; user_id?: OneBotId; card?: string }; result: null };
  /** Only approve=true. Retrieve expectedVersion internally from the inspected native request. */
  set_friend_add_request: { params: { flag: string; approve?: boolean; remark?: string }; result: null };
  get_group_msg_history: { params: { group_id: OneBotId; message_seq?: number; count?: number }; result: { messages: MessageInfo[] } };
  get_friend_msg_history: { params: { user_id: OneBotId; message_seq?: number; count?: number }; result: { messages: MessageInfo[] } };
  wechat_resolve_id: { params: { kind: 'user' | 'group' | 'message' } & ({ id: OneBotId; wechat_id?: never } | { wechat_id: string; id?: never }); result: { id: OneBotId; wechat_id: string; kind: 'user' | 'group' | 'message'; name?: string } };
  wechat_get_send_status: { params: { idempotency_key: string }; result: SendStatusResult };
  wechat_get_capabilities: { params: EmptyParams; result: CapabilityResult };
  wechat_send_share: { params: TargetParams & ShareSegment['data'] & { idempotency_key?: string }; result: SendResult };
  set_group_ban: { params: { group_id: OneBotId; user_id: OneBotId; duration?: number }; result: never };
  set_group_whole_ban: { params: { group_id: OneBotId; enable?: boolean }; result: never };
  set_group_admin: { params: { group_id: OneBotId; user_id: OneBotId; enable?: boolean }; result: never };
  send_group_forward_msg: { params: { group_id: OneBotId; messages: unknown[] }; result: never };
  send_private_forward_msg: { params: { user_id: OneBotId; messages: unknown[] }; result: never };
  send_poke: { params: { user_id: OneBotId; group_id?: OneBotId }; result: never };
}
export type ActionName = keyof ActionMap;
export type ActionRequest<A extends ActionName = ActionName> = A extends ActionName
  ? { action: A; params: ActionMap[A]['params']; echo?: Echo } : never;
export type ActionResult<A extends ActionName> = ActionResponse<ActionMap[A]['result']>;
/** Unknown actions remain parseable at the boundary and receive 1404. */
export interface WireActionRequest { action: string; params?: unknown; echo?: Echo }
export interface UncertainSendData { idempotency_key: string; needs_review: true; wechat_message_ids?: OneBotId[] }
