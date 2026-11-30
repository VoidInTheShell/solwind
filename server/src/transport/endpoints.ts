import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { ActionResponse } from '../contract/onebot.ts';
export interface ResourceGate { actions: number; httpRequests: number; tcpSockets: number }
export interface TransportConfig {
 host?: string; port?: number; accessToken?: string; reverseUrl?: string | null; reverseToken?: string;
 heartbeatMs?: number; reconnectMs?: number; maxConnections?: number; listen?: boolean; httpEnabled?: boolean;
 enableWebSocket?: boolean; path?: string; role?: string; reverseRole?: string; messageFormat?: string;
 maxPayloadBytes?: number; enforceHost?: boolean; resourceGate?: ResourceGate;
 contractMode?: boolean; allowQueryToken?: boolean;
}
type ConnectionState = { events: boolean; actions: number; alive: boolean; pending: Set<(success: boolean) => void> };
import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';

const MAX_PAYLOAD = 256 * 1024;
const MAX_BUFFER = 1024 * 1024;
const SEND_TIMEOUT_MS = 1000;
const has = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const requestUrl = (req: IncomingMessage) => {
  if (!req.url?.startsWith('/')) throw new Error('Invalid request target');
  // Concatenation preserves double-slash paths instead of interpreting them as
  // a scheme-relative authority that could turn an unsupported path into '/'.
  return new URL(`http://localhost${req.url}`);
};

function failure(retcode: number, message: string, request?: unknown) {
  return {
    status: 'failed', retcode, data: null, message,
    ...(object(request) && has(request, 'echo') ? { echo: request.echo } : {}),
  };
}

// Hash first so timingSafeEqual always compares equal-length buffers, even for
// malformed credentials. An explicitly supplied header ALWAYS wins over query.
function authenticated(req: IncomingMessage, url: URL, token: string, allowQuery = true) {
  if (!token) return true;
  const headers = req.rawHeaders.filter((_, i) => i % 2 === 0)
    .filter(name => name.toLowerCase() === 'authorization');
  let supplied;
  if (headers.length) {
    if (headers.length !== 1) return false;
    const match = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '');
    if (!match) return false;
    supplied = match[1];
  } else {
    if (!allowQuery) return false;
    const values = url.searchParams.getAll('access_token');
    if (values.length !== 1) return false;
    supplied = values[0];
  }
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(supplied), hash(token));
}

export function originAllowed(req: IncomingMessage) {
  // Non-browser clients need not send Origin. Browsers may connect only from
  // the exact HTTP origin named by Host (including its port), never cross-site,
  // HTTPS, wildcard, or opaque/null origins. The listener itself is plain HTTP.
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== 'string' || typeof req.headers.host !== 'string') return false;
  try {
    const expected = new URL(`http://${req.headers.host}`).origin;
    return origin === expected;
  } catch {
    return false;
  }
}

/**
 * Independent OneBot v11 transports. publish() reports at least one successful
 * ws write callback, NOT recipient/application delivery. There is no retained
 * event queue or automatic action retry; the caller owns durable buffering.
 * An empty accessToken explicitly disables inbound authentication.
 */
