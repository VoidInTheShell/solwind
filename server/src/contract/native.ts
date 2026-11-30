/** agent-wechat v3.2.1 (80704492), interfaces/http/openapi.json + routes.txt.
 * Mechanical schema projection: property spelling, requiredness and nullability follow OpenAPI.
 * Descriptive string states remain open strings. Unknown fields/kinds are ignored, not rejected.
 * Native IDs, cursors and serverId are strings; byte counts and timestamps retain upstream types.
 * asyncapi.json describes calls sockets only (out of scope), not account SSE event payloads.
 */
export type NativeId = string;

/** GET /accounts/{a} and /capabilities are untyped in OpenAPI. This is the subset
 * used here, verified in wechat-core/src/runtime.rs and wechat-api/src/actions.rs at v3.2.1.
 */
export interface NativeAccount {
  id: string;
  ownUsername: string | null;
  alias: string | null;
  authenticated: boolean;
  connection: string;
  autoConnect: boolean;
  /** False while the initial contact/group sync after login is still running. */
  contactSyncReady?: boolean;
}
export interface NativeCapabilities {
  nativeRuntime: boolean;
  officialBinaryRequired: boolean;
  textMentions: boolean;
  inlineTextMentions: boolean;
  quotedTextSend: boolean;
  quotedTextSendScopes: string[];
  mediaUploadMaxBytes: number;
  mediaSendMaxBytes: Record<string, number>;
  mediaKinds: string[];
  downloadQualities: string[];
  groupMutations: string[];
  [key: string]: unknown;
}
/** SSE payloads are deliberately a subset; only the envelope is declared in OpenAPI.
 * Treat event IDs as hints and read the resource, including after message.updated.
 * Non-live origins and unknown enum values are not errors. Updated streaming voice
 * refreshes bytes, never emits a second OneBot message.
 */
export interface NativeEventDataMap {
  'message.committed': { messageId: string; threadId: string; origin: string; direction: string };
  'message.updated': { messageId: string; threadId: string; origin?: string; direction?: string };
  'message.recalled': { messageId?: string; threadId: string; serverId: string; observedAt: string; origin: string; recalledAt?: string; [key: string]: unknown };
  'thread.updated': { threadId?: string; [key: string]: unknown };
  'group.updated': { groupId?: string; [key: string]: unknown };
  'contact.updated': { contactId?: string; [key: string]: unknown };
  // Media send.updated payloads are MediaJob-shaped and use id/jobId, not sendId.
  'send.updated': { id: string; state: string; jobId?: string; [key: string]: unknown };
  'job.updated': { id: string; jobId: string; state: string; phase: string; completedBytes?: number | null; totalBytes?: number | null; [key: string]: unknown };
  'media.ready': { assetId: string; jobId: string | null; accountId: string };
  'operation.updated': { id: string; kind: string; state: string; [key: string]: unknown };
  'account.connection': { state: string; source?: string; serviceCode?: number | null; authentication?: string; [key: string]: unknown };
  'account.updated': { accountId?: string; authentication?: string; [key: string]: unknown };
  /** v3.2.1 contact_requests.rs: emitted on remote sync, contact-sync attention changes and mutations.
   * Read contact-requests/{id} for the current version; list on startup to reconcile. */
  'friend_request.updated': { requestId: string; source?: string; [key: string]: unknown };
}
export type NativeEventKind = keyof NativeEventDataMap;
export type KnownNativeEvent<K extends NativeEventKind = NativeEventKind> = K extends NativeEventKind
  ? Omit<NativeEvent, 'kind' | 'data'> & { kind: K; data: NativeEventDataMap[K] } : never;
/** Receive as NativeEvent (unknown data); narrow once at the native boundary. Unknown kinds skip. */
export type NativeSendRequest = NativeTextSendRequest | ShareSendRequest | MediaSendRequest;
export type NativeSendResponse = NativeSendIntent | MediaJob;
/** POST /uploads is multipart/form-data: one field named file, with filename and MIME type. */
export interface NativeUploadRequest { file: Uint8Array | AsyncIterable<Uint8Array>; filename: string; contentType: string }
export type NativeUploadResponse = OwnedMediaSource;
/** Actual untyped handler returns an object, not a bare array (media.rs::assets). */
export interface NativeMessageMediaResponse { items: MediaAsset[] }
export interface NativeMutationHeaders { 'Idempotency-Key': string }
export type NativeErrorCode = 'media_queue_full' | 'voice_cancelled' | 'media_cancelled'
  | 'media_job_not_retryable' | 'event_cursor_expired' | 'message_recalled'
  | 'operation_expired' | 'operation_in_progress' | 'idempotency_conflict'
  | 'invalid_request' | 'operation_failed' | (string & {});
