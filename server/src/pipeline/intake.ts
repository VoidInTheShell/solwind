import { setTimeout as delay } from 'node:timers/promises';
import type { EndpointConfig } from '../contract/config.ts';
import type { NativeEvent, KnownNativeEvent, NativePort } from '../contract/native.ts';
import type { EventConverter, InboundDelivery, PreparedInbound } from '../contract/store.ts';
import type { Account } from '../contract/panel-api.ts';
import type { ContractStore } from '../store/contract-store.ts';

const kinds = new Set(['message.committed', 'message.updated', 'message.recalled', 'thread.updated', 'group.updated',
  'contact.updated', 'friend_request.updated', 'send.updated', 'job.updated', 'media.ready', 'operation.updated', 'account.connection', 'account.updated']);
export type IntakeLogDetail = { from: string; to: string } | { cursor: string; code: string } | { code: string; attempt: number };
const errorCode = (error: unknown) => {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^[a-zA-Z0-9_]{1,80}$/.test(code) ? code : 'intake_failed';
};
const vanishedResource = (error: unknown) => error instanceof Error
  && (('status' in error && (error.status === 404 || error.status === 410))
    || ('code' in error && error.code === 'message_recalled'));
export interface IntakeOptions {
  dbId: string;
  consumerName?: string;
  initialCursor?: 'zero' | 'newest';
  store: ContractStore;
  native: NativePort;
  converter: EventConverter;
  endpoints: () => EndpointConfig[];
  newestCursor: () => Promise<string>;
  /** Abortable stream adapter; ContractNative.watch provides this. */
  stream: (after: string, signal: AbortSignal, connected: () => void) => AsyncIterable<NativeEvent>;
  reconnectBackoffMs: number[];
  log?: (code: string, detail: IntakeLogDetail) => void;
  /** Start delivery after commit without awaiting backend IO or delaying upstream ACK. */
  onCommitted?: (endpointIds: string[]) => void;
  connectedClients?: (endpointId: string) => number;
}
export class Intake {
  options: IntakeOptions;
  consumer: string;
  state: Account['pipeline'] = 'paused';
  streamState: Account['stream'] = { state: 'reconnecting', connectedAt: '', reconnects24h: 0, lastEventAt: '' };
  newest = '0';
  #abort?: AbortController;
  #run?: Promise<void>;
  #reconnects: number[] = [];
  constructor(options: IntakeOptions) {
    this.options = options; this.consumer = options.consumerName || 'onebot-' + options.dbId;
    for (const endpoint of options.endpoints())
      options.store.setEndpointOutbox(endpoint.id, { ...endpoint.outbox, name: endpoint.name });
  }
  async accept(event: NativeEvent) {
    const { store, converter, native } = this.options;
    this.newest = event.cursor;
    this.streamState.lastEventAt = new Date().toISOString();
    const previous = store.cursor(this.consumer);
    // Replayed commit after a crash is already durable; do not reconvert/re-enqueue.
    if (BigInt(event.cursor) > BigInt(previous.persisted)) {
      let prepared: PreparedInbound | undefined;
      if (kinds.has(event.kind)) {
        try { prepared = await converter.prepare(event as KnownNativeEvent); }
        catch (error) {
          if (!vanishedResource(error)) throw error;
          this.options.log?.('intake_resource_gone', { cursor: event.cursor, code: errorCode(error) });
        }
      }
      const endpointIds = store.transaction(() => {
        const deliveries: InboundDelivery[] = [];
        for (const endpoint of this.options.endpoints()) {
          store.setEndpointOutbox(endpoint.id, { ...endpoint.outbox, name: endpoint.name });
          if ((!endpoint.enabled && endpoint.outbox.whileDisabled === 'skip') || !prepared) continue;
          const events = converter.convert(prepared, endpoint);
          if (event.kind === 'message.committed' && ['live', 'catchup', 'local_send'].includes((event as KnownNativeEvent<'message.committed'>).data.origin) && events.length === 0) {
            if (prepared.message) store.recordFilteredDelivery(endpoint.id, prepared.message.accountId, prepared.message.id, event.cursor);
            store.appendEndpointLog({
              endpoint_id: endpoint.id, at: new Date().toISOString(), kind: 'event', name: 'inbound_filtered', summary: 'policy_filtered',
              result: 'filtered', detail: null, ms: null, cursor: event.cursor, send_key: null,
            });
          }
          // prepare/convert may refresh media state, but updated never creates another push.
          if (event.kind !== 'message.updated')
            events.forEach((item, eventIndex) => deliveries.push({ endpointId: endpoint.id, event: item, eventIndex }));
        }
        store.acceptEvent(this.consumer, event, deliveries);
        return [...new Set(deliveries.map(item => item.endpointId))];
      });
      this.options.onCommitted?.(endpointIds);
    }
    await native.ack(this.consumer, { cursor: event.cursor });
    store.markAcked(this.consumer, event.cursor);
  }
  start() {
    if (this.#run) return this.#run;
    this.#abort = new AbortController();
    const signal = this.#abort.signal;
    this.state = 'running';
    this.#run = this.#consume(signal).finally(() => { this.#run = undefined; });
    return this.#run;
  }
  async #consume(signal: AbortSignal) {
    let attempt = 0;
    while (!signal.aborted) {
      try {
        const [status, account] = await Promise.all([this.options.native.status(), this.options.native.account()]);
        if (account.ownUsername) this.options.store.bind({
          serverId: status.serverId, accountId: account.id, ownUsername: account.ownUsername,
        });
        let after = this.options.store.cursor(this.consumer);
        if (this.options.initialCursor === 'newest' && after.updated_at === '1970-01-01T00:00:00.000Z') {
          const cursor = await this.options.newestCursor();
          this.options.store.acceptEvent(this.consumer, { cursor, kind: 'gateway.initial_cursor', createdAt: new Date().toISOString(), data: null }, []);
          after = this.options.store.cursor(this.consumer);
        }
        // Recover the commit/ACK crash window even if the next SSE has no events.
        if (after.persisted !== after.acked) {
          await this.options.native.ack(this.consumer, { cursor: after.persisted });
          this.options.store.markAcked(this.consumer, after.persisted);
        }
        const connected = () => {
          this.streamState.state = 'connected';
          this.streamState.connectedAt = new Date().toISOString();
        };
        const events = this.options.stream(after.persisted, signal, connected);
        for await (const event of events) {
          if (signal.aborted) break;
          await this.accept(event);
          attempt = 0;
        }
      } catch (error) {
        if (signal.aborted) break;
        this.options.log?.('intake_error', { code: errorCode(error), attempt: attempt + 1 });
        if (error instanceof Error && 'code' in error && error.code === 'event_cursor_expired') {
          this.state = 'cursor_expired'; this.streamState.state = 'reconnecting'; return;
        }
        if (error instanceof Error && 'code' in error && error.code === 'identity_mismatch') {
          this.state = 'identity_mismatch'; this.streamState.state = 'reconnecting'; return;
        }
      }
      this.streamState.state = 'reconnecting';
      this.#reconnects.push(Date.now());
      const backoff = this.options.reconnectBackoffMs;
      await delay(backoff[Math.min(attempt++, backoff.length - 1)], undefined, { signal }).catch(() => {});
    }
  }
  async stop() {
    this.#abort?.abort();
    await this.#run;
    if (this.state === 'running') this.state = 'paused';
    this.streamState.state = 'reconnecting';
  }
  async skipToLatest() {
    await this.stop();
    const from = this.options.store.cursor(this.consumer).persisted;
    const to = await this.options.newestCursor();
    this.options.log?.('event_cursor_skipped', { from, to });
    this.options.store.transaction(() => this.options.store.acceptEvent(this.consumer,
      { cursor: to, kind: 'gateway.skip', data: null, createdAt: new Date().toISOString() }, []));
    await this.options.native.ack(this.consumer, { cursor: to });
    this.options.store.markAcked(this.consumer, to);
    this.newest = to;
    void this.start();
    return { from, to };
  }
  snapshot() {
    const cursor = this.options.store.cursor(this.consumer);
    this.#reconnects = this.#reconnects.filter(at => at >= Date.now() - 86400000);
    return {
      pipeline: this.state, healthy: this.state === 'running',
      cursor: { current: cursor.persisted, acked: cursor.acked, newest: this.newest },
      stream: { ...this.streamState, reconnects24h: this.#reconnects.length },
      endpoints: this.options.endpoints().map(endpoint => ({
        id: endpoint.id, ...this.options.store.outboxUsage(endpoint.id),
        dropped: this.options.store.outboxDropped(endpoint.id),
        connectedClients: this.options.connectedClients?.(endpoint.id) ?? 0,
      })),
    };
  }
}