export async function startTransports({ config, dispatch, selfId, status, log = () => {} }: { config: TransportConfig; dispatch: (request: unknown) => Promise<ActionResponse>; selfId: number; status: () => unknown; log?: (code: string) => void }) {
  const {
    host = '127.0.0.1', port = 0, accessToken = '', reverseUrl = null,
    reverseToken = '', heartbeatMs = 15000, reconnectMs = 1000,
    maxConnections = 32, listen = true, httpEnabled = true, enableWebSocket = true,
    path = '/', role = 'Universal', reverseRole = 'Universal', messageFormat = 'array',
    maxPayloadBytes = MAX_PAYLOAD, enforceHost = false, resourceGate,
  } = config;
  const payloadLimit = config.contractMode ? maxPayloadBytes : Math.max(1024, Math.min(MAX_PAYLOAD, maxPayloadBytes));
  const basePath = path === '/' ? '' : path;
  const relativePath = (pathname: string) => !basePath ? pathname
    : pathname === basePath || pathname === `${basePath}/` ? '/'
      : pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : null;
  const safeRequestTarget = (req: IncomingMessage, url: URL) => {
    if (!enforceHost) return true;
    const rawPath = req.url!.split('?')[0];
    if (rawPath !== url.pathname || rawPath.startsWith('//') || rawPath.includes('\\')) return false;
    try {
      return rawPath.split('/').every(part => {
        const decoded = decodeURIComponent(part);
        return decoded !== '.' && decoded !== '..' && !/[\x00-\x20\x7f/\\]/.test(decoded);
      });
    } catch { return false; }
  };
  const localHostAllowed = (req: IncomingMessage) => {
    if (!enforceHost) return true;
    const port = (server.address() as AddressInfo | null)?.port;
    const address = req.socket.localAddress?.replace(/^::ffff:/, '');
    const expected = new Set([`${address?.includes(':') ? `[${address}]` : address}:${port}`]);
    if (['127.0.0.1', '::1'].includes(address ?? "")) {
      for (const local of ['localhost', '127.0.0.1', '[::1]']) expected.add(`${local}:${port}`);
    }
    return typeof req.headers.host === 'string' && expected.has(req.headers.host.toLowerCase());
  };
  const connections = new Map<WebSocket, ConnectionState>();
  const tcpSockets = new Set<Socket>();
  const inboundLimit = config.contractMode ? maxConnections : Math.max(1, Math.min(32, maxConnections));
  const reconnectDelay = config.contractMode ? reconnectMs : Math.max(10, Math.min(30000, reconnectMs));
  let inboundCount = 0;
  let activeActions = 0;
  let activeHttpRequests = 0;
  let stopped = false;
  let reverse: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let closing: Promise<void> | undefined;
  const report = (code: string) => { try { log(code); } catch { /* logging must not affect IO */ } };
  const currentStatus = () => {
    try {
      const value = status();
      return object(value) ? value : { online: false, good: false };
    } catch {
      report('transport_status_failed');
      return { online: false, good: false };
    }
  };
  const meta = (type: string, extra: Record<string, unknown> = {}) => ({
    time: Math.floor(Date.now() / 1000), self_id: selfId,
    post_type: 'meta_event', meta_event_type: type, ...extra,
  });

  function write(ws: WebSocket, serialized: string) {
    if (stopped || ws.readyState !== WebSocket.OPEN) return Promise.resolve(false);
    if (ws.bufferedAmount + Buffer.byteLength(serialized) > MAX_BUFFER) {
      ws.terminate();
      report('transport_slow_connection');
      return Promise.resolve(false);
    }
    return new Promise<boolean>(resolve => {
      let settled = false;
      const pending = connections.get(ws)?.pending;
      const finish = (success: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pending?.delete(finish);
        resolve(success);
      };
      const timer = setTimeout(() => {
        finish(false);
        ws.terminate();
      }, SEND_TIMEOUT_MS);
      timer.unref();
      pending?.add(finish);
      try { ws.send(serialized, error => finish(!error)); }
      catch { finish(false); }
    });
  }

  function send(ws: WebSocket, value: unknown) {
    try { return write(ws, JSON.stringify(value)); }
    catch { return Promise.resolve(false); }
  }

  async function action(request: unknown, state?: ConnectionState) {
    if (!object(request) || typeof request.action !== 'string' || !request.action.length
      || (has(request, 'params') && !object(request.params))) {
      return failure(1400, 'Invalid action request', request);
    }
    if (stopped || activeActions >= 32 || (resourceGate && resourceGate.actions >= 32) || (state && state.actions >= 8)) {
      return failure(1503, 'Transport busy', request);
    }
    activeActions++;
    if (resourceGate) resourceGate.actions++;
    if (state) state.actions++;
    try {
      return await dispatch(request);
    } catch {
      report('transport_dispatch_failed');
      return failure(1500, 'Action failed', request);
    } finally {
      activeActions--;
      if (resourceGate) resourceGate.actions--;
      if (state) state.actions--;
    }
  }

  function attach(ws: WebSocket, mode: string, isReverse: boolean) {
    const state: ConnectionState = { events: mode !== 'api', actions: 0, alive: true, pending: new Set() };
    connections.set(ws, state);
    ws.on('error', () => {
      for (const finish of state.pending) finish(false);
      report('transport_socket_error');
    });
    ws.on('pong', () => { state.alive = true; });
    ws.on('close', () => {
      for (const finish of state.pending) finish(false);
      connections.delete(ws);
      if (!isReverse) inboundCount--;
      report('transport_disconnected');
    });
    ws.on('message', (data, binary) => {
      if (stopped) return;
      if (binary) { ws.close(1003, 'Text JSON required'); return; }
      if (mode === 'event') return;
      let request;
      try { request = JSON.parse(data.toString()); }
      catch { void send(ws, failure(1400, 'Invalid JSON')); return; }
      // Each invocation catches its own dispatch and serialization failures.
      // Nothing is retried, including reverse actions on reconnect.
      void action(request, state).then(result => send(ws, result)).catch(() => {
        report('transport_response_failed');
      });
    });
    report('transport_connected');
    if (state.events) void send(ws, meta('lifecycle', { sub_type: 'connect' }));
  }

  function respond(res: ServerResponse, httpStatus: number, envelope: unknown) {
    if (res.destroyed || res.writableEnded) return;
    let body;
    try { body = JSON.stringify(envelope); }
    catch { body = JSON.stringify(failure(1500, 'Response encoding failed')); httpStatus = 500; }
    if (Buffer.byteLength(body) > MAX_BUFFER) {
      body = JSON.stringify(failure(1500, 'Response exceeds 1 MiB')); httpStatus = 500;
    }
    res.setTimeout(15000, () => res.destroy());
    res.writeHead(httpStatus, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  }

  const server = http.createServer(async (req, res) => {
    req.on('error', () => report('transport_request_error'));
    res.on('error', () => report('transport_response_error'));
    // Admission precedes body buffering: at most 32 * 256 KiB retained requests.
    if (activeHttpRequests >= 32 || (resourceGate && resourceGate.httpRequests >= 32)) {
      res.setHeader('Connection', 'close');
      respond(res, 503, failure(1503, 'Transport busy')); req.resume(); return;
    }
    activeHttpRequests++;
    if (resourceGate) resourceGate.httpRequests++;
    let released = false;
    const release = () => { if (!released) { released = true; activeHttpRequests--; if (resourceGate) resourceGate.httpRequests--; } };
    res.once('finish', release); res.once('close', release);
    req.setTimeout(15000, () => req.destroy());
    // Never log the URL, body, exception message or headers: they may be private.
    try {
      const url = requestUrl(req);
      const pathname = relativePath(url.pathname);
      if (!safeRequestTarget(req, url)) {
        req.resume(); respond(res, 400, failure(1400, 'Invalid request')); return;
      }
      if (!localHostAllowed(req) || (enforceHost && !originAllowed(req))) {
        req.resume(); respond(res, 403, failure(1403, 'Forbidden')); return;
      }
      if (!httpEnabled || pathname === null) {
        req.resume(); respond(res, 404, failure(1404, 'Not found')); return;
      }
      if (req.method === 'GET' && pathname === '/healthz') {
        const state = currentStatus();
        respond(res, state.good === true ? 200 : 503, {
          online: state.online === true, good: state.good === true,
        });
        return;
      }
      if (!authenticated(req, url, accessToken, config.allowQueryToken)) {
        req.resume();
        report('transport_auth_failed');
        respond(res, 401, failure(1401, 'Unauthorized'));
        return;
      }
      if (stopped) {
        req.resume();
        respond(res, 503, failure(1503, 'Transport busy'));
        return;
      }
      const match = /^\/([^/]+)\/?$/.exec(pathname);
      if (!['GET', 'POST'].includes(req.method ?? "")
        || (req.method === 'GET' && !match)
        || (pathname !== '/' && !match)) {
        req.resume();
        respond(res, 404, failure(1404, 'Not found'));
        return;
      }
      let request;
      if (req.method === 'GET') {
        const params = Object.fromEntries(url.searchParams);
        delete params.access_token;
        request = { action: decodeURIComponent(match![1]), params };
      } else {
        let size = 0;
        const chunks: Buffer[] = [];
        const body = await new Promise<string | null>((resolve, reject) => {
          const cleanup = () => {
            req.off('data', data); req.off('end', end);
            req.off('error', error); req.off('aborted', aborted);
          };
          const error = () => { cleanup(); reject(new Error('request_read')); };
          const aborted = error;
          const end = () => { cleanup(); resolve(Buffer.concat(chunks).toString('utf8')); };
          const data = (chunk: Buffer) => {
            size += chunk.length;
            if (size > payloadLimit) {
              cleanup();
              // Drain rather than destroying before the 413 response can flush.
              req.resume();
              resolve(null);
            } else chunks.push(chunk);
          };
          req.on('data', data); req.once('end', end);
          req.once('error', error); req.once('aborted', aborted);
        });
        if (body === null) { respond(res, 413, failure(1400, 'Body too large')); return; }
        let parsed;
        try { parsed = JSON.parse(body); }
        catch { respond(res, 400, failure(1400, 'Invalid JSON')); return; }
        request = match ? { action: decodeURIComponent(match![1]), params: parsed } : parsed;
      }
      const result = await action(request);
      respond(res, result?.retcode === 1400 ? 400 : result?.retcode === 1503 ? 503 : 200, result);
    } catch {
      report('transport_http_failed');
      req.resume();
      respond(res, 400, failure(1400, 'Invalid request'));
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.on('connection', socket => {
    if (tcpSockets.size >= 128 || (resourceGate && resourceGate.tcpSockets >= 128)) { socket.destroy(); return; }
    tcpSockets.add(socket);
    if (resourceGate) resourceGate.tcpSockets++;
    socket.on('error', () => report('transport_tcp_error'));
    socket.once('close', () => { tcpSockets.delete(socket); if (resourceGate) resourceGate.tcpSockets--; });
  });
  server.on('clientError', (_error, socket) => {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  const wss = new WebSocketServer({
    noServer: true, clientTracking: false, perMessageDeflate: false, maxPayload: payloadLimit,
  });
  wss.on('error', () => report('transport_server_error'));
  function rejectUpgrade(socket: Duplex, code: number, message: string) {
    socket.end(`HTTP/1.1 ${code} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
  server.on('upgrade', (req, socket, head) => {
    try {
      const url = requestUrl(req);
      const pathname = relativePath(url.pathname);
      const match = pathname === null ? null : /^\/(?:(api|event)\/?)?$/.exec(pathname);
      if (!safeRequestTarget(req, url)) { rejectUpgrade(socket, 400, 'Bad Request'); return; }
      if (!enableWebSocket || !match || (role !== 'Universal' && match[1])) { rejectUpgrade(socket, 404, 'Not Found'); return; }
      if (!localHostAllowed(req)) { rejectUpgrade(socket, 403, 'Forbidden'); return; }
      if (!authenticated(req, url, accessToken, config.allowQueryToken)) { report('transport_auth_failed'); rejectUpgrade(socket, 401, 'Unauthorized'); return; }
      if (!originAllowed(req)) { rejectUpgrade(socket, 403, 'Forbidden'); return; }
      if (stopped || inboundCount >= inboundLimit) { rejectUpgrade(socket, 503, 'Busy'); return; }
      wss.handleUpgrade(req, socket, head, ws => {
        inboundCount++;
        attach(ws, match[1] ?? role.toLowerCase(), false);
      });
    } catch { rejectUpgrade(socket, 400, 'Bad Request'); }
  });

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connectReverse();
    }, reconnectDelay);
    reconnectTimer.unref();
  };
  function connectReverse() {
    if (stopped || !reverseUrl) return;
    let ws;
    try {
      ws = new WebSocket(reverseUrl, {
        headers: {
          'X-Self-ID': String(selfId), 'X-Client-Role': reverseRole,
          ...(reverseToken ? { Authorization: `Bearer ${reverseToken}` } : {}),
        },
        perMessageDeflate: false, maxPayload: payloadLimit,
        handshakeTimeout: 10000, followRedirects: false, rejectUnauthorized: true,
      });
    } catch {
      report('transport_reverse_constructor_failed');
      scheduleReconnect();
      return;
    }
    reverse = ws;
    // Observe errors even before open (failed handshakes and shutdown included).
    ws.on('error', (error: Error) => report(/Unexpected server response: 40[13]\b/.test(error.message) ? 'transport_auth_failed' : 'transport_reverse_error'));
    ws.once('close', () => {
      if (reverse === ws) reverse = null;
      scheduleReconnect();
    });
    ws.once('open', () => {
      if (stopped) { ws.close(1001, 'Shutdown'); return; }
      attach(ws, reverseRole.toLowerCase(), true);
    });
  }

  try {
    if (listen) await new Promise<void>((resolve, reject) => {
      const error = (err: Error) => { server.off('listening', listening); reject(err); };
      const listening = () => { server.off('error', error); resolve(); };
      server.once('error', error); server.once('listening', listening);
      server.listen(port, host);
    });
  } catch (error) {
    wss.close();
    throw error;
  }
  server.on('error', () => report('transport_server_error'));
  if (!config.contractMode || heartbeatMs > 0) heartbeatTimer = setInterval(() => {
    let heartbeat;
    for (const [ws, state] of connections) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (!state.alive) { ws.terminate(); continue; }
      state.alive = false;
      try { ws.ping(undefined, undefined, error => { if (error) ws.terminate(); }); }
      catch { ws.terminate(); continue; }
      if (state.events) {
        heartbeat ??= meta('heartbeat', { status: currentStatus(), interval: heartbeatMs });
        void send(ws, heartbeat);
      }
    }
  }, Math.max(1, heartbeatMs));
  heartbeatTimer?.unref();
  connectReverse();

  return {
    address: () => server.address() as AddressInfo | null,
    inspect: () => ({
      listening: server.listening && !stopped,
      inboundConnections: inboundCount,
      eventConnections: [...connections].filter(([ws, state]) => state.events && ws.readyState === WebSocket.OPEN).length,
      reverseState: !reverseUrl ? 'disabled' : stopped ? 'stopped'
        : reverse?.readyState === WebSocket.OPEN ? 'open' : 'connecting',
      activeActions, activeHttpRequests,
    }),
    async publish(event: Record<string, unknown>) {
      if (stopped) return false;
      let serialized;
      try {
        const shaped = messageFormat === 'string' &&
          ['message', 'message_sent'].includes(event?.post_type as string) && Array.isArray(event.message)
          ? { ...event, message: typeof event.raw_message === 'string' ? event.raw_message : '' } : event;
        serialized = JSON.stringify(shaped);
      } catch { return false; }
      if (typeof serialized !== 'string') return false;
      const results = await Promise.all([...connections]
        .filter(([, state]) => state.events)
        .map(([ws]) => write(ws, serialized)));
      return results.some(Boolean);
    },
    close() {
      if (closing) return closing;
      stopped = true;
      clearInterval(heartbeatTimer);
      clearTimeout(reconnectTimer);
      closing = new Promise<void>(resolve => {
        const sockets = new Set(connections.keys());
        if (reverse) sockets.add(reverse);
        let httpClosed = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {
          if (!httpClosed || [...sockets].some(ws => ws.readyState !== WebSocket.CLOSED)) return;
          clearTimeout(timer);
          wss.close();
          resolve();
        };
        for (const ws of sockets) ws.once('close', finish);
        timer = setTimeout(() => {
          for (const ws of sockets) ws.terminate();
          for (const socket of tcpSockets) socket.destroy();
          // Force shutdown is bounded even if a peer never finishes a handshake.
          wss.close();
          resolve();
        }, 1000);
        server.close(() => { httpClosed = true; finish(); });
        server.closeIdleConnections();
        for (const ws of sockets) {
          if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
          else if (ws.readyState === WebSocket.OPEN) ws.close(1001, 'Shutdown');
        }
        finish();
      });
      return closing;
    },
  };
}