/** HTTP status is transport metadata, not a field added to ApiError's JSON body. */
export interface NativeHttpFailure { status: number; body: ApiError }
export type NativeMediaFailure =
  | { status: 503; code: 'media_queue_full'; recovery: 'backoff' }
  | { status: 410; code: 'voice_cancelled' | 'media_cancelled' | 'message_recalled'; recovery: 'stop' }
  | { status: 409; code: 'media_job_not_retryable'; recovery: 'stop' };
/** Cross-line port: A implements HTTP/resource access; B and C depend on this surface.
 * Each path is relative to /v1/accounts/{accountId}; no owner-token bypass.
 */
export interface NativePort {
  status(): Promise<NativeStatus>;
  /** Root route POST /v1/accounts (admin scope; managed mode only). The id is explicit, so a repeat
   * after an uncertain result is harmless: an existing account is success, read it back with account(). */
  createAccount(request: { id: string; alias?: string | null }): Promise<unknown>;
  account(): Promise<NativeAccount>;
  capabilities(): Promise<NativeCapabilities>;
  message(id: string): Promise<NativeMessage>;
  contacts(query?: PageQuery): Promise<NativeContactPage>;
  contact(id: string): Promise<NativeContact>;
  groups(query?: PageQuery): Promise<NativeGroupPage>;
  group(id: string): Promise<NativeGroup>;
  members(id: string, query?: PageQuery): Promise<NativeGroupMemberPage>;
  member(groupId: string, username: string): Promise<NativeGroupMemberLookup>;
  threads(query?: PageQuery): Promise<NativeThreadPage>;
  history(threadId: string, query?: PageQuery): Promise<NativeMessagePage>;
  /** POST contact-sync / group-sync; poll the returned operation. */
  syncContacts(): Promise<NativeOperation>;
  syncGroups(): Promise<NativeOperation>;
  events(after: string): AsyncIterable<NativeEvent>;
  ack(consumer: string, request: EventAckRequest): Promise<unknown>;
  send(request: NativeSendRequest, headers: NativeMutationHeaders): Promise<NativeSendResponse>;
  sendStatus(id: string): Promise<NativeSendResponse>;
  sendByKey(key: string): Promise<NativeSendResponse>;
  /** Only before the send went out; a later cancel returns the upstream error unchanged. */
  cancelSend(id: string): Promise<NativeSendResponse>;
  cancelJob(id: string): Promise<MediaJob>;
  retryJob(id: string, request?: { reuseCompletedUpload?: boolean | null }): Promise<MediaJob>;
  upload(request: NativeUploadRequest): Promise<OwnedMediaSource>;
  media(messageId: string): Promise<NativeMessageMediaResponse>;
  transfer(messageId: string, request: MediaTransferRequest): Promise<MediaJob>;
  content(assetId: string, query?: ContentQuery): Promise<Uint8Array>;
  job(id: string): Promise<MediaJob>;
  operation(id: string): Promise<NativeOperation>;
  recall(id: string, request: NativeRecallRequest, headers: NativeMutationHeaders): Promise<NativeOperation>;
  renameGroup(id: string, request: NativeGroupNameRequest, headers: NativeMutationHeaders): Promise<NativeOperation>;
  leaveGroup(id: string, headers: NativeMutationHeaders): Promise<NativeOperation>;
  removeGroupMembers(id: string, request: NativeGroupMembersRequest, headers: NativeMutationHeaders): Promise<NativeOperation>;
  setMyGroupName(id: string, request: NativeGroupMyNameRequest, headers: NativeMutationHeaders): Promise<NativeOperation>;
  contactRequests(query?: NativeContactRequestQuery): Promise<NativeContactRequestPage>;
  contactRequest(id: string): Promise<NativeContactRequest>;
  acceptContactRequest(id: string, request: NativeContactRequestAccept, headers: NativeMutationHeaders): Promise<NativeOperation>;
  login(request: LoginRequest, headers?: NativeMutationHeaders): Promise<NativeOperation>;
  loginAttempt(id: string): Promise<NativeOperation>;
  loginQr(id: string, query?: QrQuery): Promise<Uint8Array>;
  cancelLogin(id: string): Promise<NativeOperation>;
  connect(): Promise<NativeOperation>;
  disconnect(): Promise<unknown>;
  logoutLocal(): Promise<unknown>;
  accountSettings(): Promise<AccountSettings>;
  updateAccountSettings(request: AccountSettings): Promise<AccountSettings>;
}
/** Method/path inventory for A/B/C. HTTP errors use ApiError; successful mutations
 * returning NativeOperation/MediaJob are 202, uploads 201, reads 200.
 * Braced parameters are opaque encoded strings; these are upstream paths, not panel API.
 */
