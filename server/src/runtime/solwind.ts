import { randomUUID, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { networkInterfaces } from 'node:os';
import { readFile } from 'node:fs/promises';
import { CONFIG } from '../../../web/src/lib/config-schema.ts';
import { ConfigStore, buildEndpointConfig, parseReconnectBackoff } from '../config/store.ts';
import type { ConfigStoreOptions, EndpointFlatValues } from '../config/store.ts';
import type { EndpointConfig, GatewayConfig, ObservableSnapshot } from '../contract/config.ts';
import type { NativeAccount, NativeMessage, NativeStatus } from '../contract/native.ts';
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
import { markRecalled, projectMessage, projectMedia, recallMarks } from '../panel/messages.ts';
import { safeAvatar } from '../panel/avatar.ts';
import { EndpointObserver, sanitize, oneBotLabel } from '../panel/runtime-observer.ts';

export interface RuntimeOptions {
  dataDir?: string;
  initialOverrides?: ConfigStoreOptions['initialOverrides'];
  allowEphemeralPorts?: boolean;
  bootstrapToken?: string;
  log?: (line: LogLine) => void;
  /** Tests run the real supervisor with a fake daemon executable. */
  startNative?: typeof startBundledNative;
  /** Optional managed crash-restart backoff bounds (defaults: 1s..30s, reset after 60s uptime). */
  managedBackoff?: { minMs?: number; maxMs?: number; stableResetMs?: number };
}
type Delivery = Awaited<ReturnType<typeof startEndpointDelivery>>;
export const MANAGED_BACKOFF_MIN_MS = 1000;
export const MANAGED_BACKOFF_MAX_MS = 30000;
export const MANAGED_STABLE_RESET_MS = 60000;
export function nextManagedBackoffMs(
  prevMs: number,
  stableMs: number,
  minMs = MANAGED_BACKOFF_MIN_MS,
  maxMs = MANAGED_BACKOFF_MAX_MS,
  resetMs = MANAGED_STABLE_RESET_MS,
): number {
  if (stableMs >= resetMs || prevMs <= 0) return minMs;
  return Math.min(maxMs, prevMs * 2);
}
function reconnectBackoff(value: string): number[] {
  const parsed = parseReconnectBackoff(value);
  return parsed ? parsed.sequence : [1000, 2000, 4000, 8000, 16000, 30000];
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
  const log = (text: string, level: LogLine['level'] = 'info', source: LogLine['source'] = 'pipeline') => {
    const line: LogLine = { at: new Date().toISOString(), source, level, text };
    if (streams.log(line)) options.log?.(line);
  };
  // messageLog.persist=false: the panel projection and its stored upstream copies live in memory.
  const messageRing = new Map<string,Message>(), storedRing = new Map<string,NativeMessage>();
  const deliveries = new Map<string, { config: EndpointConfig; delivery: Delivery; selfId: number; payloadLimit: number }>();
  let apply: NonNullable<ConfigStoreOptions['onApply']> = async () => {};
  let reschedulePoll = (_ms: number) => {};
  const endpointErrors = new Map<string, string>();
  let observables = (): ObservableSnapshot => ({});
  const config = new ConfigStore({ dataDir: root, displayDataDir: root,
    initialOverrides: options.initialOverrides, allowEphemeralPorts: options.allowEphemeralPorts,
    onApply: next => apply(next), observables: () => observables() });
  let effective = config.gatewayConfig();
  streams.configureLogs(effective.manager.logLevel, effective.manager.logMaxEntries);
  const store = new ContractStore({ path: join(root, 'solwind.sqlite'),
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
    const m = panelRow(native);
    if (m) panel.publishMessage(m);
  };
  const panelRow = (native: string) => effective.messageLog.persist ? store.panelMessage(binding.accountId, native) : messageRing.get(native);
  /** The upstream message as received, kept so a later recall cannot erase it (includeBody only). */
  const storedMessage = (native: string) => !effective.messageLog.enabled ? undefined
    : effective.messageLog.persist ? store.panelStoredMessage(binding.accountId, native) : storedRing.get(native);
  /** Records a projection row; `stored` replaces the kept upstream copy, omitted keeps it. */
  const recordRow = (row: Message, stored?: NativeMessage, moveToEnd = true) => {
    const max = effective.messageLog.maxEntries;
    if (effective.messageLog.persist) return store.recordPanelMessage(binding.accountId, row, max, stored);
    if (moveToEnd) messageRing.delete(row.id);
    messageRing.set(row.id, row);
    if (stored) storedRing.set(row.id, stored);
    while (messageRing.size > max) { const oldest = messageRing.keys().next().value!; messageRing.delete(oldest); storedRing.delete(oldest); }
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
  const closeController = new AbortController();
  const backoffMinMs = options.managedBackoff?.minMs ?? MANAGED_BACKOFF_MIN_MS;
  const backoffMaxMs = options.managedBackoff?.maxMs ?? MANAGED_BACKOFF_MAX_MS;
  const stableResetMs = options.managedBackoff?.stableResetMs ?? MANAGED_STABLE_RESET_MS;
  let managedReadySince = 0;
  let crashBackoffMs = 0;
  let nextRetryAt = 0;
  let restarting: Promise<void> | undefined;
  let autoRestarting: Promise<void> | undefined;
  const launchManaged = async () => {
    const listen = new URL('http://' + effective.upstream.managed.listen);
    supervisor = await (options.startNative ?? startBundledNative)({ dataRoot: root, nativeDataDir: effective.upstream.managed.dataDir,
      binary: effective.upstream.managed.executable, port: Number(listen.port), log: code => log(code, 'info', 'native'),
      onFatal: () => { available = false; log('daemon_unavailable', 'error', 'native'); } });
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
    const version = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')).version as string;
    const actions = new OneBotDispatcher({ version, native: traced, store, binding, media,
      stored: id => { const message = storedMessage(id), row = message && panelRow(id); return message ? { message, recalledAt: row?.recalledAt, recalledBy: row?.recalledBy } : undefined; },
      endpoint: id => effective.endpoints.find(ep => ep.id === id)!, panelEndpoint: panelEndpoint(), sendTimeoutMs: upstream.sendTimeoutMs, requestTimeoutMs: upstream.requestTimeoutMs,
      config: () => effective });
    const dispatcher: ActionDispatcher = { async invoke(request, identity) {
      if (intake?.state === 'identity_mismatch') return { status: 'failed', retcode: 1503, data: null, message: 'Upstream account does not match this data directory.', wording: 'identity_mismatch', ...('echo' in request ? { echo: request.echo } : {}) };
      if (!effective.gateway.autoStart && identity.kind === 'endpoint' && DEBUG_ACTIONS.some(action => action.name === request.action && !action.readOnly)) return { status: 'failed', retcode: 1503, data: null, message: 'Gateway is paused for maintenance.', wording: 'gateway_paused', ...('echo' in request ? { echo: request.echo } : {}) };
      const start = Date.now();
      const result = await actions.invoke(request, identity);
      // Panel identity is the debug page, which logs the call itself (source panel-debug).
      if (identity.kind === 'endpoint') log(`${identity.endpointId} action ${request.action}: retcode ${result.retcode}`, result.retcode === 0 ? 'info' : 'warn', 'endpoint');
      const actionName = DEBUG_ACTIONS.some(action => action.name === request.action || action.aliases.includes(request.action)) ? request.action : 'unsupported_action';
      if (identity.kind === 'endpoint') store.appendEndpointLog({ endpoint_id: identity.endpointId, at: new Date().toISOString(), kind: 'action', name: actionName, summary: String(result.retcode), result: result.retcode === 0 ? 'ok' : 'failed', detail: null, ms: Date.now() - start, cursor: null, send_key: null });
      streams.activity({ kind: 'action', at: new Date().toISOString(), label: actionName,
        summary: String(result.retcode), endpoint: identity.kind === 'endpoint' ? identity.endpointId : undefined,
        ok: result.retcode === 0, ms: Date.now() - start,
        payload: streams.debugSubscribers ? { params: sanitize(request.params ?? {}, effective.messageLog.includeBody), status: result.status, retcode: result.retcode, wording: result.wording,
          data: sanitize(result.data, effective.messageLog.includeBody) } : null });
      return result;
    } };
    let disconnectedAt = new Date().toISOString();
    let accountOnline = false, connectionState = '';
    const isOnline = () => available && nativeAccount?.authenticated === true && ['online', 'connected'].includes(nativeAccount.connection);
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
      const online = isOnline();
      const observed = `${account.authenticated}:${account.connection}`;
      if (!online && observed !== connectionState) disconnectedAt = new Date().toISOString();
      connectionState = observed;
      if (online !== accountOnline) {
        for (const { delivery } of deliveries.values()) void delivery.lifecycle(online ? 'enable' : 'disable').catch(() => log('lifecycle_delivery_failed', 'warn'));
        accountOnline = online;
      }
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
    const metrics = (): Metrics => {
      const m = store.runtimeMetrics(intake?.snapshot().cursor);
      return { ...m, storage: { ...m.storage, dbMB: Math.round(m.storage.dbMB * 10) / 10 } };
    };
    observables = () => ({ 'upstream.managed.process': supervisor?.inspect(), 'upstream.account.state': available ? nativeAccount?.connection : 'unknown',
      'upstream.sse.state': intake?.snapshot().stream, 'upstream.cursorExpired': intake?.state === 'cursor_expired',
      'endpoints[].outbox': Object.fromEntries(effective.endpoints.map(ep => [ep.id, store.outboxUsage(ep.id).pending])),
      'endpoints[].outbox.dropped': store.outboxDroppedAll(), 'idMapping.counts': metrics().idMap,
      'idMapping.collisions': store.collisions() });
    const state = async (): Promise<ClientState> => {
      const snapshot = intake?.snapshot();
      const processState = supervisor?.inspect();
      const daemonAvailable = available && !restarting && !autoRestarting && !processState?.exited && !processState?.stopping;
      const own = nativeAccount?.ownUsername || binding.ownUsername;
      const account: Account = { wxid: own, selfId: own ? store.peer('user', own).num : 0,
        nickname: ownProfile?.nickname ?? '', alias: ownProfile?.alias ?? '',
        state: !daemonAvailable ? 'unknown' : !nativeAccount?.authenticated ? 'signed_out' : ['online', 'connected'].includes(nativeAccount.connection) ? 'online' : nativeAccount.connection === 'reconnecting' ? 'connecting' : 'offline',
        loginState: null, daemon: { version: nativeStatus?.version.version ?? '', serverId: nativeStatus?.serverId ?? '', url, mode: upstream.mode,
          ...(supervisor ? { pid: supervisor.inspect().pid ?? undefined, startedAt, restarts24h: restarts.filter(at => at > Date.now() - 86400000).length, dataDir: upstream.managed.dataDir } : {}) },
        // agent-wechat does not report a token's scopes; empty = unknown (requiredScopes is what we need, not what we hold).
        scopes: [], since: store.loginSince() ?? '',
        cursor: { current: snapshot?.cursor.current ?? '0', acked: snapshot?.cursor.acked ?? '0', newest: snapshot?.cursor.newest ?? '0', retainedFrom: '' /* not reported by agent-wechat */ },
        stream: snapshot?.stream ?? { state: 'reconnecting', connectedAt: '', reconnects24h: 0, lastEventAt: '' },
        pipeline: daemonAvailable && effective.gateway.autoStart ? snapshot?.pipeline ?? 'paused' : 'paused' };
      const daemon: ClientState['daemon'] = (restarting || autoRestarting)
        ? { kind: 'restarting', at: disconnectedAt, exitCode: processState?.exitCode ?? 0, attempt: restarts.length, maxAttempts: restarts.length, nextRetrySec: nextRetryAt > Date.now() ? Math.ceil((nextRetryAt - Date.now()) / 1000) : 0 }
        : processState?.exited || processState?.stopping
          ? { kind: 'stopped', at: disconnectedAt, exitCode: processState.exitCode ?? 0, attempts: restarts.length }
          : { kind: available ? 'ready' : 'starting' };
      return { account, daemon, login: null,
        session: !daemonAvailable ? null : account.state === 'online' ? { kind: 'online' }
          : !own ? { kind: 'first_run', step: 'awaiting_scan' }
          : !nativeAccount?.authenticated ? { kind: 'signed_out', reason: 'auth_required', at: disconnectedAt, step: 'awaiting_scan' }
          : nativeAccount.connection === 'reconnecting' ? { kind: 'reconnecting', since: disconnectedAt, attempt: 0, nextRetrySec: 0 }
          : { kind: 'disconnected', at: disconnectedAt } };
    };
    const runRestart = async (manual = true) => {
      if (upstream.mode !== 'managed') throw Object.assign(new Error('Headless daemon is externally managed'), { code: 'headless_mode' });
      if (manual) { crashBackoffMs = 0; nextRetryAt = 0; }
      if (restarting) return restarting;
      restarting = (async () => {
        available = false;
        await supervisor?.close();
        restarts.push(Date.now());
        await launchManaged();
        await supervisor!.ready;
        await refreshIdentity();
        managedReadySince = Date.now();
      })().finally(() => { restarting = undefined; });
      return restarting;
    };
    const restart = () => runRestart(true);
    const endpointsSeen = new EndpointObserver({ appendLog: row => store.appendEndpointLog(row), log: (text, level) => log(text, level, 'endpoint') });
    const endpointProbe = (id: string) => ({ config: effective.endpoints.find(ep => ep.id === id), running: deliveries.has(id), inspect: deliveries.get(id)?.delivery.inspect() });
    const endpointRuntime = (id: string) => ({ state: endpointsSeen.state(id, endpointProbe(id)), clients: deliveries.get(id)?.delivery.connectedClients() ?? 0, outbox: store.outboxUsage(id), stats: store.endpointMetrics(id) });
    let deliveryUpdates = Promise.resolve();
    const updateDeliveries = (next: GatewayConfig): Promise<{ errors: import('../contract/panel-api.ts').ConfigSnapshot['applyErrors'] }> => {
      const update = deliveryUpdates.then(() => reconcileDeliveries(next));
      deliveryUpdates = update.then(() => {}, () => {});
      return update;
    };
    const reconcileDeliveries = async (next: GatewayConfig) => {
      if (!isDeepStrictEqual(effective.messageLog,next.messageLog)) { store.configurePanelMessages(next.messageLog); messageRing.clear(); storedRing.clear(); }
      if (effective.upstream.statusIntervalMs !== next.upstream.statusIntervalMs) reschedulePoll(next.upstream.statusIntervalMs);
      effective = next;
      client.setTimeoutMs(next.upstream.requestTimeoutMs);
      streams.configureLogs(next.manager.logLevel, next.manager.logMaxEntries);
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
        try {
          const delivery = await startEndpointDelivery({ endpoint: ep, store, dispatcher, active: () => effective.gateway.autoStart && isOnline(),
            selfId: binding.ownUsername ? store.peer('user', binding.ownUsername).num : 0,
            status: () => ({ online: isOnline(), good: available }),
            defaultMaxPayloadBytes: Math.ceil(uploadLimit * 1.4) + 65536,
            log: code => {
              if (!endpointsSeen.transport(ep.id, code) || !endpointsSeen.observe(ep.id, endpointProbe(ep.id))) return;
              const flat = config.getEndpoint(ep.id);
              if (flat) streams.state({ event: 'endpoint', data: toEndpointDto(flat, endpointRuntime(ep.id)) });
            },
            onDelivery: (endpoint, cursor, outcome) => {
              if (outcome !== 'accepted') log(`${endpoint} delivery ${outcome}`, 'warn', 'endpoint');
              if (ep.type === 'httpPost') endpointsSeen.posted(endpoint, outcome);
              store.appendEndpointLog({ endpoint_id: endpoint, at: new Date().toISOString(), kind: 'event', name: 'delivery', summary: outcome, result: outcome === 'accepted' ? 'ok' : outcome === 'not_sent' ? 'pending' : outcome === 'unknown' ? 'unknown' : 'failed', detail: null, ms: null, cursor, send_key: null });
              if (streams.debugSubscribers) {
                // The OneBot event this cursor produced for the endpoint (message events; notices have no lookup).
                const native = store.deliveryMessages(endpoint, cursor)[0]?.message_native;
                const event = native ? store.panelMessageEvent(binding.accountId, native, endpoint) as Record<string, unknown> | null : null;
                streams.activity({ kind: 'event', at: new Date().toISOString(), endpoint, cursor, label: event ? oneBotLabel(event) : 'delivery', summary: outcome, ok: outcome === 'accepted',
                  payload: { outcome, ...(event ? { event: sanitize(event, effective.messageLog.includeBody) } : {}) } });
              }
              if (streams.stateSubscribers && outcome !== 'not_sent') {
                try { for (const row of store.deliveryMessages(endpoint, cursor)) pushMessage(row.message_native); }
                catch { log('message_push_failed', 'warn'); }
              }
            } });
          endpointErrors.delete(ep.id);
          deliveries.set(ep.id, { config: structuredClone(ep), delivery, selfId, payloadLimit: ep.maxPayloadBytes || Math.ceil(uploadLimit * 1.4) + 65536 });
        } catch (error) {
          const reason = error instanceof Error && 'code' in error ? String(error.code) : 'endpoint_listen_failed';
          endpointErrors.set(ep.id, reason); log('endpoint_listen_failed', 'warn', 'endpoint');
        }
      }
      return { errors: [...endpointErrors].filter(([id]) => next.endpoints.some(ep => ep.id === id)).map(([id, reason]) => ({ key: 'endpoints[].port' as const, code: reason, wording: id + ': ' + reason })) };
    };
    apply = updateDeliveries;
    const converter = new TextEventConverter(native, store, binding, media);
    // Projections touched by the event being accepted; pushed to the panel once intake commits it,
    // so the pushed row already carries its pending deliveries.
    const touched = new Map<string, Message>();
    const panelConverter: import('../contract/store.ts').EventConverter = {
      async prepare(event) {
        // A recall only marks the row: the content stored at receive time stays. The mark is applied
        // before the upstream read, which may fail (410) once upstream has replaced the message.
        const marks = event.kind === 'message.recalled' ? recallMarks(event.data, event.createdAt) : undefined;
        if (effective.messageLog.enabled && marks && event.kind === 'message.recalled') {
          const id = event.data.messageId ?? store.findMessage(binding.accountId,{threadId:event.data.threadId,serverId:event.data.serverId})?.native;
          const previous = id ? panelRow(id) : undefined;
          if (previous) { const recalled = markRecalled(previous, marks); recordRow(recalled, undefined, false); touched.set(recalled.id, recalled); }
        }
        const prepared = await converter.prepare(event);
        const m = prepared.message;
        if (effective.messageLog.enabled && m && (m.direction !== 'outgoing' || effective.messageLog.recordOutbound)) {
          try {
            const previous = panelRow(m.id);
            if (previous && (marks || m.recall || previous.recalled)) {
              // Upstream now holds a recall stub; keep the stored row and only add the marks.
              const recalled = markRecalled(previous, { recalledAt: marks?.recalledAt || m.recall?.recalledAt || m.recall?.observedAt, recalledBy: marks?.recalledBy });
              recordRow(recalled, undefined, false); touched.set(recalled.id, recalled);
            } else {
              const assets = projectMedia(m) ? await native.media(m.id).catch(() => undefined) : undefined;
              const projected = projectMessage(assets ? {...m,media:[...assets.items,...m.media]} : m,store,effective.messageLog.includeBody,prepared,binding.ownUsername);
              recordRow(projected, effective.messageLog.includeBody && !m.recall ? m : undefined);
              touched.set(projected.id,projected);
            }
          } catch { log('message_projection_failed','warn'); }
        }
        return prepared;
      },
      convert: (prepared,endpoint) => converter.convert(prepared,endpoint),
    };
    intake = new Intake({ dbId, consumerName: upstream.consumerName, initialCursor: effective.reliability.initialCursor, native, store,
      converter: panelConverter, endpoints: () => effective.gateway.autoStart ? effective.endpoints.filter(ep => ep.type === 'httpPost' || (ep.role !== 'Api' && (ep.type !== 'httpServer' || ep.enableWebSocket))) : [],
      newestCursor: () => native.newestCursor(), reconnectBackoffMs: reconnectBackoff(upstream.sse.reconnectBackoffMs),
      stream: async function* (after, signal, connected) {
        try {
          await refreshIdentity();
          void updateDeliveries(effective).catch(() => log('delivery_reconcile_failed', 'warn'));
          for await (const event of native.watch(after, signal, connected)) {
            if (streams.debugSubscribers) streams.activity({ kind: 'upstream', at: event.createdAt, label: event.kind, summary: '', cursor: event.cursor,
              payload: { kind: event.kind, cursor: event.cursor, data: sanitize(event.data, effective.messageLog.includeBody) } });
            if (event.kind === 'account.updated' || event.kind === 'account.connection') await refreshIdentity();
            if (['operation.updated', 'account.updated', 'account.connection'].includes(event.kind)) void panel?.client.poke();
            if (event.kind === 'send.updated' || event.kind === 'job.updated') void panel?.sendEvent().catch(() => {});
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
    panel = await startPanel({ version,
      publicOrigin: () => config.hasExplicitPublicBaseUrl() ? panelPublicOrigin(config.getGlobal('media.proxy.publicBaseUrl')) : undefined,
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
      bootstrapToken: options.bootstrapToken, metrics, log, needsReview: async () => { const rows = store.sendIntents({ state: 'needs_review', offset: 0, limit: 100 }).items; return toSendDtos(rows,await sendThreadNames(native,rows)); },
      endpointRuntime,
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
    // Wildcard listeners are not destinations. Local backends can use the first bound
    // network interface; backends across NAT/container boundaries must set publicBaseUrl.
    const boundHost = effective.manager.host;
    const advertisedHost = ['0.0.0.0', '::'].includes(boundHost)
      ? Object.values(networkInterfaces()).flat().find(address => address?.family === 'IPv4' && !address.internal)?.address ?? '127.0.0.1'
      : boundHost;
    const automaticBase = `http://${advertisedHost.includes(':') ? '[' + advertisedHost + ']' : advertisedHost}:${panel.port}/media/`;
    config.setDerivePublicBaseUrl(() => automaticBase);
    effective.media.proxy.publicBaseUrl = config.gatewayConfig().media.proxy.publicBaseUrl;
    media.config.proxy.publicBaseUrl = effective.media.proxy.publicBaseUrl.replace(/\/media\/?$/, "");
    void daemonStarted.then((ok) => { daemonSettled = true; if (ok && supervisor) managedReadySince = Date.now(); if (!closed) void intake!.start(); });
    let polling = false;
    let pollWork: Promise<void> | undefined;
    const pollStatus = () => {
      if (polling || closed || !daemonSettled) return;
      polling = true;
      pollWork = (async () => {
        try {
          await refreshIdentity();
          if (supervisor && managedReadySince > 0 && crashBackoffMs > 0 && Date.now() - managedReadySince >= stableResetMs) {
            crashBackoffMs = 0;
          }
        } catch {
          available = false;
          if (supervisor?.inspect().exited && !restarting && !autoRestarting && !closed) {
            const stableMs = managedReadySince > 0 ? Date.now() - managedReadySince : 0;
            const waitMs = nextManagedBackoffMs(crashBackoffMs, stableMs, backoffMinMs, backoffMaxMs, stableResetMs);
            crashBackoffMs = waitMs;
            managedReadySince = 0;
            nextRetryAt = Date.now() + waitMs;
            log(`daemon_restart_backoff ${waitMs}ms`, 'warn', 'native');
            autoRestarting = (async () => {
              try {
                await delay(waitMs, undefined, { signal: closeController.signal });
                if (closed || !supervisor?.inspect().exited) return;
                nextRetryAt = 0;
                await runRestart(false);
              } catch (error) {
                if (!closed && !(error instanceof Error && error.name === 'AbortError')) {
                  log('daemon_restart_failed', 'error', 'native');
                }
              } finally {
                nextRetryAt = 0;
                autoRestarting = undefined;
              }
            })();
          }
        }
        await updateDeliveries(effective).catch(() => log('delivery_reconcile_failed', 'warn'));
        if (!closed) {
          const current = await state(); streams.state({ event: 'account', data: current.account });
          streams.state({ event: 'daemon', data: current.daemon }); streams.state({ event: 'metrics', data: metrics() });
          streams.state({ event: 'session', data: current.session });
          for (const flat of config.getEndpoints()) {
            const id = flat['endpoints[].id'];
            endpointsSeen.observe(id, endpointProbe(id));
            streams.state({ event: 'endpoint', data: toEndpointDto(flat, endpointRuntime(id)) });
          }
          const sendRows = store.sendIntents({ offset: 0, limit: 100 }).items;
          for (const send of toSendDtos(sendRows,await sendThreadNames(native,sendRows))) streams.state({ event: 'send', data: send });
        }
      })().catch(() => log('state_refresh_failed', 'warn')).finally(() => { polling = false; });
    };
    let poll = setInterval(pollStatus, effective.upstream.statusIntervalMs);
    reschedulePoll = ms => { clearInterval(poll); poll = setInterval(pollStatus, ms); };
    const purgeNow = () => { store.purgeExpired(); log('retention_purged', 'info', 'manager'); };
    const firstPurge = setTimeout(purgeNow, 1000);
    const purge = setInterval(purgeNow, 86400000);
    log('solwind_started', 'info', 'manager');
    return { config, store, native, intake, panel, streams, dispatcher, state,
      endpointAddress: (id: string) => deliveries.get(id)?.delivery.address(),
      async close() {
        if (closed) return; closed = true; closeController.abort(); clearInterval(poll); clearTimeout(firstPurge); clearInterval(purge);
        await intake!.stop(); await pollWork; await deliveryUpdates; await panel!.close();
        for (const { delivery } of deliveries.values()) await delivery.close();
        await autoRestarting; await restarting; await supervisor?.close(); store.close();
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
