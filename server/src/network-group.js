import http from 'node:http';
import https from 'node:https';
import { createHash, createHmac } from 'node:crypto';
import { startTransports } from './transports.js';
import { NETWORK_LIMITS, validateNetworks } from './settings.js';

const safeCode = (code, name) => Object.assign(new Error('Network startup failed'), { code, networkId: name });
function serialized(event, format) {
  return JSON.stringify(format === 'string' && ['message', 'message_sent'].includes(event?.post_type) && Array.isArray(event.message)
    ? { ...event, message: typeof event.raw_message === 'string' ? event.raw_message : '' } : event);
}

/** One-shot POST reporter. The attempt guard is checked before any IO. Response
 * bodies are never executed, retained or logged, and redirects never followed. */
function postReporter(entry, selfId, report, gate, store) {
  const requests = new Set();
  const pendingOperations = new Set();
  const attempts = new Map();
  let closed = false, active = 0, accepted = 0, failed = 0, lastCode = null, lastOutcome = 'never', lastAttemptAt = null;
  async function publish(event, { eventId } = {}) {
    if (closed || active >= 1 || gate.posts >= NETWORK_LIMITS.maxConcurrentPosts) return false;
    let body;
    try { body = serialized(event, entry.messageFormat); } catch { return false; }
    if (typeof body !== 'string' || Buffer.byteLength(body) > NETWORK_LIMITS.maxBufferBytes) return false;
    const payloadHash = createHash('sha256').update(body).digest('hex');
    const key = eventId ?? payloadHash;
    if (store) {
      let claim;
      try { claim = store.claimEventPost(entry.id, eventId, payloadHash); }
      catch { lastCode = 'post_claim_failed'; lastOutcome = 'unknown'; report(lastCode); return false; }
      if (!claim.claimed) {
        lastOutcome = claim.state;
        lastCode = claim.state === 'accepted' ? null : 'post_attempt_not_replayed';
        return claim.state === 'accepted';
      }
    } else {
      if (attempts.has(key)) {
        const old = attempts.get(key);
        if (old.hash !== payloadHash) { lastCode = 'post_claim_failed'; return false; }
        return old.accepted;
      }
      // Standalone embedding without Store is scoped to this runtime only.
      if (attempts.size >= 100000) { lastCode = 'post_attempt_capacity'; return false; }
      attempts.set(key, { hash: payloadHash, accepted: false });
    }
    active++; gate.posts++;
    lastOutcome = 'pending'; lastAttemptAt = new Date().toISOString();
    let outcome = 'unknown';
    const result = await new Promise(resolve => {
      let request, settled = false;
      const done = (ok, code) => {
        if (settled) return;
        settled = true; clearTimeout(timer); requests.delete(request);
        active--; gate.posts--; lastCode = code;
        outcome = ok ? 'accepted' : code === 'post_rejected' ? 'failed' : 'unknown';
        lastOutcome = outcome;
        if (ok) accepted++; else { failed++; report(code); }
        resolve(ok);
      };
      const timer = setTimeout(() => { done(false, 'post_timeout'); request?.destroy(); }, entry.timeoutMs);
      timer.unref();
      try {
        const url = new URL(entry.url);
        const client = url.protocol === 'https:' ? https : http;
        request = client.request(url, { method: 'POST', agent: false, rejectUnauthorized: true,
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
            'X-Self-ID': String(selfId), 'User-Agent': 'agent-wechat-onebot',
            ...(entry.accessToken ? { 'X-Signature': `sha1=${createHmac('sha1', entry.accessToken).update(body).digest('hex')}` } : {}) } }, response => {
          let bytes = 0;
          response.on('error', () => done(false, 'post_response_failed'));
          response.on('aborted', () => done(false, 'post_response_failed'));
          response.on('data', chunk => {
            bytes += chunk.length;
            if (bytes > NETWORK_LIMITS.maxPostResponseBytes) {
              done(false, 'post_response_too_large'); response.destroy(); request.destroy();
            }
          });
          response.on('end', () => done(response.statusCode >= 200 && response.statusCode < 300,
            response.statusCode >= 200 && response.statusCode < 300 ? null : 'post_rejected'));
        });
        requests.add(request);
        request.on('error', () => done(false, 'post_failed'));
        request.end(body);
      } catch { done(false, 'post_failed'); request?.destroy(); }
    });
    if (store) {
      try { store.settleEventPost(entry.id, eventId, payloadHash, outcome); }
      catch { lastCode = 'post_settle_failed'; lastOutcome = 'unknown'; report(lastCode); return false; }
    } else attempts.set(key, { hash: payloadHash, accepted: result });
    return result;
  }
  return {
    publish(event, context) {
      const operation = publish(event, context);
      pendingOperations.add(operation);
      operation.then(() => pendingOperations.delete(operation), () => pendingOperations.delete(operation));
      return operation;
    },
    inspect: () => ({ listening: false, inboundConnections: 0, eventConnections: 0,
      configuredPostEndpoints: closed ? 0 : 1,
      reverseState: 'disabled', activeActions: 0, activeHttpRequests: 0,
      activePosts: active, acceptedPosts: accepted, failedPosts: failed, lastCode, lastOutcome, lastAttemptAt }),
    address: () => null,
    async close() {
      closed = true;
      for (const request of requests) request.destroy();
      await Promise.allSettled(pendingOperations);
    },
  };
}