export interface NativeRoute<Q, B, R> { query: Q; body: B; response: R; error: ApiError }
type NoParams = Record<string, never>;
export interface NativeRoutes {
  'GET /v1/status': NativeRoute<NoParams, never, NativeStatus>;
  'POST /v1/accounts': NativeRoute<NoParams, { id?: string | null; alias?: string | null }, unknown>;
  'GET /v1/accounts/{a}': NativeRoute<NoParams, never, NativeAccount>;
  'GET /v1/accounts/{a}/capabilities': NativeRoute<NoParams, never, NativeCapabilities>;
  'GET /v1/accounts/{a}/events/stream': NativeRoute<EventQuery, never, NativeEvent>;
  'POST /v1/accounts/{a}/consumers/{consumer}/ack': NativeRoute<NoParams, EventAckRequest, unknown>;
  'GET /v1/accounts/{a}/messages/{id}': NativeRoute<NoParams, never, NativeMessage>;
  'GET /v1/accounts/{a}/contacts': NativeRoute<PageQuery, never, NativeContactPage>;
  'GET /v1/accounts/{a}/contacts/{id}': NativeRoute<NoParams, never, NativeContact>;
  'GET /v1/accounts/{a}/groups': NativeRoute<PageQuery, never, NativeGroupPage>;
  'GET /v1/accounts/{a}/groups/{id}': NativeRoute<NoParams, never, NativeGroup>;
  'GET /v1/accounts/{a}/groups/{room}/members': NativeRoute<PageQuery, never, NativeGroupMemberPage>;
  'GET /v1/accounts/{a}/groups/{id}/members/{username}': NativeRoute<NoParams, never, NativeGroupMemberLookup>;
  'GET /v1/accounts/{a}/threads': NativeRoute<PageQuery, never, NativeThreadPage>;
  'GET /v1/accounts/{a}/threads/{thread}/messages': NativeRoute<PageQuery, never, NativeMessagePage>;
  'POST /v1/accounts/{a}/sends': NativeRoute<NoParams, NativeSendRequest, NativeSendResponse>;
  'GET /v1/accounts/{a}/sends/{id}': NativeRoute<NoParams, never, NativeSendResponse>;
  'GET /v1/accounts/{a}/sends/by-idempotency-key': NativeRoute<SendKeyQuery, never, NativeSendResponse>;
  'POST /v1/accounts/{a}/uploads': NativeRoute<NoParams, NativeUploadRequest, OwnedMediaSource>;
  'GET /v1/accounts/{a}/messages/{id}/media': NativeRoute<NoParams, never, NativeMessageMediaResponse>;
  'POST /v1/accounts/{a}/messages/{id}/media-transfers': NativeRoute<NoParams, MediaTransferRequest, MediaJob>;
  'GET /v1/accounts/{a}/media/{id}/content': NativeRoute<ContentQuery, never, Uint8Array>;
  'GET /v1/accounts/{a}/jobs/{id}': NativeRoute<NoParams, never, MediaJob>;
  'GET /v1/accounts/{a}/operations/{id}': NativeRoute<NoParams, never, NativeOperation>;
  'POST /v1/accounts/{a}/messages/{id}/recall': NativeRoute<NoParams, NativeRecallRequest, NativeOperation>;
  'PATCH /v1/accounts/{a}/groups/{id}': NativeRoute<NoParams, NativeGroupNameRequest, NativeOperation>;
  'POST /v1/accounts/{a}/groups/{id}/leave': NativeRoute<NoParams, NoParams, NativeOperation>;
  'DELETE /v1/accounts/{a}/groups/{room}/members': NativeRoute<NoParams, NativeGroupMembersRequest, NativeOperation>;
  'PUT /v1/accounts/{a}/groups/{id}/my-name': NativeRoute<NoParams, NativeGroupMyNameRequest, NativeOperation>;
  'GET /v1/accounts/{a}/contact-requests': NativeRoute<NativeContactRequestQuery, never, NativeContactRequestPage>;
  'POST /v1/accounts/{a}/contact-sync': NativeRoute<NoParams, NoParams, NativeOperation>;
  'POST /v1/accounts/{a}/group-sync': NativeRoute<NoParams, NoParams, NativeOperation>;
  'POST /v1/accounts/{a}/sends/{id}/cancel': NativeRoute<NoParams, NoParams, NativeSendResponse>;
  'POST /v1/accounts/{a}/jobs/{id}/cancel': NativeRoute<NoParams, NoParams, MediaJob>;
  'POST /v1/accounts/{a}/jobs/{id}/retry': NativeRoute<NoParams, { reuseCompletedUpload?: boolean | null }, MediaJob>;
  'GET /v1/accounts/{a}/contact-requests/{id}': NativeRoute<NoParams, never, NativeContactRequest>;
  'POST /v1/accounts/{a}/contact-requests/{id}/accept': NativeRoute<NoParams, NativeContactRequestAccept, NativeOperation>;
  'POST /v1/accounts/{a}/login-attempts': NativeRoute<NoParams, LoginRequest, NativeOperation>;
  'GET /v1/accounts/{a}/login-attempts/{id}': NativeRoute<NoParams, never, NativeOperation>;
  'GET /v1/accounts/{a}/login-attempts/{id}/qr': NativeRoute<QrQuery, never, Uint8Array>;
  'POST /v1/accounts/{a}/login-attempts/{id}/cancel': NativeRoute<NoParams, NoParams, NativeOperation>;
  'POST /v1/accounts/{a}/connect': NativeRoute<NoParams, NoParams, NativeOperation>;
  'POST /v1/accounts/{a}/auth/disconnect': NativeRoute<NoParams, NoParams, unknown>;
  'POST /v1/accounts/{a}/auth/logout-local': NativeRoute<NoParams, NoParams, unknown>;
  'GET /v1/accounts/{a}/settings': NativeRoute<NoParams, never, AccountSettings>;
  'PATCH /v1/accounts/{a}/settings': NativeRoute<NoParams, AccountSettings, AccountSettings>;
}

