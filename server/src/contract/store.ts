import type { KnownNativeEvent, NativeEvent, NativeMessage, NativeContact, NativeGroup, NativeGroupMember } from './native.ts';
import type { OneBotEvent, ActionRequest, ActionResponse } from './onebot.ts';
import type { EndpointConfig } from './config.ts';

export type PeerKind = 'user' | 'group';
export interface IdMapRow { kind: PeerKind; native: string; num: number; first_seen: string }
export interface MessageMapRow {
  account_id: string; native: string; num: number; server_id: string | null;
  /** Nullable only for migrated rows not yet enriched from upstream. */
  thread_id: string | null; first_seen: string; expires_at: string | null;
}
export interface StoreBinding { serverId: string; accountId: string; ownUsername: string }
export interface CursorRow { consumer: string; persisted: string; acked: string; updated_at: string }
export interface OutboxRow {
  id: number; endpoint_id: string; cursor: string; event_index: number; message_num: number | null;
  payload: string; byte_length: number; created_at: string; expires_at: string | null;
  claimed_at: string | null; delivered_at: string | null; outcome: string;
}
export interface SendIntentRow {
  endpoint_id: string; key: string; caller_key: string; part_index: number; upstream_key: string;
  payload_hash: string; payload: string; action: string; thread_id: string; state: string;
  native_send_id: string | null; native_job_id: string | null; message_num: number | null;
  server_id: string | null; error_code: string | null; failure_detail: string | null;
  /** Legacy sends have no timestamps; migration preserves null, never guesses expiry. */
  created_at: string | null; updated_at: string | null; expires_at: string | null;
}
export interface EventPostAttemptRow {
  endpoint_id: string; event_id: number; payload_hash: string; state: string;
  claimed_at: string | null; settled_at: string | null;
}
export interface EndpointLogRow {
  id: number; endpoint_id: string; at: string; kind: string; name: string; summary: string;
  result: string; detail: string | null; ms: number | null; cursor: string | null; send_key: string | null;
}
export interface DeliveryRow {
  endpoint_id: string; account_id: string; message_native: string; cursor: string;
  state: string; reason: string | null; updated_at: string;
}
export interface IdMapExport {
  version: 1;
  binding: StoreBinding;
  /** Sensitive export material: export only through authenticated panel, never log it. */
  hash_salt: string;
  peers: IdMapRow[];
  messages: MessageMapRow[];
}
export interface ImportConflict { kind: PeerKind | 'message'; native: string; existing: number; incoming: number }
export interface InboundDelivery { endpointId: string; event: OneBotEvent; eventIndex: number }
/** One transaction allocates mappings, records every eligible endpoint's outbox/delivery
 * and advances persisted cursor. ACK follows commit. No network await inside transaction.
 */
export interface StorePort {
  bind(binding: StoreBinding): void;
  transaction<T>(work: () => T): T;
  peer(kind: PeerKind, native: string): IdMapRow;
  nativePeer(kind: PeerKind, num: number): IdMapRow | undefined;
  message(accountId: string, native: string, details?: { serverId?: string | null; threadId?: string }): MessageMapRow;
  nativeMessage(num: number): MessageMapRow | undefined;
  cursor(consumer: string): CursorRow;
  acceptEvent(consumer: string, event: NativeEvent, deliveries: InboundDelivery[]): void;
  markAcked(consumer: string, cursor: string): void;
  pending(endpointId: string, limit: number): OutboxRow[];
  settleDelivery(id: number, outcome: string): void;
  beginSend(intent: SendIntentRow): SendIntentRow;
  send(endpointId: string, callerKey: string): SendIntentRow[];
  updateSend(endpointId: string, key: string, patch: Partial<SendIntentRow>): void;
  claimPost(endpointId: string, eventId: number, hash: string): EventPostAttemptRow;
  settlePost(endpointId: string, eventId: number, state: string): void;
  appendEndpointLog(row: Omit<EndpointLogRow, 'id'>): void;
  exportIds(): IdMapExport;
  previewImport(data: IdMapExport): ImportConflict[];
  close(): void;
}
/** Integration seam: A owns intake/ACK; B owns conversion; coordinator wires them.
 * Policy is applied per endpoint before fan-out. Non-live/filtered events still advance
 * the cursor, unknown events skip without error. message.updated never duplicates delivery.
 */
export interface PreparedInbound {
  event: KnownNativeEvent; message?: NativeMessage; contact?: NativeContact;
  group?: NativeGroup; member?: NativeGroupMember;
}
export interface EventConverter {
  /** Fetch once outside the SQLite transaction, then allocate IDs and convert inside it. */
  prepare(event: KnownNativeEvent): Promise<PreparedInbound>;
  convert(prepared: PreparedInbound, endpoint: EndpointConfig): OneBotEvent[];
}
export type InvocationIdentity = { kind: 'panel' } | { kind: 'endpoint'; endpointId: string };
export interface ActionDispatcher {
  invoke(request: ActionRequest, identity: InvocationIdentity): Promise<ActionResponse>;
}
/** Panel storage read-model port, A implements and C consumes. Raw source of truth
 * remains upstream; these return only gateway ledgers and configuration overrides.
 */
export interface StorePage<T> { items: T[]; total: number }
export interface StorePageQuery { offset: number; limit: number; q?: string }
export interface PanelStorePort {
  endpointLogs(endpointId: string, query: StorePageQuery & { kind?: string; result?: string }): StorePage<EndpointLogRow>;
  sendIntents(query: StorePageQuery & { endpointId?: string; state?: string }): StorePage<SendIntentRow>;
  deliveries(accountId: string, messageNative: string): DeliveryRow[];
  conversations(): { native: string; forward: 'default' | 'on' | 'off'; last_inbound_at: string | null }[];
  setConversation(native: string, forward: 'default' | 'on' | 'off'): void;
  reviewSend(endpointId: string, callerKey: string, resolution: 'sent' | 'not_sent'): void;
  /** Import never rewrites existing numbers; check both directions, binding and salt. */
  importIds(data: IdMapExport): { imported: number; conflicts: ImportConflict[] };
}
