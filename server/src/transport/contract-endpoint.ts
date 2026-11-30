import { createHash, createHmac } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import type { EndpointConfig } from '../contract/config.ts';
import type { ActionDispatcher, OutboxRow, StorePort } from '../contract/store.ts';
import type { ActionRequest } from '../contract/onebot.ts';
import { startTransports } from './endpoints.ts';

export interface DeliveryOptions {
  onDelivery?: (endpointId: string, cursor: string, outcome: string) => void;
  active?: () => boolean;
  endpoint: EndpointConfig;
  store: StorePort;
  dispatcher: ActionDispatcher;
  selfId: number;
  status: () => unknown;
  /** Resolve config's zero (upstream-derived) payload limit before opening a socket. */
  defaultMaxPayloadBytes: number;
  /** Transport diagnostic codes (connect/close/auth failure); never carries payloads. */
  log?: (code: string) => void;
}
export async function startEndpointDelivery(options: DeliveryOptions) {
  const { endpoint, store } = options;
  const controller = new AbortController();
  const signal = controller.signal;
  const reverse = endpoint.type === 'wsClient';
  const transport = endpoint.type === 'httpPost' || !endpoint.enabled ? undefined : await startTransports({
    config: {
      contractMode: true, host: endpoint.host, port: endpoint.port, path: endpoint.path,
      listen: !reverse, httpEnabled: endpoint.type === 'httpServer',
      enableWebSocket: endpoint.type === 'wsServer' || endpoint.enableWebSocket,
      accessToken: endpoint.accessToken, allowQueryToken: endpoint.allowQueryToken,
      reverseUrl: reverse ? endpoint.url : null, reverseToken: endpoint.accessToken,
      reverseRole: endpoint.role, role: endpoint.role, messageFormat: endpoint.messageFormat,
      heartbeatMs: endpoint.heartbeatIntervalMs, reconnectMs: endpoint.reconnectIntervalMs,
      maxConnections: endpoint.maxConnections,
      maxPayloadBytes: endpoint.maxPayloadBytes || options.defaultMaxPayloadBytes,
    },
    dispatch: request => options.dispatcher.invoke(request as ActionRequest, { kind: 'endpoint', endpointId: endpoint.id }),
    selfId: options.selfId, status: options.status, log: options.log,
  });
  async function post(row: OutboxRow) {
    const event = JSON.parse(row.payload) as Record<string, unknown>;
    const body = endpoint.messageFormat === 'string' && Array.isArray(event.message)
      ? JSON.stringify({ ...event, message: event.raw_message ?? '' }) : row.payload;
    const claim = store.claimPost(endpoint.id, row.id, createHash('sha256').update(body).digest('hex'));
    if (claim.state !== 'claimed') {
      store.settleDelivery(row.id, claim.state);
      return true;
    }
    const outcome = await new Promise<string>(resolve => {
      let connected = false;
      const url = new URL(endpoint.url);
      const request = (url.protocol === 'https:' ? https : http).request(url, {
        method: 'POST', agent: false, signal,
        headers: {
          'Content-Type': 'application/json', 'X-Self-ID': String(options.selfId),
          'Content-Length': Buffer.byteLength(body),
          ...(endpoint.accessToken ? { Authorization: 'Bearer ' + endpoint.accessToken } : {}),
          ...(endpoint.post.secret ? { 'X-Signature': 'sha1=' + createHmac('sha1', endpoint.post.secret).update(body).digest('hex') } : {}),
        },
      }, response => {
        clearTimeout(timer);
        resolve(response.statusCode! >= 200 && response.statusCode! < 300 ? 'accepted' : 'failed');
        // No redirects or quick operations; response content is irrelevant.
        response.destroy();
      });
      const timer = setTimeout(() => request.destroy(new Error('post_timeout')), endpoint.post.timeoutMs);
      request.on('socket', socket => {
        socket.once('connect', () => { connected = true; });
      });
      request.on('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        // Fresh socket, no TCP connection, and a definitive connection-stage failure:
        // queued request bytes cannot have reached the receiver. All other failures are uncertain.
        resolve(!connected && ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(error.code ?? '')
          ? 'not_sent' : 'unknown');
      });
      request.end(body);
    });
    store.transaction(() => {
      store.settlePost(endpoint.id, row.id, outcome);
      if (outcome !== 'not_sent') store.settleDelivery(row.id, outcome);
      options.onDelivery?.(endpoint.id, row.cursor, outcome);
    });
    return outcome !== 'not_sent';
  }
  let flushing: Promise<void> | undefined;
  let requested = false;
  function flush() {
    requested = true;
    if (flushing) return flushing;
    flushing = (async () => {
      do {
        requested = false;
        if (!endpoint.enabled || signal.aborted || options.active?.() === false) return;
        const rows = store.pending(endpoint.id, 100);
        for (const row of rows) {
          if (signal.aborted) return;
          if (endpoint.type === 'httpPost') { if (!await post(row)) return; }
          else if (transport && await transport.publish(JSON.parse(row.payload) as Record<string, unknown>))
            { store.settleDelivery(row.id, 'accepted'); options.onDelivery?.(endpoint.id, row.cursor, 'accepted'); }
          else return;
        }
        if (rows.length === 100) requested = true;
      } while (requested);
    })().finally(() => { flushing = undefined; });
    return flushing;
  }
  async function postMeta(event: Record<string, unknown>) {
    const body = JSON.stringify(event);
    await fetch(endpoint.url, { method: 'POST', body, redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(endpoint.post.timeoutMs)]),
      headers: { 'Content-Type': 'application/json', 'X-Self-ID': String(options.selfId),
        ...(endpoint.accessToken ? { Authorization: 'Bearer ' + endpoint.accessToken } : {}),
        ...(endpoint.post.secret ? { 'X-Signature': 'sha1=' + createHmac('sha1', endpoint.post.secret).update(body).digest('hex') } : {}) },
    }).then(response => response.body?.cancel()).catch(() => {});
  }
  const heartbeat = endpoint.type === 'httpPost' && endpoint.enabled && endpoint.heartbeatIntervalMs > 0
    ? setInterval(() => void postMeta({ time: Math.floor(Date.now() / 1000), self_id: options.selfId,
      post_type: 'meta_event', meta_event_type: 'heartbeat', status: options.status(), interval: endpoint.heartbeatIntervalMs }), endpoint.heartbeatIntervalMs)
    : undefined;
  const run = (async () => {
    while (!signal.aborted) {
      await flush().catch(() => {});
      await delay(endpoint.reconnectIntervalMs, undefined, { signal }).catch(() => {});
    }
  })();
  return {
    async lifecycle(sub_type: 'enable' | 'disable') {
      if (!endpoint.enabled) return;
      const event = { time: Math.floor(Date.now() / 1000), self_id: options.selfId,
        post_type: 'meta_event', meta_event_type: 'lifecycle', sub_type };
      if (endpoint.type !== 'httpPost') { await transport?.publish(event); return; }
      await postMeta(event);
    },
    flush,
    address: () => transport?.address() ?? null,
    inspect: () => transport?.inspect(),
    connectedClients: () => transport?.inspect().eventConnections ?? 0,
    async close() { clearInterval(heartbeat); controller.abort(); await transport?.close(); await run; },
  };
}