/** Hub policy; this is never written into an official WeChat profile. */
export type AccountSettings = {
  "autoDownloadMaxBytes": number;
};

/** The body of every failed request. */
export type ApiError = {
  "error": {
  "code": string;
};
};

/** Options for fetching media bytes. */
export type ContentQuery = {
  "representation"?: ContentRepresentation;
};

/** Which bytes of a media asset to return. */
export type ContentRepresentation = "original" | "preview";

/** Request to record how far a consumer has read the events. */
export type EventAckRequest = {
  "cursor": string;
};

/** Options for reading the event log or stream. */
export type EventQuery = {
  "after"?: string | null;
  "limit"?: number | null;
  "newest"?: boolean;
};

/** Which image copies are offered: standard and thumbnail previews, optionally with a
full-resolution original. */
export type ImageSendQuality = "standard" | "original";

/** Details of a shared link, article, music or video card, or a Channels post. */
export type LinkCard = {
  "description": string | null;
  "durationSeconds"?: number | null;
  "sourceName": string | null;
  "title": string | null;
  "url": string | null;
};

/** A static location pin. No map service is contacted and the coordinates are not converted. */
export type LocationCard = {
  "address": string | null;
  "coordinateSystem": LocationCoordinateSystem;
  "latitude": number;
  "longitude": number;
  "mapType": string | null;
  "name": string | null;
  "poiId": string | null;
  "scale": number | null;
};

/** Coordinate system of a location pin's latitude and longitude. */
export type LocationCoordinateSystem = "unknown";

