import type { Entity } from '../native/client.ts';
import type { TransportConfig } from '../transport/endpoints.ts';
interface GatewayConfig { nativeUrl: string; nativeToken: string; accountId: string; databasePath: string; requestTimeoutMs?: number; sendTimeoutMs?: number; maxPending?: number; initialCursor?: string | null; networks?: unknown; messageFilter?: unknown; heartbeatMs?: number; statusIntervalMs?: number; transports?: TransportConfig }
type Envelope = Record<string, unknown> & { cursor: string; kind: string; createdAt?: string; data: Record<string, unknown> };
type Runtime = { address(): import('node:net').AddressInfo | null; publish(event: Record<string, unknown>, context?: { eventId: number }): Promise<boolean>; inspect(): unknown; close(): Promise<void> };
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../store/sqlite.ts';
import { NativeClient } from '../native/client.ts';
import { Actions, escapeCQ, timestamp } from '../actions/dispatcher.ts';
import { startTransports } from '../transport/endpoints.ts';
import { startNetworkGroup } from '../transport/group.ts';
import { validateNetworks, validateMessageFilter } from '../config/legacy.ts';
import { messageCategory } from '../message/category.ts';

const fatalCodes = new Set(['binding_mismatch', 'event_cursor_expired', 'backend_identity_mismatch']);
export async function startGateway(config: GatewayConfig, { log = (code: string | null) => console.error(JSON.stringify({ level: 'warn', code })), signal: externalSignal }: { log?: (code: string | null) => void; signal?: AbortSignal } = {}) {
  const startedAt = new Date().toISOString();
  const controller = new AbortController();
  const signal = externalSignal ? AbortSignal.any([controller.signal, externalSignal]) : controller.signal;
  // New desired topologies are validated before acquiring durable resources.
  if (config.networks) validateNetworks(config.networks, { allowEphemeralPorts: true });
  const messageFilter = validateMessageFilter(config.messageFilter);
  const categoryCache = new Map<string, { expires: number; value: ReturnType<typeof messageCategory> }>();
  async function allowsMessage(msg: Entity) {
    if (messageFilter.chat && messageFilter.other) return true; // exact legacy fast path
    if (!messageFilter.chat && !messageFilter.other) return false;
    let result = messageCategory(msg.threadId);
    if (result.categorySource === 'fallback') {
      const cached = categoryCache.get(msg.threadId);
      if (cached && cached.expires > Date.now()) result = cached.value;
      else {
        // A failed catalog read cannot irreversibly discard a potentially
        // excluded message: leave cursor/ACK untouched and let SSE retry.
        let contact;
        try { contact = await client.contact(msg.threadId, signal); }
        catch (error) { if ((error as { status?: number }).status !== 404) throw error; }
        result = messageCategory(msg.threadId, contact as { classification?: { category?: string } } | undefined);
        if (categoryCache.size >= 256) categoryCache.delete(categoryCache.keys().next().value!);
        categoryCache.set(msg.threadId, { expires: Date.now() + 30000, value: result });
      }
    }
    return messageFilter[result.category as keyof typeof messageFilter];
  }
  const client = new NativeClient({ url: config.nativeUrl, token: config.nativeToken,
    accountId: config.accountId, timeoutMs: config.requestTimeoutMs });
  const store = new Store({ path: config.databasePath, maxPending: config.maxPending });
  let transport: Runtime | undefined, intake: Promise<void> | undefined, monitor: Promise<void> | undefined, draining: Promise<void> | undefined, pumpTimer: ReturnType<typeof setInterval> | undefined, closed = false;
  let streamHealthy = false, backendHealthy = false, accountOnline = false, halted: string | null = null, lastError: string | null = null;
  let ownUsername: string | undefined, serverId: string | undefined, selfId: number, actions: Actions;
  const status = () => ({ online: accountOnline && streamHealthy && backendHealthy && !halted && !closed,
    good: streamHealthy && backendHealthy && !halted && !closed,
    wechat: { pending_events: closed ? null : store.pendingCount(), last_error: halted ?? lastError } });
  const report = (code: string | null) => { lastError = code; log(code); };
  const halt = (code: string) => { halted = code; backendHealthy = false; report(code); };
  async function verify() {
    const [daemon, account] = await Promise.all([client.status(signal), client.account(signal)]);
    if (!daemon.version || (daemon.version as { apiVersion?: number }).apiVersion !== 1 || typeof daemon.serverId !== 'string' || !daemon.serverId
      || typeof account.ownUsername !== 'string' || !account.ownUsername) throw Object.assign(new Error('Native account must be provisioned and logged in first'), { code: 'backend_identity_mismatch' });
    if (serverId !== undefined && (serverId !== daemon.serverId || ownUsername !== account.ownUsername)) {
      halt('backend_identity_mismatch');
      throw Object.assign(new Error('Backend identity changed'), { code: 'backend_identity_mismatch' });
    }
    serverId = daemon.serverId; ownUsername = account.ownUsername;
    store.bind({ serverId, accountId: config.accountId, ownUsername });
    accountOnline = account.authenticated === true && account.connection === 'online';
    backendHealthy = true;
  }
  async function drain() {
    if (draining) return draining;
    draining = (async () => {
      for (const item of store.pending(100)) {
        if (closed || !await transport!.publish(item.event, { eventId: item.id as number })) break;
        store.delivered(item.id as number);
      }
    })().finally(() => { draining = undefined; });
    return draining;
  }
  function unsupported(event: Envelope, message: Entity, reason: string) {
    return { time: timestamp(event.createdAt), self_id: selfId, post_type: 'notice',
      notice_type: 'wechat_unsupported_message', message_id: store.message(message.id),
      wechat: { reason, native_type: message.type, native_message_id: message.id, thread_id: message.threadId } };
  }
  async function accept(event: Envelope) {
    if (halted) throw Object.assign(new Error('Intake halted'), { code: halted });
    if (BigInt(event.cursor) <= BigInt(store.cursor)) return;
    let output = null;
    if (event.kind === 'message.committed' && event.data.origin === 'live' && event.data.direction === 'incoming') {
      if (typeof event.data.messageId !== 'string' || typeof event.data.threadId !== 'string') throw Object.assign(new Error('Invalid event identity'), { code: 'backend_identity_mismatch' });
      const msg = await client.message(event.data.messageId, signal);
      if (msg.threadId !== event.data.threadId || msg.direction !== 'incoming') throw Object.assign(new Error('Message does not match event'), { code: 'backend_identity_mismatch' });
      if (!msg.recall && await allowsMessage(msg)) {
        if (msg.type !== 1 || typeof msg.body !== 'string' || !msg.senderId) output = unsupported(event, msg, 'only_text_supported');
        else if (!msg.threadId.endsWith('@chatroom') && msg.senderId !== msg.threadId) output = unsupported(event, msg, 'unknown_direct_sender');
        else {
          const group = msg.threadId.endsWith('@chatroom');
          const userId = store.peer('user', msg.senderId);
          output = { time: timestamp(msg.createdAt), self_id: selfId, post_type: 'message',
            message_type: group ? 'group' : 'private', sub_type: group ? 'normal' : 'other',
            message_id: store.message(msg.id), user_id: userId,
            message: [{ type: 'text', data: { text: msg.body } }], raw_message: escapeCQ(msg.body), font: 0,
            sender: await actions.sender(msg),
            ...(group ? { group_id: store.peer('group', msg.threadId) } : {}),
            wechat: { native_message_id: msg.id, thread_id: msg.threadId, server_id: msg.serverId,
              // Preserve mention facts without inventing a text offset or a supported outbound @ segment.
              mentions: msg.mentions ?? null } };
        }
      }
    }
    // message.updated (including late streamed voice media) only advances the
    // source cursor: never enqueue the message again. Message/media lookups go
    // directly to the daemon, without a stale commit-time projection cache.
    // Cursor/outbox persist before the native ACK. Replayed source events cannot enqueue twice.
    store.acceptEvent(event.cursor, output);
    await client.ack(store.cursor, signal);
    await drain();
  }
  try {
    await verify();
    if (config.initialCursor !== null && config.initialCursor !== undefined) {
      // Bootstrap only; a retained environment variable must not overwrite or
      // invalidate later progress after a normal restart.
      if (store.cursor === '0') {
        store.acceptEvent(config.initialCursor, null);
        if (BigInt(config.initialCursor) !== 0n) log('initial_cursor_seeded_history_skipped');
      }
    }
    selfId = store.peer('user', ownUsername);
    streamHealthy = true;
    actions = new Actions({ client, store, accountId: config.accountId, ownUsername: ownUsername!, selfId,
      status, verify, signal, sendTimeoutMs: config.sendTimeoutMs });
    transport = await (config.networks ? startNetworkGroup : startTransports)({
      config: config.networks ? { networks: config.networks, heartbeatMs: config.heartbeatMs } : config.transports!,
      dispatch: request => actions.dispatch(request), selfId, status, log, signal, store,
    });
    pumpTimer = setInterval(() => { void drain().catch(() => halt('outbox_write_failed')); }, 200);
    pumpTimer.unref();
    intake = (async () => {
      let backoff = 250;
      while (!signal.aborted && !halted) {
        try {
          await verify();
          streamHealthy = true; lastError = null;
          if (store.cursor !== '0') await client.ack(store.cursor, signal);
          for await (const event of client.watch(store.cursor, signal)) {
            await accept(event as Envelope);
            backoff = 250;
          }
          if (!signal.aborted) report('native_stream_closed');
        } catch (error) {
          if (signal.aborted) break;
          streamHealthy = false;
          const code = (error as { code: string }).code ?? 'native_stream_failed';
          if (fatalCodes.has(code)) { halt(code); break; }
          report(code === 'outbox_full' ? code : 'native_stream_interrupted');
        }
        streamHealthy = false;
        try { await delay(backoff, undefined, { signal }); } catch { break; }
        backoff = Math.min(backoff * 2, 30000);
      }
    })();
    monitor = (async () => {
      while (!signal.aborted && !halted) {
        try { await delay(config.statusIntervalMs ?? 15000, undefined, { signal }); await verify(); }
        catch (error) {
          if (signal.aborted) break;
          backendHealthy = false;
          if (fatalCodes.has((error as { code: string }).code)) { halt((error as { code: string }).code); break; }
          report('native_status_unavailable');
        }
      }
    })();
    return {
      address: transport!.address, status, store, client,
      inspect: () => ({
        startedAt, closed, halted, status: status(), messageFilter: { ...messageFilter },
        storage: closed ? null : store.stats(),
        transport: transport!.inspect(),
      }),
      async close() {
        if (closed) return;
        closed = true; clearInterval(pumpTimer); controller.abort();
        await Promise.allSettled([intake, monitor, actions.idle(), draining]);
        await transport!.close();
        store.close();
      },
    };
  } catch (error) {
    closed = true; clearInterval(pumpTimer); controller.abort();
    await transport?.close(); store.close();
    throw error;
  }
}