/** Acquire a complete independent network group or release every newly acquired
 * resource. Legacy startTransports is unchanged unless new options are supplied. */
export async function startNetworkGroup({ config, dispatch, selfId, status, log = () => {}, signal, store }) {
  const networks = validateNetworks(config.networks ?? {}, { allowEphemeralPorts: true });
  const heartbeatMs = config.heartbeatMs ?? 15000;
  if (!Number.isSafeInteger(heartbeatMs) || heartbeatMs < 1000 || heartbeatMs > 120000) throw safeCode('invalid_settings');
  const entries = Object.entries(networks).flatMap(([type, list]) => list.map(entry => ({ ...entry, type })));
  const acquired = [], gate = { actions: 0, posts: 0, httpRequests: 0, tcpSockets: 0 };
  let closed = false, closing;
  const report = code => { try { log(code); } catch { /* diagnostics cannot affect transport */ } };
  const abortCheck = () => { if (signal?.aborted) throw safeCode('aborted'); };
  const guardedDispatch = async request => {
    if (closed) return { status: 'failed', retcode: 1503, data: null, message: 'Transport busy',
      ...(Object.hasOwn(request, 'echo') ? { echo: request.echo } : {}) };
    return dispatch(request);
  };
  async function close() {
    if (closing) return closing;
    closed = true; signal?.removeEventListener('abort', onAbort);
    closing = Promise.allSettled(acquired.map(({ runtime }) => runtime.close())).then(() => {});
    return closing;
  }
  const onAbort = () => { void close(); };
  try {
    abortCheck();
    for (const entry of entries) {
      if (!entry.enabled) continue;
      abortCheck();
      let runtime;
      if (entry.type === 'httpClients') runtime = postReporter(entry, selfId, report, gate, store);
      else {
        const reverse = entry.type === 'wsClients';
        runtime = await startTransports({ config: { ...entry, heartbeatMs, enforceHost: true, resourceGate: gate,
          listen: !reverse, httpEnabled: entry.type === 'httpServers',
          enableWebSocket: entry.type === 'wsServers' || entry.enableWebSocket === true,
          ...(reverse ? { reverseUrl: entry.url, reverseToken: entry.accessToken,
            reverseRole: entry.role, reconnectMs: entry.reconnectIntervalMs } : {}) },
        dispatch: guardedDispatch, selfId, status, log: report });
      }
      acquired.push({ entry, runtime });
      abortCheck();
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  } catch (error) {
    await close();
    throw safeCode(error?.code === 'aborted' ? 'aborted' : 'network_start_failed', entries.find(e => e.enabled && !acquired.some(a => a.entry.id === e.id))?.id);
  }
  return {
    address: () => acquired.find(({ runtime }) => runtime.address())?.runtime.address() ?? null,
    inspect() {
      const facts = entries.map(entry => {
        const runtime = acquired.find(item => item.entry.id === entry.id)?.runtime;
        const facts = runtime?.inspect() ?? { listening: false, inboundConnections: 0, eventConnections: 0,
          reverseState: 'disabled', activeActions: 0, activeHttpRequests: 0 };
        const address = runtime?.address();
        return { id: entry.id, name: entry.name, type: entry.type,
          authenticationConfigured: entry.type !== 'httpClients' && Boolean(entry.accessToken),
          signatureConfigured: entry.type === 'httpClients' && Boolean(entry.accessToken),
          messageFormat: entry.messageFormat,
          configuredEnabled: entry.enabled,
          state: closed ? 'stopped' : !entry.enabled ? 'disabled' : entry.type === 'wsClients' ? facts.reverseState
            : entry.type === 'httpClients' ? ['failed', 'unknown'].includes(facts.lastOutcome) ? 'degraded' : 'configured'
              : facts.listening ? 'running' : 'error',
          ...(address ? { address: { address: address.address, port: address.port } } : {}),
          ...(entry.role ? { role: entry.role } : {}), ...facts };
      });
      const sum = field => facts.reduce((n, f) => n + (f[field] ?? 0), 0);
      const reverse = facts.filter(f => f.type === 'wsClients' && f.state !== 'disabled');
      return { listening: facts.some(f => f.listening), inboundConnections: sum('inboundConnections'),
        eventConnections: sum('eventConnections'), reverseState: closed ? 'stopped' : !reverse.length ? 'disabled'
          : reverse.every(f => f.reverseState === 'open') ? 'open' : 'connecting',
        activeActions: gate.actions, activeHttpRequests: sum('activeHttpRequests'),
        configuredPostEndpoints: sum('configuredPostEndpoints'), networks: facts, limits: NETWORK_LIMITS,
        ...(store && !closed ? { postAttempts: store.eventPostStats() } : {}) };
    },
    async publish(event, context = {}) {
      if (closed) return false;
      const results = await Promise.all(acquired.map(({ runtime }) => runtime.publish(event, context).catch(() => false)));
      return results.some(Boolean);
    },
    close,
  };
}