/** Options for signing an account in. Every field is optional. */
export type LoginRequest = {
  "allowQr"?: boolean;
  "computerName"?: string;
  "forceQr"?: boolean;
  "qrRefresh"?: QrRefresh;
  "strategy"?: LoginStrategy;
  "timeoutSeconds"?: number;
};

/** How to sign in. */
export type LoginStrategy = "auto" | "saved-device" | "qr";

/** One copy of a message's attachment, and whether its bytes have been downloaded and checked. */
export type MediaAsset = {
  "accountId": string;
  "actualVariant": MediaVariant | null;
  "advertisedByteLength"?: number | null;
  "animationFrames": number | null;
  "autoDownloadAllowed"?: boolean | null;
  "byteLength": number | null;
  "contentType": string | null;
  "contentUrl": string | null;
  "expiresAt": number | null;
  "filename": string | null;
  "id": string;
  "jobId": string | null;
  "kind": MediaKind;
  "messageId": string | null;
  "officialWriteback": string;
  "preview"?: MediaImagePreview | null;
  "reason": string | null;
  "retryable": boolean;
  "sha256": string | null;
  "state": string;
  "variant": MediaVariant;
};

/** A separately hashed still image. Its bytes never replace the source asset. */
export type MediaImagePreview = {
  "byteLength": number;
  "contentType": string;
  "contentUrl": string;
  "filename": string;
  "sha256": string;
  "sourceSha256": string;
};

/** A background media or sticker operation, with its progress and outcome. */
export type MediaJob = {
  "accountId": string;
  "assetId": string | null;
  "attempts": number;
  "cancelRequested": boolean;
  "completedBytes": number;
  "createdAt": string;
  "id": string;
  "kind": string;
  "phase": string;
  "reason": string | null;
  "result": unknown;
  "retryable": boolean;
  "serverMessageId": string | null;
  "sourceId": string | null;
  "state": string;
  "threadId": string | null;
  "totalBytes": number | null;
  "updatedAt": string;
};

/** The kind of an attachment. */
export type MediaKind = "image" | "file" | "video" | "voice" | "sticker";

/** Options for fetching a saved image. */
export type MediaQuery = {
  "quality"?: string | null;
};

/** Request to send an uploaded file, image, video or voice note. Upload the bytes first, then send
with the returned source ID. */
export type MediaSendRequest = {
  "durationMs"?: number | null;
  "imageQuality"?: ImageSendQuality | null;
  "kind": MediaKind;
  "playSeconds"?: number | null;
  "sourceId": string;
  "standardSourceId"?: string | null;
  "threadId": string;
  "thumbnailSourceId"?: string | null;
  "videoQuality"?: VideoSendQuality | null;
};

/** Request to download an attachment of a message. */
export type MediaTransferRequest = {
  "assetId"?: string | null;
  "messageId": string;
  "quality"?: MediaVariant;
};

/** Which copy of an attachment, or which quality to request. For a request, `best` picks the best
copy available. */
export type MediaVariant = "best" | "thumbnail" | "standard" | "original" | "normal" | "encoded";

/** A contact saved in the account's profile. */
export type NativeContact = {
  "alias": string | null;
  "classification"?: PeerClassification | null;
  "displayName": string | null;
  "id": string;
  "nickname": string | null;
  "privacy"?: NativeContactPrivacySettings | null;
  "privacyPending"?: boolean | null;
  "privacyUnavailable"?: string | null;
  "privacyVersion"?: string | null;
  "relation": string;
  "remark": string | null;
  "remarkPending"?: boolean | null;
  "username": string;
};

/** One page of a list. `items` holds the resources, `nextCursor` continues the list, and the other
fields describe the saved data the list was read from. */
export type NativeContactPage = {
  "asOfEventCursor": string | null;
  "coverage": unknown;
  "items": (NativePageItemOfNativeContact)[];
  "nextCursor": string | null;
  "sourceGeneration": string;
};

/** Relationship privacy selected by the account owner. */
export type NativeContactPrivacySettings = {
  "chatsOnly": boolean;
  "hideMyPosts": boolean;
  "hideTheirPosts": boolean;
};

