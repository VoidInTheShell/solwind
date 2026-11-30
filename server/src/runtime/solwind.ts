import { randomUUID, randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { CONFIG } from '../../../web/src/lib/config-schema.ts';
import { ConfigStore, buildEndpointConfig } from '../config/store.ts';
import type { ConfigStoreOptions, EndpointFlatValues } from '../config/store.ts';
import type { EndpointConfig, GatewayConfig, ObservableSnapshot } from '../contract/config.ts';
import type { NativeAccount, NativeStatus } from '../contract/native.ts';
import type { StoreBinding, ActionDispatcher } from '../contract/store.ts';
import type { Account, ClientState, Metrics, LogLine, Message } from '../contract/panel-api.ts';
import { ContractStore } from '../store/contract-store.ts';
import { NativeClient } from '../native/client.ts';
import { ContractNative } from '../native/port.ts';
import { TextEventConverter } from '../inbound/converter.ts';
import { OneBotDispatcher } from '../actions/onebot.ts';
import { Intake } from '../pipeline/intake.ts';
import { startEndpointDelivery } from '../transport/contract-endpoint.ts';
import { startPanel } from '../panel/server.ts';
import { PanelStreams } from '../panel/streams.ts';
import { toSendDtos, toEndpointDto, sendThreadNames } from '../panel/dto-mapper.ts';
import { traceNativePort, UpstreamCallRecorder, DEBUG_ACTIONS } from '../panel/debug-actions.ts';
import { startBundledNative } from './bundled-native.ts';
import { atomicPrivate, readPrivate, privateDir } from './private-files.ts';
import { MediaService } from '../media/service.ts';
import { projectMessage, projectMedia } from '../panel/messages.ts';
import { safeAvatar } from '../panel/avatar.ts';

export interface RuntimeOptions {
  dataDir?: string;
  initialOverrides?: ConfigStoreOptions['initialOverrides'];
  allowEphemeralPorts?: boolean;
  bootstrapToken?: string;
  log?: (line: LogLine) => void;
  /** Tests run the real supervisor with a fake daemon executable. */
  startNative?: typeof startBundledNative;
}
type Delivery = Awaited<ReturnType<typeof startEndpointDelivery>>;
function reconnectBackoff(value: string): number[] {
  const range = /^(\d+)\.\.(\d+)/.exec(value);
  if (!range) return value.split(/[,\s]+/).map(Number);
  const min = Number(range[1]), max = Number(range[2]), result = [min];
  while (result.at(-1)! < max) result.push(Math.min(max, result.at(-1)! * 2));
  return result;
}
function panelEndpoint(): EndpointConfig {
  const flat = Object.fromEntries(CONFIG.filter(item => item.scope === 'endpoint').map(item => [item.key,
    item.type === 'list' ? [] : item.default ?? (item.type === 'bool' ? false : item.type === 'int' ? 0 : '')])) as EndpointFlatValues;
  return buildEndpointConfig({ ...flat, 'endpoints[].id': 'panel', 'endpoints[].name': 'Panel', 'endpoints[].policy.actions.send': true });
}
/** One owner for configuration, the durable journal, native intake and all deliveries. */
export async function startSolwind(options: RuntimeOptions = {}) {
  const root = privateDir(resolve(options.dataDir ?? process.env.SOLWIND_DATA_DIR ?? './data'));
  const streams = new PanelStreams();
  const log = (text: string, level: LogLine['level'] = 'info') => {
    const line: LogLine = { at: new Date().toISOString(), source: 'pipeline', level, text };
    streams.log(line); options.log?.(line);
  };
  const messageRing = new Map<string,Message>();
  const deliveries = new Map<string, { config: EndpointConfig; delivery: Delivery; selfId: number; payloadLimit: number }>();
  let apply = async (_next: GatewayConfig) => {};
  let observables = (): ObservableSnapshot => ({});
  const config = new ConfigStore({ dataDir: root, displayDataDir: root,
    initialOverrides: options.initialOverrides, allowEphemeralPorts: options.allowEphemeralPorts,
    onApply: next => apply(next), observables: () => observables() });
  let effective = config.gatewayConfig();
  const store = new ContractStore({ path: join(root, 'solwind.sqlite'), salt: effective.idMapping.salt,
    messageRetentionDays: effective.idMapping.messageRetentionDays,
    sendIntentRetentionDays: effective.reliability.sendIntentRetentionDays,
    postAttemptRetentionDays: effective.reliability.postAttemptRetentionDays });
  store.configurePanelMessages(effective.messageLog);
  const idPath = join(root, 'db-id');
  if (!readPrivate(idPath)) atomicPrivate(idPath, randomUUID());
  const dbId = readPrivate(idPath)!.toString('utf8').trim();
  let supervisor: Awaited<ReturnType<typeof startBundledNative>> | undefined;
  let closed = false, intake: Intake | undefined, panel: Awaited<ReturnType<typeof startPanel>> | undefined;
  let nativeAccount: NativeAccount | undefined, nativeStatus: NativeStatus | undefined;
  // The account resource has no nickname; the own contact row carries nickname and WeChat ID alias.
  let ownProfile: { nickname: string; alias: string } | undefined;
  let available = false, uploadLimit = effective.media.upload.maxBytes, upstreamUploadLimit = 0;
  const binding: StoreBinding = store.binding() ?? { serverId: '', accountId: effective.upstream.accountId, ownUsername: '' };
  /** Re-push a recorded panel row (delivery outcome changed, send intent settled). */
  const pushMessage = (native: string) => {
    if (!panel || !streams.stateSubscribers || !effective.messageLog.enabled) return;
    const m = effective.messageLog.persist ? store.panelMessage(binding.accountId, native) : messageRing.get(native);
    if (m) panel.publishMessage(m);
  };
  // A send intent learns its message number when the dispatcher records the upstream result. If the
  // outgoing message.committed was projected first, re-push it so the panel shows its source.
  const updateSend = store.updateSend.bind(store);
  store.updateSend = (endpointId, key, patch) => {
    updateSend(endpointId, key, patch);
    if (patch.message_num == null) return;
    try { const row = store.nativeMessage(patch.message_num); if (row) pushMessage(row.native); }
    catch { log('message_push_failed', 'warn'); }
  };
  const startedAt = new Date().toISOString();
  const restarts: number[] = [];
  let restarting: Promise<void> | undefined;
  const launchManaged = async () => {
    const listen = new URL('http://' + effective.upstream.managed.listen);
    supervisor = await (options.startNative ?? startBundledNative)({ dataRoot: root, nativeDataDir: effective.upstream.managed.dataDir,
      binary: effective.upstream.managed.executable, port: Number(listen.port), log: code => log(code),
      onFatal: () => { available = false; log('daemon_unavailable', 'error'); } });
  };
  try {
    if (effective.upstream.mode === 'managed') await launchManaged();
    const upstream = effective.upstream;
    const url = supervisor?.env.WECHAT_URL ?? upstream.url;
    const tokenFile = supervisor?.env.WECHAT_TOKEN_FILE ?? upstream.tokenFile;
    const token = (await readFile(tokenFile, 'utf8')).trim();
    const client = new NativeClient({ url, token, accountId: upstream.accountId, timeoutMs: upstream.requestTimeoutMs });
    const native = new ContractNative(client);
    if (upstream.mode === 'managed') {
      const account = native.account.bind(native);
      native.account = async () => {
        try { return await account(); }
        catch (error) {
          if (!(error instanceof Error && 'status' in error && error.status === 404)) throw error;
          await native.createAccount({ id: upstream.accountId }).catch(() => {});
          return account();
        }
      };
    }
    const recorder = new UpstreamCallRecorder();
    const traced = traceNativePort(native, recorder);
    const mediaKeyPath = join(root, 'media-token-key');
    if (!readPrivate(mediaKeyPath)) atomicPrivate(mediaKeyPath, randomBytes(32).toString('hex'));
    const mediaConfig = structuredClone(effective.media);
    mediaConfig.proxy.publicBaseUrl = mediaConfig.proxy.publicBaseUrl.replace(/\/media\/?$/, "");
    const media = new MediaService(traced, mediaConfig, undefined, Buffer.from(readPrivate(mediaKeyPath)!.toString('utf8'), 'hex'));
    // Design: browser uploads are staged in the data dir and are always allowed as file:// sources.
    media.alwaysAllowedDirs = [join(root, 'debug-uploads')];
    const actions = new OneBotDispatcher({ native: traced, store, binding, media,
      endpoint: id => effective.endpoints.find(ep => ep.id === id)!, panelEndpoint: panelEndpoint(), sendTimeoutMs: upstream.sendTimeoutMs, requestTimeoutMs: upstream.requestTimeoutMs,
      config: () => effective });
    const dispatcher: ActionDispatcher = { async invoke(request, identity) {
      if (intake?.state === 'identity_mismatch') return { status: 'failed', retcode: 1503, data: null, message: 'Upstream account does not match this data directory.', wording: 'identity_mismatch', ...('echo' in request ? { echo: request.echo } : {}) };
      const start = Date.now();
      const result = await actions.invoke(request, identity);
      log('action_call_' + result.retcode);
      const actionName = DEBUG_ACTIONS.some(action => action.name === request.action) ? request.action : 'unsupported_action';
      if (identity.kind === 'endpoint') store.appendEndpointLog({ endpoint_id: identity.endpointId, at: new Date().toISOString(), kind: 'action', name: actionName, summary: String(result.retcode), result: result.retcode === 0 ? 'ok' : 'failed', detail: null, ms: Date.now() - start, cursor: null, send_key: null });
      streams.activity({ kind: 'action', at: new Date().toISOString(), label: actionName,
        summary: String(result.retcode), endpoint: identity.kind === 'endpoint' ? identity.endpointId : undefined,
        ok: result.retcode === 0, ms: Date.now() - start, payload: null });
      return result;
    } };
    const refreshIdentity = async () => {
      const status = await native.status();
      const account = await native.account();
      const caps = await native.capabilities();
      if (account.ownUsername) {
        const next = { serverId: status.serverId, accountId: account.id, ownUsername: account.ownUsername };
        store.bind(next); Object.assign(binding, next);
      }
      if (account.ownUsername) {
        const self = await native.contact(account.ownUsername).catch(() => undefined);
        if (self) ownProfile = { nickname: self.nickname || self.displayName || '', alias: self.alias ?? '' };
      }
      nativeStatus = status; nativeAccount = account; available = true;
      // This login's start: first seen authenticated + online; kept across restarts, cleared on logout.
      if (!account.authenticated) { if (store.loginSince()) store.setLoginSince(null); }
      else if (['online', 'connected'].includes(account.connection) && !store.loginSince()) store.setLoginSince(new Date().toISOString());
      upstreamUploadLimit = caps.mediaUploadMaxBytes;
      uploadLimit = effective.media.upload.maxBytes || upstreamUploadLimit;
    };
    // Managed: the bundled daemon answers only after the supervisor reports ready; calling it
    // earlier just logs daemon_unavailable/intake_error once. Start identity/intake/polling then.
    let daemonSettled = !supervisor;
    const daemonStarted = supervisor ? supervisor.ready.then(() => true, () => { log('daemon_unavailable', 'error'); return false; }) : Promise.resolve(true);
    if (!supervisor) await refreshIdentity().catch(() => { log('daemon_unavailable', 'warn'); });
    const metrics = (): Metrics => store.runtimeMetrics(intake?.snapshot().cursor);
    observables = () => ({ 'upstream.managed.process': supervisor?.inspect(), 'upstream.account.state': available ? nativeAccount?.connection : 'unknown',
      'upstream.sse.state': intake?.snapshot().stream, 'upstream.cursorExpired': intake?.state === 'cursor_expired',
      'endpoints[].outbox': Object.fromEntries(effective.endpoints.map(ep => [ep.id, store.outboxUsage(ep.id).pending])),
      'endpoints[].outbox.dropped': store.outboxDroppedAll(), 'idMapping.counts': metrics().idMap,
      'idMapping.collisions': store.collisions() });
    const state = async (): Promise<ClientState> => {
      const snapshot = intake?.snapshot();
      const own = nativeAccount?.ownUsername ?? binding.ownUsername;
      const account: Account = { wxid: own, selfId: own ? store.peer('user', own).num : 0,
        nickname: ownProfile?.nickname ?? '', alias: ownProfile?.alias ?? '',
        state: !available ? 'unknown' : !nativeAccount?.authenticated ? 'signed_out' : ['online', 'connected'].includes(nativeAccount.connection) ? 'online' : nativeAccount.connection === 'reconnecting' ? 'connecting' : 'offline',
        loginState: null, daemon: { version: nativeStatus?.version.version ?? '', serverId: nativeStatus?.serverId ?? '', url, mode: upstream.mode,
          ...(supervisor ? { pid: supervisor.inspect().pid ?? undefined, startedAt, restarts24h: restarts.filter(at => at > Date.now() - 86400000).length, dataDir: upstream.managed.dataDir } : {}) },
        scopes: upstream.requiredScopes, since: store.loginSince() ?? '',
        cursor: { current: snapshot?.cursor.current ?? '0', acked: snapshot?.cursor.acked ?? '0', newest: snapshot?.cursor.newest ?? '0', retainedFrom: '0' },
        stream: snapshot?.stream ?? { state: 'reconnecting', connectedAt: '', reconnects24h: 0, lastEventAt: '' },
        pipeline: available ? snapshot?.pipeline ?? 'paused' : 'paused' };
      return { account, daemon: { kind: available ? 'ready' : 'starting' }, login: null,
        session: !available ? null : account.state === 'online' ? { kind: 'online' } : !own ? { kind: 'first_run', step: 'awaiting_scan' } : { kind: 'disconnected', at: startedAt } };
    };
    const restart = async () => {
      if (upstream.mode !== 'managed') throw Object.assign(new Error('Headless daemon is externally managed'), { code: 'headless_mode' });
      if (restarting) return restarting;
      restarting = (async () => { available = false; await supervisor?.close(); restarts.push(Date.now()); await launchManaged(); await supervisor!.ready; })().finally(() => { restarting = undefined; });
      return restarting;
    };
    let deliveryUpdates = Promise.resolve();
    const updateDeliveries = (next: GatewayConfig): Promise<void> => {
      const update = deliveryUpdates.then(() => reconcileDeliveries(next));
      deliveryUpdates = update.catch(() => {});
      return update;
    };
    const reconcileDeliveries = async (next: GatewayConfig) => {
      if (!isDeepStrictEqual(effective.messageLog,next.messageLog)) { store.configurePanelMessages(next.messageLog); messageRing.clear(); }
      effective = next;
      uploadLimit = next.media.upload.maxBytes || upstreamUploadLimit;
      actions.options.sendTimeoutMs = next.upstream.sendTimeoutMs;
      actions.options.requestTimeoutMs = next.upstream.requestTimeoutMs;
      Object.assign(media.config, structuredClone(next.media));
      media.config.proxy.publicBaseUrl = media.config.proxy.publicBaseUrl.replace(/\/media\/?$/, "");
      if (intake) intake.options.reconnectBackoffMs = reconnectBackoff(next.upstream.sse.reconnectBackoffMs);
      store.setMessageRetentionDays(next.idMapping.messageRetentionDays);
      store.setIntentRetentionDays(next.reliability.sendIntentRetentionDays, next.reliability.postAttemptRetentionDays);
      const selfId = binding.ownUsername ? store.peer('user', binding.ownUsername).num : 0;
      for (const [id, old] of deliveries) {
        if (!next.endpoints.some(ep => ep.id === id && isDeepStrictEqual(ep, old.config) && old.selfId === selfId && old.payloadLimit === (ep.maxPayloadBytes || Math.ceil(uploadLimit * 1.4) + 65536))) {
          await old.delivery.close(); deliveries.delete(id);
        }
      }
      for (const ep of next.endpoints) {
        store.setEndpointOutbox(ep.id, { ...ep.outbox, name: ep.name });
        if (deliveries.has(ep.id)) continue;
        // An unresolved automatic limit waits for upstream capabilities; never invent a cap.
        if (!ep.maxPayloadBytes && !uploadLimit) continue;
        const delivery = await startEndpointDelivery({ endpoint: ep, store, dispatcher,
          selfId: binding.ownUsername ? store.peer('user', binding.ownUsername).num : 0,
          status: () => ({ online: available && nativeAccount?.authenticated === true, good: available }),
          defaultMaxPayloadBytes: Math.ceil(uploadLimit * 1.4) + 65536,
          onDelivery: (endpoint, cursor, outcome) => {
            log('endpoint_delivery_' + outcome);
            store.appendEndpointLog({ endpoint_id: endpoint, at: new Date().toISOString(), kind: 'event', name: 'delivery', summary: outcome, result: outcome === 'accepted' ? 'ok' : outcome === 'not_sent' ? 'pending' : outcome === 'unknown' ? 'unknown' : 'failed', detail: null, ms: null, cursor, send_key: null });
            streams.activity({ kind: 'event', at: new Date().toISOString(), endpoint, cursor, label: 'delivery', summary: outcome, ok: outcome === 'accepted', payload: null });
            if (streams.stateSubscribers && outcome !== 'not_sent') {
              try { for (const row of store.deliveryMessages(endpoint, cursor)) pushMessage(row.message_native); }
              catch { log('message_push_failed', 'warn'); }
            }
          } });
        deliveries.set(ep.id, { config: structuredClone(ep), delivery, selfId, payloadLimit: ep.maxPayloadBytes || Math.ceil(uploadLimit * 1.4) + 65536 });
      }
    };
    apply = updateDeliveries;
    const converter = new TextEventConverter(native, store, binding, media);
    // Projections touched by the event being accepted; pushed to the panel once intake commits it,
    // so the pushed row already carries its pending deliveries.
    const touched = new Map<string, Message>();
    const panelConverter: import('../contract/store.ts').EventConverter = {
      async prepare(event) {
        // A recall still updates the disposable view if upstream has already removed the body.
        if (effective.messageLog.enabled && event.kind === 'message.recalled') {
          const id = event.data.messageId ?? store.findMessage(binding.accountId,{threadId:event.data.threadId,serverId:event.data.serverId})?.native;
          const previous = id ? effective.messageLog.persist ? store.panelMessage(binding.accountId,id) : messageRing.get(id) : undefined;
          if (previous) {
            const recalled = {...previous,kind:'M21',...(typeof event.data.operatorId === 'string' ? {recalledBy:event.data.operatorId}:{})};
            if (effective.messageLog.persist) store.recordPanelMessage(binding.accountId,recalled,effective.messageLog.maxEntries);
            else messageRing.set(previous.id,recalled);
            touched.set(recalled.id,recalled);
          }
        }
        const prepared = await converter.prepare(event);
        const m = prepared.message;
        if (effective.messageLog.enabled && m && (m.direction !== 'outgoing' || effective.messageLog.recordOutbound)) {
          try {
            const assets = projectMedia(m) ? await native.media(m.id).catch(() => undefined) : undefined;
            const projected = projectMessage(assets ? {...m,media:[...assets.items,...m.media]} : m,store,effective.messageLog.includeBody,prepared,binding.ownUsername);
            const previous = effective.messageLog.persist ? store.panelMessage(m.accountId,m.id) : messageRing.get(m.id);
            if (previous && (event.kind === 'message.recalled' || m.recall)) {
              projected.thread = previous.thread; projected.sender = previous.sender;
              projected.recalledBy = event.kind === 'message.recalled' && typeof event.data.operatorId === 'string' ? event.data.operatorId : previous.recalledBy;
            }
            if (effective.messageLog.persist) store.recordPanelMessage(m.accountId,projected,effective.messageLog.maxEntries);
            else {
              messageRing.delete(m.id); messageRing.set(m.id,projected);
              while (messageRing.size > effective.messageLog.maxEntries) messageRing.delete(messageRing.keys().next().value!);
            }
            touched.set(projected.id,projected);
          } catch { log('message_projection_failed','warn'); }
        }
        return prepared;
      },
      convert: (prepared,endpoint) => converter.convert(prepared,endpoint),
    };
    intake = new Intake({ dbId, consumerName: upstream.consumerName, initialCursor: effective.reliability.initialCursor, native, store,
      converter: panelConverter, endpoints: () => effective.endpoints,
      newestCursor: () => native.newestCursor(), reconnectBackoffMs: reconnectBackoff(upstream.sse.reconnectBackoffMs),
      stream: async function* (after, signal, connected) {
        try {
          await refreshIdentity(); await updateDeliveries(effective);
          for await (const event of native.watch(after, signal, connected)) {
            streams.activity({ kind: 'upstream', at: event.createdAt, label: event.kind, summary: '', cursor: event.cursor, payload: null });
            if (['operation.updated', 'account.updated', 'account.connection'].includes(event.kind)) void panel?.client.poke();
            yield event;
          }
        } catch (error) { if (!signal.aborted) available = false; throw error; }
      }, log: code => { if (code === 'intake_error') available = false; log(code, 'warn'); },
      onCommitted: ids => {
        try { for (const m of touched.values()) panel?.publishMessage(m); } catch { log('message_push_failed','warn'); }
        touched.clear();
        for (const id of ids) void deliveries.get(id)?.delivery.flush().catch(() => log('delivery_failed', 'warn')); },
      connectedClients: id => deliveries.get(id)?.delivery.connectedClients() ?? 0 });
    await updateDeliveries(effective);
    panel = await startPanel({ publicOrigin: panelPublicOrigin(effective.media.proxy.publicBaseUrl,config.snapshot().automatic?.['media.proxy.publicBaseUrl']?.value),
      mediaLink: (id,kind) => media.link({messageId:id,kind:kind!}), dataDir: root, config, native, dispatcher, store, recorder, streams, mediaRoute: (req, res) => media.route(req, res),
      messageSenders: nums => store.sendEndpoints(nums),
      messageRows: () => effective.messageLog.persist ? store.panelMessages(binding.accountId).slice(0,effective.messageLog.maxEntries) : [...messageRing.values()].reverse().slice(0,effective.messageLog.maxEntries),
      sendStatus: (endpoint,key) => actions.inspect(endpoint,key),
      cancelSend: async (endpoint,key) => {
        for (const row of store.send(endpoint,key)) {
          const response = row.native_job_id ? await native.cancelJob(row.native_job_id)
            : await native.cancelSend(row.native_send_id ?? (await native.sendByKey(row.upstream_key)).id);
          actions.record(row,response);
        }
      },
      bootstrapToken: options.bootstrapToken, metrics, needsReview: async () => { const rows = store.sendIntents({ state: 'needs_review', offset: 0, limit: 100 }).items; return toSendDtos(rows,await sendThreadNames(native,rows)); },
      endpointRuntime: id => ({ state: !effective.endpoints.find(ep => ep.id === id)?.enabled ? 'disabled' : deliveries.has(id) ? 'running' : 'error', clients: deliveries.get(id)?.delivery.connectedClients() ?? 0, outbox: store.outboxUsage(id), stats: store.endpointMetrics(id) }),
      runtime: { state, restart, skipToLatest: async () => { await intake!.skipToLatest(); },
        refresh: refreshIdentity,
        syncing: () => nativeAccount?.authenticated === true && nativeAccount.contactSyncReady === false,
        // Resolves when the upstream refresh operation has finished (polled, bounded to ~10 s).
        refreshAvatar: async (id, roomId) => {
          let op = await client.resource(`avatars/${encodeURIComponent(id)}/refresh`, { method: 'POST', body: roomId ? { roomId } : {} }) as { id?: string; state?: string };
          for (let i = 0; i < 40 && op.id && ['queued', 'running', 'pending'].includes(op.state ?? ''); i++) { await new Promise(r => setTimeout(r, 250)); op = await native.operation(op.id); }
        },
        avatar: async id => {
          const bytes = await client.resource(`avatars/${encodeURIComponent(id ?? binding.ownUsername)}`, { binary: true }) as Uint8Array;
          const buffer = Buffer.from(bytes); const contentType = buffer[0] === 137 ? 'image/png' : buffer[0] === 255 ? 'image/jpeg' : buffer[0] === 71 ? 'image/gif' : 'image/webp';
          return safeAvatar(buffer, contentType);
        } } });
    effective.media.proxy.publicBaseUrl = config.gatewayConfig().media.proxy.publicBaseUrl;
    media.config.proxy.publicBaseUrl = effective.media.proxy.publicBaseUrl.replace(/\/media\/?$/, "");
    void daemonStarted.then(() => { daemonSettled = true; if (!closed) void intake!.start(); });
    let polling = false;
    let pollWork: Promise<void> | undefined;
    const poll = setInterval(() => {
      if (polling || closed || !daemonSettled) return;
      polling = true;
      pollWork = (async () => {
        try { await refreshIdentity(); await updateDeliveries(effective); }
        catch { available = false; if (supervisor?.inspect().exited) await restart().catch(() => log('daemon_restart_failed', 'error')); }
        if (!closed) {
          const current = await state(); streams.state({ event: 'account', data: current.account });
          streams.state({ event: 'daemon', data: current.daemon }); streams.state({ event: 'metrics', data: metrics() });
          streams.state({ event: 'session', data: current.session });
          for (const flat of config.getEndpoints()) {
            const id = flat['endpoints[].id'];
            streams.state({ event: 'endpoint', data: toEndpointDto(flat, { state: !flat['endpoints[].enabled'] ? 'disabled' : deliveries.has(id) ? 'running' : 'error', clients: deliveries.get(id)?.delivery.connectedClients() ?? 0, outbox: store.outboxUsage(id), stats: store.endpointMetrics(id) }) });
          }
          const sendRows = store.sendIntents({ offset: 0, limit: 100 }).items;
          for (const send of toSendDtos(sendRows,await sendThreadNames(native,sendRows))) streams.state({ event: 'send', data: send });
        }
      })().catch(() => log('state_refresh_failed', 'warn')).finally(() => { polling = false; });
    }, upstream.statusIntervalMs);
    const purge = setInterval(() => { store.purgeExpired(); log('retention_purged'); }, 86400000);
    log('solwind_started');
    return { config, store, native, intake, panel, streams, dispatcher, state,
      endpointAddress: (id: string) => deliveries.get(id)?.delivery.address(),
      async close() {
        if (closed) return; closed = true; clearInterval(poll); clearInterval(purge);
        await intake!.stop(); await pollWork; await deliveryUpdates; await panel!.close();
        for (const { delivery } of deliveries.values()) await delivery.close();
        await restarting; await supervisor?.close(); store.close();
      } };
  } catch (error) {
    await intake?.stop(); await panel?.close();
    for (const { delivery } of deliveries.values()) await delivery.close();
    await supervisor?.close(); store.close(); throw error;
  }
}

/** The configured public media URL also declares the trusted panel origin. */
export function panelPublicOrigin(publicBaseUrl: string, automatic?: string): string | undefined {
  return publicBaseUrl && publicBaseUrl !== automatic ? new URL(publicBaseUrl).origin : undefined;
}
