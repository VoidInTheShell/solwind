import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { NativeClient, NativeError } from './client.ts';
import type * as N from '../contract/native.ts';
const e = encodeURIComponent;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Media callers can use recovery without guessing from HTTP text. No uncertain send is retried. */
export class NativeMediaError extends NativeError {
  failure: N.NativeMediaFailure;
  constructor(failure: N.NativeMediaFailure) {
    super(failure.code, failure.status); this.failure = failure;
  }
}
export class ContractNative implements N.NativePort {
  client: NativeClient;
  mediaBackoffMs: readonly number[];
  constructor(client: NativeClient, options: { mediaBackoffMs?: readonly number[] } = {}) {
    this.client = client; this.mediaBackoffMs = options.mediaBackoffMs ?? [];
  }
  /** Only queue-admission failures authorize retry, with delays supplied by configuration. */
  async mediaRequest<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try { return await work(); }
      catch (error) {
        if (!(error instanceof NativeMediaError) || error.failure.recovery !== 'backoff' || attempt >= this.mediaBackoffMs.length) throw error;
        await delay(this.mediaBackoffMs[attempt]);
      }
    }
  }
  async read<T>(path: string, method = 'GET', body?: unknown, headers?: N.NativeMutationHeaders, binary = false): Promise<T> {
    try {
      const result = await this.client.resource(path, { method, body, headers: headers ? { ...headers } : undefined, binary });
      // Rust omits None here although OpenAPI marks it required.
      if (object(result) && 'destination' in result) {
        result.localMessageId ??= null;
        result.clientId ??= null;
      }
      if (result !== undefined && !binary && !object(result)) throw new NativeError('invalid_response');
      return result as T;
    } catch (error) {
      if (error instanceof NativeError) {
        if (error.status === 503 && error.code === 'media_queue_full')
          throw new NativeMediaError({ status: 503, code: 'media_queue_full', recovery: 'backoff' });
        if (error.status === 410 && ['voice_cancelled', 'media_cancelled', 'message_recalled'].includes(error.code))
          throw new NativeMediaError({ status: 410, code: error.code as 'media_cancelled', recovery: 'stop' });
        if (error.status === 409 && error.code === 'media_job_not_retryable')
          throw new NativeMediaError({ status: 409, code: 'media_job_not_retryable', recovery: 'stop' });
      }
      throw error;
    }
  }
  query(path: string, query: object | undefined) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) if (value != null) params.set(key, String(value));
    return path + (params.size ? '?' + params : '');
  }
  async *events(after: string): AsyncIterable<N.NativeEvent> {
    for await (const event of this.client.watch(after)) yield event as unknown as N.NativeEvent;
  }
  watch(after: string, signal: AbortSignal, connected?: () => void) {
    return this.client.watch(after, signal, connected) as AsyncIterable<unknown> as AsyncIterable<N.NativeEvent>;
  }
  newestCursor() { return this.client.snapshotCursor(); }
  login(request: N.LoginRequest, _headers?: N.NativeMutationHeaders) {
    return this.read<N.NativeOperation>('login-attempts', 'POST', request, { 'Idempotency-Key': randomUUID() });
  }
  async upload(request: N.NativeUploadRequest): Promise<N.OwnedMediaSource> {
    const chunks: Uint8Array[] = [];
    if (request.file instanceof Uint8Array) chunks.push(request.file);
    else for await (const chunk of request.file) chunks.push(chunk);
    const form = new FormData();
    form.set('file', new Blob([Buffer.concat(chunks)], { type: request.contentType }), request.filename);
    return await this.client.resource('uploads', { method: 'POST', form }) as N.OwnedMediaSource;
  }
  /** An already existing account (409) counts as created. */
  async createAccount(request: { id: string; alias?: string | null }): Promise<unknown> {
    try { return await this.read<unknown>('/accounts', 'POST', request); }
    catch (error) { if (error instanceof NativeError && error.status === 409) return undefined; throw error; }
  }
  status(): Promise<N.NativeStatus> { return this.read<N.NativeStatus>(`/status`, 'GET', undefined, undefined, false); }
  async account(): Promise<N.NativeAccount> { const account = await this.read<N.NativeAccount>(``, 'GET', undefined, undefined, false); return { ...account, connection: account.connection === 'online' ? 'connected' : account.connection }; }
  capabilities(): Promise<N.NativeCapabilities> { return this.read<N.NativeCapabilities>(`capabilities`, 'GET', undefined, undefined, false); }
  message(id: string): Promise<N.NativeMessage> { return this.read<N.NativeMessage>(`messages/${e(id)}`, 'GET', undefined, undefined, false); }
  contacts(query?: N.PageQuery): Promise<N.NativeContactPage> { return this.read<N.NativeContactPage>(this.query(`contacts`, query), 'GET', undefined, undefined, false); }
  contact(id: string): Promise<N.NativeContact> { return this.read<N.NativeContact>(`contacts/${e(id)}`, 'GET', undefined, undefined, false); }
  groups(query?: N.PageQuery): Promise<N.NativeGroupPage> { return this.read<N.NativeGroupPage>(this.query(`groups`, query), 'GET', undefined, undefined, false); }
  group(id: string): Promise<N.NativeGroup> { return this.read<N.NativeGroup>(`groups/${e(id)}`, 'GET', undefined, undefined, false); }
  members(id: string, query?: N.PageQuery): Promise<N.NativeGroupMemberPage> { return this.read<N.NativeGroupMemberPage>(this.query(`groups/${e(id)}/members`, query), 'GET', undefined, undefined, false); }
  member(groupId: string, username: string): Promise<N.NativeGroupMemberLookup> { return this.read<N.NativeGroupMemberLookup>(`groups/${e(groupId)}/members/${e(username)}`, 'GET', undefined, undefined, false); }
  threads(query?: N.PageQuery): Promise<N.NativeThreadPage> { return this.read<N.NativeThreadPage>(this.query(`threads`, query), 'GET', undefined, undefined, false); }
  history(threadId: string, query?: N.PageQuery): Promise<N.NativeMessagePage> { return this.read<N.NativeMessagePage>(this.query(`threads/${e(threadId)}/messages`, query), 'GET', undefined, undefined, false); }
  syncContacts(): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`contact-sync`, 'POST', {}, undefined, false); }
  syncGroups(): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`group-sync`, 'POST', {}, undefined, false); }
  ack(consumer: string, request: N.EventAckRequest): Promise<unknown> { return this.read<unknown>(`consumers/${e(consumer)}/ack`, 'POST', request, undefined, false); }
  send(request: N.NativeSendRequest, headers: N.NativeMutationHeaders): Promise<N.NativeSendResponse> { return this.read<N.NativeSendResponse>(`sends`, 'POST', request, headers, false); }
  sendStatus(id: string): Promise<N.NativeSendResponse> { return this.read<N.NativeSendResponse>(`sends/${e(id)}`, 'GET', undefined, undefined, false); }
  sendByKey(key: string): Promise<N.NativeSendResponse> { return this.read<N.NativeSendResponse>(`sends/by-idempotency-key?key=${e(key)}`, 'GET', undefined, undefined, false); }
  cancelSend(id: string): Promise<N.NativeSendResponse> { return this.read<N.NativeSendResponse>(`sends/${e(id)}/cancel`, 'POST', {}, undefined, false); }
  cancelJob(id: string): Promise<N.MediaJob> { return this.read<N.MediaJob>(`jobs/${e(id)}/cancel`, 'POST', {}, undefined, false); }
  retryJob(id: string, request?: { reuseCompletedUpload?: boolean | null }): Promise<N.MediaJob> { return this.read<N.MediaJob>(`jobs/${e(id)}/retry`, 'POST', request, undefined, false); }
  media(messageId: string): Promise<N.NativeMessageMediaResponse> { return this.read<N.NativeMessageMediaResponse>(`messages/${e(messageId)}/media`, 'GET', undefined, undefined, false); }
  transfer(messageId: string, request: N.MediaTransferRequest): Promise<N.MediaJob> { return this.mediaRequest(() => this.read<N.MediaJob>(`messages/${e(messageId)}/media-transfers`, 'POST', request, undefined, false)); }
  content(assetId: string, query?: N.ContentQuery): Promise<Uint8Array> { return this.read<Uint8Array>(this.query(`media/${e(assetId)}/content`, query), 'GET', undefined, undefined, true); }
  job(id: string): Promise<N.MediaJob> { return this.read<N.MediaJob>(`jobs/${e(id)}`, 'GET', undefined, undefined, false); }
  operation(id: string): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`operations/${e(id)}`, 'GET', undefined, undefined, false); }
  recall(id: string, request: N.NativeRecallRequest, headers: N.NativeMutationHeaders): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`messages/${e(id)}/recall`, 'POST', request, headers, false); }
  renameGroup(id: string, request: N.NativeGroupNameRequest, headers: N.NativeMutationHeaders): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`groups/${e(id)}`, 'PATCH', request, headers, false); }
  leaveGroup(id: string, headers: N.NativeMutationHeaders): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`groups/${e(id)}/leave`, 'POST', {}, headers, false); }
  removeGroupMembers(id: string, request: N.NativeGroupMembersRequest, headers: N.NativeMutationHeaders): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`groups/${e(id)}/members`, 'DELETE', request, headers, false); }
  setMyGroupName(id: string, request: N.NativeGroupMyNameRequest, headers: N.NativeMutationHeaders): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`groups/${e(id)}/my-name`, 'PUT', request, headers, false); }
  contactRequests(query?: N.NativeContactRequestQuery): Promise<N.NativeContactRequestPage> { return this.read<N.NativeContactRequestPage>(this.query(`contact-requests`, query), 'GET', undefined, undefined, false); }
  contactRequest(id: string): Promise<N.NativeContactRequest> { return this.read<N.NativeContactRequest>(`contact-requests/${e(id)}`, 'GET', undefined, undefined, false); }
  acceptContactRequest(id: string, request: N.NativeContactRequestAccept, headers: N.NativeMutationHeaders): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`contact-requests/${e(id)}/accept`, 'POST', request, headers, false); }
  loginAttempt(id: string): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`login-attempts/${e(id)}`, 'GET', undefined, undefined, false); }
  loginQr(id: string, query?: N.QrQuery): Promise<Uint8Array> { return this.read<Uint8Array>(this.query(`login-attempts/${e(id)}/qr`, query), 'GET', undefined, undefined, true); }
  cancelLogin(id: string): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`login-attempts/${e(id)}/cancel`, 'POST', {}, undefined, false); }
  connect(): Promise<N.NativeOperation> { return this.read<N.NativeOperation>(`connect`, 'POST', {}, undefined, false); }
  disconnect(): Promise<unknown> { return this.read<unknown>(`auth/disconnect`, 'POST', {}, undefined, false); }
  logoutLocal(): Promise<unknown> { return this.read<unknown>(`auth/logout-local`, 'POST', {}, undefined, false); }
  accountSettings(): Promise<N.AccountSettings> { return this.read<N.AccountSettings>(`settings`, 'GET', undefined, undefined, false); }
  updateAccountSettings(request: N.AccountSettings): Promise<N.AccountSettings> { return this.read<N.AccountSettings>(`settings`, 'PATCH', request, undefined, false); }
}