/** One per-peer canonical request conversation with a current action/version. */
export type NativeContactRequest = {
  "actionable": boolean;
  "attention": boolean;
  "direction": string;
  "displayName": string;
  "history": (NativeContactRequestMessage)[];
  "id": string;
  "isContact": boolean;
  "message": string;
  "peerId": string;
  "state": string;
  "updatedAt": number;
  "version": string;
};

/** Accept the inspected request with optional initial relationship privacy. */
export type NativeContactRequestAccept = {
  "expectedVersion": string;
  "privacy"?: NativeContactPrivacySettings | null;
};

/** One saved verification-history entry without protocol tickets or XML. */
export type NativeContactRequestMessage = {
  "createdAt": number;
  "direction": string;
  "message": string;
  "serverId": string;
};

/** Request-list filters. Both directions are included when omitted. */
/** Page shape as other NativePage resources; items are read with the same minimal subset. */
export type NativeContactRequestPage = {
  "items": NativeContactRequest[];
  "nextCursor": string | null;
};
export type NativeContactRequestQuery = {
  "actionable"?: boolean | null;
  "cursor"?: string | null;
  "direction"?: string | null;
  "limit"?: number | null;
  "search"?: string | null;
};

/** An entry in the account's event log, which keeps only about the most recent 10,000 events. */
export type NativeEvent = {
  "createdAt": string;
  "cursor": string;
  "data": unknown;
  "kind": string;
};

/** A group chat saved in the account's profile. */
export type NativeGroup = {
  "administratorIds": (string)[] | null;
  "announcement": string | null;
  "canMentionAll": boolean | null;
  "classification"?: PeerClassification | null;
  "displayName": string | null;
  "id": string;
  "isInGroup": boolean | null;
  "minimized": boolean | null;
  "muted": boolean | null;
  "myDisplayName": string | null;
  "name": string | null;
  "ownerId": string | null;
  "remark": string | null;
  "roomId": string;
};

/** A member of a group, as saved in the account's profile. */
export type NativeGroupMember = {
  "alias": string | null;
  "classification"?: PeerClassification | null;
  "displayName": string | null;
  "id": string;
  "mentionName"?: string | null;
  "nickname": string | null;
  "roomDisplayName": string | null;
  "username": string;
};

/** Result of looking up one person in a group's saved member list. */
export type NativeGroupMemberLookup = {
  "coverage": string;
  "groupId": string;
  "member": NativeGroupMember | null;
  "state": string;
  "username": string;
};

/** One page of a list. `items` holds the resources, `nextCursor` continues the list, and the other
fields describe the saved data the list was read from. */
export type NativeGroupMemberPage = {
  "asOfEventCursor": string | null;
  "coverage": unknown;
  "items": (NativePageItemOfNativeGroupMember)[];
  "nextCursor": string | null;
  "sourceGeneration": string;
};

/** Members to add to or remove from a group. */
export type NativeGroupMembersRequest = {
  "members": (string)[];
};

/** Request to change this account's display name in a group. */
export type NativeGroupMyNameRequest = {
  "displayName": string;
};

/** Request to rename a group. */
export type NativeGroupNameRequest = {
  "name": string;
};

/** One page of a list. `items` holds the resources, `nextCursor` continues the list, and the other
fields describe the saved data the list was read from. */
export type NativeGroupPage = {
  "asOfEventCursor": string | null;
  "coverage": unknown;
  "items": (NativePageItemOfNativeGroup)[];
  "nextCursor": string | null;
  "sourceGeneration": string;
};

/** Which daemon is running and what it supports. */
export type NativeIdentity = {
  "apiVersion": number;
  "backend": string;
  "capabilities": (string)[];
  "product": string;
  "target": string | null;
  "version": string;
};

/** Who a message mentions, read from the mention list saved with the message. */
export type NativeMentions = {
  "all": boolean | null;
  "self": boolean | null;
  "source": string | null;
  "state": string;
  "userIds": (string)[];
};

/** A saved message as read from the account's profile. It carries only readable fields and never
raw message XML. */
export type NativeMessage = {
  "accountId": string;
  "appMessageType": number | null;
  "body": string | null;
  "createdAt": string | null;
  "direction": string | null;
  "id": string;
  "link": LinkCard | null;
  "location"?: LocationCard | null;
  "media": (unknown)[];
  "mentions": NativeMentions;
  "quote": NativeQuoteReference | null;
  "recall"?: NativeRecallInfo | null;
  "senderId": string | null;
  "serverId": string | null;
  "threadId": string;
  "type": number;
  "version": string;
};

/** One page of a list. `items` holds the resources, `nextCursor` continues the list, and the other
fields describe the saved data the list was read from. */
export type NativeMessagePage = {
  "asOfEventCursor": string | null;
  "coverage": unknown;
  "items": (NativePageItemOfNativeMessage)[];
  "nextCursor": string | null;
  "sourceGeneration": string;
};

/** A background operation such as signing in or out, refreshing contacts or changing a group. Poll
it by ID until it finishes. */
export type NativeOperation = {
  "accountId": string;
  "createdAt": string;
  "id": string;
  "kind": string;
  "result": unknown;
  "state": string;
  "updatedAt": string;
};

/** One entry on a page: the resource itself, or a tombstone when the resource has been removed
since the list was first read. */
export type NativePageItemOfNativeContact = NativeContact | NativeTombstone;

/** One entry on a page: the resource itself, or a tombstone when the resource has been removed
since the list was first read. */
export type NativePageItemOfNativeGroup = NativeGroup | NativeTombstone;

/** One entry on a page: the resource itself, or a tombstone when the resource has been removed
since the list was first read. */
export type NativePageItemOfNativeGroupMember = NativeGroupMember | NativeTombstone;

/** One entry on a page: the resource itself, or a tombstone when the resource has been removed
since the list was first read. */
export type NativePageItemOfNativeMessage = NativeMessage | NativeTombstone;

/** One entry on a page: the resource itself, or a tombstone when the resource has been removed
since the list was first read. */
export type NativePageItemOfNativeThread = NativeThread | NativeTombstone;

/** The message a quote reply refers to. Its content comes only from the excerpt carried inside the
reply, never from a saved copy of the original. */
export type NativeQuoteReference = {
  "appMessageType": number | null;
  "direction": string | null;
  "embeddedImage": boolean | null;
  "embeddedLink"?: LinkCard | null;
  "embeddedSticker"?: boolean | null;
  "embeddedText": string | null;
  "senderId": string | null;
  "senderName"?: string | null;
  "serverId": string;
  "state": string | null;
  "type": number;
};

/** Details of a recalled message. */
export type NativeRecallInfo = {
  "observedAt": string;
  "recalledAt"?: string | null;
  "replacementText"?: string | null;
};

/** Request to recall a message this account sent. */
export type NativeRecallRequest = {
  "serverId": string;
};

/** A text or share-card send and how far it got. Media sends are reported as media jobs instead. */
export type NativeSendIntent = {
  "accountId": string;
  "clientId": string | null;
  "createdAt": string;
  "destination": string;
  "errorCode": string | null;
  "id": string;
  "localMessageId": string | null;
  "serverId": string | null;
  "state": string;
};

/** Identity and state of the running daemon. */
export type NativeStatus = {
  "dataDir": string;
  "ownershipGeneration": string;
  "pid": number;
  "serverId": string;
  "state": string;
  "version": NativeIdentity;
};

/** Request to send a text message, optionally as a quote reply or with mentions. */
export type NativeTextSendRequest = {
  "mentions"?: TextMentions | null;
  "quote"?: QuoteSendReference | null;
  "text": string;
  "threadId": string;
};

/** A chat in the chat list: a direct chat, a group or a built-in chat such as File Transfer.
Summaries come from saved history and are not refreshed from WeChat. */
export type NativeThread = {
  "accountId": string;
  "avatarMembers": (NativeThreadAvatarMember)[] | null;
  "classification"?: PeerClassification | null;
  "displayName": string | null;
  "history": unknown;
  "id": string;
  "kind": string;
  "lastMessage"?: NativeThreadMessage | null;
  "muted": boolean | null;
  "peerId": string;
  "pinned": boolean | null;
  "readStateVersion": string;
  "unreadCount": number | null;
};

/** A group member shown in the group's picture. */
export type NativeThreadAvatarMember = {
  "displayName": string;
  "id": string;
};

/** Preview of the latest message in a chat. */
export type NativeThreadMessage = {
  "createdAt": string | null;
  "direction": string | null;
  "id": string;
  "senderId": string | null;
  "senderName": string | null;
  "text": string;
  "type": number;
};

/** One page of a list. `items` holds the resources, `nextCursor` continues the list, and the other
fields describe the saved data the list was read from. */
export type NativeThreadPage = {
  "asOfEventCursor": string | null;
  "coverage": unknown;
  "items": (NativePageItemOfNativeThread)[];
  "nextCursor": string | null;
  "sourceGeneration": string;
};

/** Stands in for a resource that was in the list when it was first read but is no longer in the
saved profile. It keeps the resource's place in the list. */
export type NativeTombstone = {
  "deleted": boolean;
  "id": string;
  "version": string;
};

/** A file uploaded to the daemon, ready to be sent. */
export type OwnedMediaSource = {
  "byteLength": number;
  "createdAt": string;
  "id": string;
  "mediaType": string;
  "name": string;
  "sha256": string;
};

/** Paging and filter options for list routes. */
export type PageQuery = {
  "cursor"?: string | null;
  "kind"?: string | null;
  "limit"?: number | null;
  "relation"?: string | null;
  "search"?: string | null;
};

/** Reference to an account type for one language, from the saved WeCom application data. The label
of the account type is not included. */
export type PeerApplication = {
  "accountTypeCached": boolean;
  "accountTypeId": string | null;
  "languageId": number;
};

/** Kind of business account, worked out from the numeric `businessType`. */
export type PeerBusinessKind = "official_account" | "service_account" | "enterprise" | "enterprise_child" | "photo_account";

/** What kind of peer this is. It is separate from the chat type and from whether the peer is in your contacts. */
export type PeerCategory = "unknown" | "system" | "group" | "business" | "openim" | "openim_customer_service";

/** What kind of peer this is, worked out from the saved profile each time it is read.
Missing details do not mean the peer is an ordinary person or that you are not subscribed to it. */
export type PeerClassification = {
  "businessKind": PeerBusinessKind | null;
  "businessType": number | null;
  "category": PeerCategory;
  "namespace": PeerNamespace;
  "openIm": PeerOpenIm | null;
};

/** The family of IDs a peer's ID belongs to, worked out from the ID itself. It does not grant any
extra actions. */
export type PeerNamespace = "wechat" | "openim" | "openim_customer_service" | "im_chatroom" | "qy" | "weclaw" | "other";

/** Saved WeCom (OpenIM) details for a peer. */
export type PeerOpenIm = {
  "appId": string | null;
  "applications": (PeerApplication)[];
  "wordingId": string | null;
  "wordings": (PeerWording)[];
};

/** A label in one language. */
export type PeerWording = {
  "languageId": number;
  "text": string;
};

/** Options for fetching a login QR code. */
export type QrQuery = {
  "generation"?: number | null;
};

/** How an expired QR code is replaced. */
export type QrRefresh = {
  "maxRefreshes"?: number;
  "mode"?: QrRefreshMode;
};

/** Whether an expired QR code is replaced automatically. */
export type QrRefreshMode = "auto" | "manual";

/** Identifies the saved message that a text reply quotes. The daemon reads the original itself, so
callers never supply its content. */
export type QuoteSendReference = {
  "messageId": string;
  "serverId": string;
};

/** Options for finding a send by its idempotency key. */
export type SendKeyQuery = {
  "key": string;
};

/** A share card to send: a link with a title, an optional description and an optional thumbnail
address. Nothing is fetched from the linked page. */
export type ShareSendRequest = {
  "description"?: string | null;
  "kind": "share";
  "threadId": string;
  "thumbnailUrl"?: string | null;
  "title": string;
  "url": string;
};

/** UTF-16 offsets into the submitted text, with an exclusive end. */
export type TextMentionPosition = {
  "end": number;
  "index": number;
  "start": number;
};

/** Which group members a text message mentions. Give either `userIds` or `all: true`, not both. */
export type TextMentions = {
  "all"?: boolean;
  "positions"?: (TextMentionPosition)[];
  "userIds"?: (string)[];
};

/** How a video is sent: `normal` sends a prepared playback copy and a thumbnail, and `original`
also includes the unchanged source video. */
export type VideoSendQuality = "normal" | "original";
