import type { IncomingMessage, ServerResponse, OutgoingHttpHeaders, Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
type Settings = ReturnType<ManagerSettings['effective']>;
type Account = Awaited<ReturnType<ManagerNative['account']>>;
type Gateway = Pick<Awaited<ReturnType<typeof defaultStartGateway>>, 'close' | 'inspect'>;
interface ManagerOptions { signal?: AbortSignal; bundledNative?: boolean; dataRoot?: string; webRoot?: string; host?: string; port?: number; env?: NodeJS.ProcessEnv; bootstrapToken?: string; now?: () => number; monitorIntervalMs?: number; allowEphemeralPorts?: boolean; log?: (code: string) => void; startGateway?: (config: Parameters<typeof defaultStartGateway>[0], options: Parameters<typeof defaultStartGateway>[1]) => Promise<Gateway> }
import http from 'node:http';
import { isIP } from 'node:net';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { startGateway as defaultStartGateway } from '../runtime/gateway.ts';
import { settingsToGateway, NETWORK_LIMITS } from '../config/legacy.ts';
import { ManagerStorage, ManagerError, fail, safeInteger, shape } from '../runtime/private-files.ts';
import { ManagerSettings } from '../config/legacy-settings.ts';
import { ManagerPreferences } from '../config/legacy-preferences.ts';
import { ManagerAuth } from './auth.ts';
import { ManagerNative, ManagerNativeError } from '../native/manager-client.ts';
import { ManagerLogin } from './login.ts';
import { ManagerClient } from '../runtime/client.ts';
import { ManagerInbox } from './legacy-inbox.ts';

const CONTENT: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json' };
const PUBLIC_CODES = new Set(['native_unavailable', 'native_timeout', 'backend_identity_mismatch', 'binding_mismatch', 'event_cursor_expired',
  'auth_required', 'forbidden', 'unauthorized', 'operation_in_progress', 'native_invalid_response', 'outbox_full', 'store_locked',
  'native_stream_interrupted', 'native_status_unavailable', 'native_stream_closed', 'initial_cursor_seeded_history_skipped',
  'network_start_failed', 'invalid_network_config', 'unsafe_path', 'outbox_write_failed', 'aborted']);
const codeOf = (error: { code?: string } | null | undefined) => PUBLIC_CODES.has(error?.code ?? "") ? error!.code! : 'gateway_start_failed';
const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
function security(res: ServerResponse) {
  res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', csp); res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}
function json(res: ServerResponse, status: number, value: unknown, headers: OutgoingHttpHeaders = {}) {
  if (res.destroyed || res.writableEnded) return;
  const bytes = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': bytes.length, ...headers }); res.end(bytes);
}
async function body(req: IncomingMessage) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) fail('json_required', 400);
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') fail('invalid_request');
  const chunks = []; let size = 0;
  for await (const bytes of req) {
    if ((size += bytes.length) > 262144) fail('request_too_large', 400);
    chunks.push(bytes);
  }
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { fail('invalid_json'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('invalid_request');
  return value as Record<string, unknown>;
}
function query(url: URL, allowed: string[]) {
  const keys = [...url.searchParams.keys()];
  if (keys.some(key => !allowed.includes(key)) || new Set(keys).size !== keys.length) fail('invalid_request');
}
function decimal<T extends number | null>(value: string | null, fallback: T, min: number, max: number): number | T {
  if (value === null) return fallback;
  if (!/^(0|[1-9]\d*)$/.test(value)) fail('invalid_request');
  return safeInteger(Number(value), min, max);
}
function safeInspection(value: unknown, secrets: string[]) {
  const keys = new Set(['startedAt', 'closed', 'halted', 'status', 'online', 'good', 'wechat', 'pending_events', 'last_error', 'storage', 'transport',
    'cursor', 'pendingEvents', 'mappedUsers', 'mappedGroups', 'mappedMessages', 'sendIntents', 'sendStates',
    'listening', 'inboundConnections', 'eventConnections', 'reverseState', 'activeActions', 'activeHttpRequests',
    'networks', 'id', 'name', 'kind', 'enabled', 'state', 'code', 'host', 'port', 'path', 'role', 'lastError',
    'connections', 'activePosts', 'lastStatus', 'lastAttemptAt', 'lastSuccessAt', 'address', 'family', 'eventTransports',
    'accepted', 'queued', 'submitting', 'unknown', 'failed', 'cancelled', 'needs_review', 'pending', 'total',
    'httpServers', 'httpClients', 'wsServers', 'wsClients', 'activeConnections', 'connected', 'nextRetryAt',
    'type', 'authenticationConfigured', 'signatureConfigured', 'messageFormat', 'configuredEnabled', 'configuredPostEndpoints',
    'acceptedPosts', 'failedPosts', 'lastCode', 'lastOutcome', 'limits', ...Object.keys(NETWORK_LIMITS)]);
  function visit(item: unknown, depth = 0): unknown {
    if (depth > 8) return null;
    if (item === null || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) return item;
    if (typeof item === 'string') {
      if (item.length > 256 || /[\x00-\x1f\x7f]/.test(item) || secrets.some(secret => secret && item.includes(secret))) return null;
      return item;
    }
    if (Array.isArray(item)) return item.slice(0, 32).map(value => visit(value, depth + 1));
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).filter(([key]) => keys.has(key)).map(([key, value]) => [key, visit(value, depth + 1)]));
    return null;
  }
  return visit(value);
}
function secretValues(config: Settings) {
  return [config.native.token, ...Object.values(config.onebot.networks).flat().map(entry => entry.accessToken)].filter(Boolean);
}

export async function startManager(options: ManagerOptions = {}) {
  const { signal: externalSignal } = options;
  const managed = options.bundledNative === true;
  if (externalSignal?.aborted) fail('aborted', 503);
  const storage = new ManagerStorage(options.dataRoot ?? './data');
  const controller = new AbortController();
  let server!: Server, auth!: ManagerAuth, settings: ManagerSettings, preferences: ManagerPreferences, login: ManagerLogin, bundledClient: ManagerClient, inbox: ManagerInbox, closed = false, closing: Promise<void> | undefined, transition = false, authTransition = false;
  let gateway: Gateway | null = null, gatewayController: AbortController | undefined, gatewayState = 'unconfigured', gatewayCode: string | undefined, effectiveRevision: number | null = null, appliedConfig: Settings | null = null;
  let applyErrors: { code: string }[] = [], nativeState: { configured: boolean; reachable: boolean; account: Account | null; serverId?: string; apiVersion?: number; code?: string } = { configured: false, reachable: false, account: null }, logId = 0;
  let automaticAllowed = true, automaticAttempt: string | null = null, monitorTimer: ReturnType<typeof setInterval> | undefined;
  const logs: { id: number; time: string; level: string; code: string }[] = [], inflight = new Set<Promise<unknown>>(), sockets = new Set<Socket>();
  const startGateway = options.startGateway ?? defaultStartGateway;
  const now = options.now ?? Date.now;
  const log = (code: string | null, level = 'info') => {
    const config = settings?.effective();
    const secrets = config ? secretValues(config) : [];
    if (typeof code !== 'string' || !/^[a-z][a-z0-9_]{0,79}$/.test(code) || secrets.some(secret => code!.includes(secret))) code = 'runtime_error';
    const order: Record<string, number> = { debug: 0, info: 1, warn: 2, error: 3 };
    if (order[level] < order[config?.system.logLevel ?? 'info']) return;
    const item = { id: ++logId, time: new Date(now()).toISOString(), level, code: code! };
    logs.push(item);
    while (logs.length > (config?.system.logMaxEntries ?? 1000)) logs.shift();
    try { options.log?.(code!); } catch { /* Logging is not lifecycle authority. */ }
  };
  const client = (config: Settings) => new ManagerNative({ url: config.native.url, token: config.native.token,
    timeoutMs: config.native.requestTimeoutMs, signal: controller.signal });
  const bindRestart = () => !!settings && (settings.effective().system.host !== bound.host || settings.effective().system.port !== bound.configuredPort);
  const restartRequired = () => bindRestart() || !appliedConfig || !isDeepStrictEqual(settings.effective(), appliedConfig);
  const result = (saved: boolean) => ({ saved, applied: effectiveRevision === settings.revision && !applyErrors.length && !bindRestart(),
    restartRequired: restartRequired(), revision: settings.revision, effectiveRevision, errors: structuredClone(applyErrors) });
  async function exclusive<T>(operation: () => Promise<T>, authentication = false): Promise<T> {
    if ((authentication ? authTransition : transition) || closed) fail('operation_in_progress', 409);
    if (authentication) authTransition = true; else transition = true;
    try { return await operation(); } finally { if (authentication) authTransition = false; else transition = false; }
  }
  async function probe(config: Settings, account = true) {
    nativeState = { configured: !!config.native.token, reachable: false, account: null };
    if (!config.native.token) return nativeState;
    try {
      const native = client(config), status = await native.status();
      nativeState = { configured: true, reachable: true, ...status, account: null };
      if (account && config.native.accountId) nativeState.account = await native.account(config.native.accountId);
    } catch (error) { nativeState.code = error instanceof ManagerError ? error!.code! : 'native_unavailable'; }
    return nativeState;
  }
  async function stopGateway() {
    gatewayController?.abort();
    if (gateway) { const previous = gateway; gateway = null; await previous.close(); }
    gatewayState = 'stopped'; gatewayCode = undefined;
    log('gateway_stopped');
  }
  async function apply(saved = false, force = false) {
    if (login?.blocking()) fail('operation_in_progress', 409);
    const config = settings.effective();
    applyErrors = [];
    await stopGateway();
    await probe(config);
    if (!config.native.token || !config.native.accountId) {
      gatewayState = 'unconfigured'; gatewayCode = 'native_unconfigured';
      applyErrors = [{ code: 'native_unconfigured' }]; return result(saved);
    }
    if (!nativeState.reachable || nativeState.code) {
      gatewayState = 'blocked'; gatewayCode = nativeState.code ?? 'native_unavailable';
      applyErrors = [{ code: gatewayCode }]; return result(saved);
    }
    const managedClient = managed ? await bundledClient.summary() : null;
    if ((managed && managedClient!.state !== 'online') || !nativeState.account?.authenticated || nativeState.account.connection !== 'online' || !nativeState.account.ownUsername) {
      gatewayState = 'blocked'; gatewayCode = managedClient?.code ?? 'auth_required'; applyErrors = [{ code: gatewayCode }]; return result(saved);
    }
    if (!config.gateway.autoStart && !force) {
      gatewayState = 'stopped'; appliedConfig = structuredClone(config); effectiveRevision = settings.revision; return result(saved);
    }
    automaticAttempt = `${settings.revision}:${nativeState.serverId}:${nativeState.account.ownUsername}`;
    gatewayState = 'starting';
    gatewayController = new AbortController();
    try {
      gateway = await startGateway(settingsToGateway(config, { dataRoot: storage.root, allowEphemeralPorts: options.allowEphemeralPorts === true }),
        { signal: AbortSignal.any([controller.signal, gatewayController.signal]), log: value => log(value, 'warn') });
      if (closed || controller.signal.aborted) { await stopGateway(); return result(saved); }
      gatewayState = 'running'; gatewayCode = undefined;
      appliedConfig = structuredClone(config); effectiveRevision = settings.revision; log('gateway_started');
    } catch (error) {
      gateway = null; gatewayState = ['binding_mismatch', 'backend_identity_mismatch', 'event_cursor_expired'].includes((error as { code: string }).code) ? 'blocked' : 'error';
      gatewayCode = codeOf(error as { code?: string }); applyErrors = [{ code: gatewayCode }]; log(gatewayCode, 'error');
    }
    return result(saved);
  }
  let bound: { host: string; port: number; configuredPort: number };
  async function status() {
    const config = settings.effective();
    await probe(config);
    let inspection: Record<string, unknown> | null = null;
    if (gateway) {
      try {
        inspection = safeInspection(gateway.inspect(), secretValues(config)) as Record<string, unknown>;
        if (inspection?.halted) { gatewayState = 'blocked'; gatewayCode = PUBLIC_CODES.has(inspection.halted as string) ? inspection.halted as string : 'gateway_halted'; }
      } catch { gatewayCode = 'gateway_inspection_failed'; }
    }
    const managedClient = managed ? await bundledClient.summary() : null;
    const phase = !auth.initialized ? 'administrator' : managed && managedClient!.state !== 'online' ? 'wechat-login' :
      !nativeState.reachable ? 'native' : !config.native.accountId || !nativeState.account ? 'account' :
      !nativeState.account.authenticated || nativeState.account.connection !== 'online' ? 'wechat-login' :
        !Object.values(config.onebot.networks).some(entries => entries.some(entry => entry.enabled)) ? 'onebot' : 'ready';
    return { managed, time: new Date(now()).toISOString(), setup: { phase, nextAction: phase === 'ready' ? 'none' : phase },
      native: nativeState, gateway: { state: gatewayState, ...(gatewayCode ? { code: gatewayCode } : {}), inspection },
      system: { version: '0.1.0', nodeVersion: process.version, platform: process.platform, uptimeSeconds: Math.floor(process.uptime()),
        memory: { rss: process.memoryUsage().rss, heapUsed: process.memoryUsage().heapUsed }, listening: { host: bound.host, port: bound.port }, restartRequired: restartRequired() },
      config: { revision: settings.revision, effectiveRevision } };
  }
  function validateRequest(req: IncomingMessage) {
    const allowedHosts = new Set([`${bound.host === '::1' ? '[::1]' : bound.host}:${bound.port}`]);
    if (bound.host === '127.0.0.1' || bound.host === '0.0.0.0') { allowedHosts.add(`127.0.0.1:${bound.port}`); allowedHosts.add(`localhost:${bound.port}`); }
    if (bound.host === '::1') allowedHosts.add(`localhost:${bound.port}`);
    // A wildcard listener also accepts the numeric interface reached by this
    // connection. Never authorize arbitrary DNS names or forwarded headers.
    if (bound.host === '0.0.0.0' && isIP(req.socket.localAddress ?? "") === 4) {
      allowedHosts.add(`${req.socket.localAddress}:${bound.port}`);
    }
    const host = req.headers.host;
    if (typeof host !== 'string' || !allowedHosts.has(host.toLowerCase()) || req.rawHeaders.filter((v, i) => i % 2 === 0 && v.toLowerCase() === 'host').length !== 1) fail('host_rejected', 403);
    const origin = req.headers.origin;
    if (origin !== undefined && (typeof origin !== 'string' || origin !== `http://${host}`)) fail('origin_rejected', 403);
    if (!['GET', 'HEAD'].includes(req.method ?? "") && origin === undefined) fail('origin_rejected', 403);
    if (req.headers['sec-fetch-site'] === 'cross-site') fail('origin_rejected', 403);
    // Forwarded headers never change origin, peer, cookie security or authority.
  }
  async function staticFile(req: IncomingMessage, res: ServerResponse, path: string) {
    if (!['GET', 'HEAD'].includes(req.method ?? "")) fail('not_found', 404);
    const webRoot = resolve(options.webRoot ?? join(dirname(fileURLToPath(import.meta.url)), '../../webui/dist'));
    let decoded;
    try { decoded = decodeURIComponent(path); } catch { fail('not_found', 404); }
    if (decoded.includes('\\') || decoded.includes('\0') || decoded.split('/').some(value => value === '.' || value === '..') || decoded.startsWith('//')) fail('not_found', 404);
    let target = resolve(webRoot, `.${decoded}`);
    const rel = relative(webRoot, target);
    if (rel.startsWith('..') || isAbsolute(rel)) fail('not_found', 404);
    if (!extname(decoded)) target = join(webRoot, 'index.html');
    const type = CONTENT[extname(target)];
    if (!type) fail('not_found', 404);
    try {
      const canonicalRoot = realpathSync(webRoot), canonical = realpathSync(target), relativePath = relative(canonicalRoot, canonical);
      if (relativePath.startsWith('..') || isAbsolute(relativePath)) fail('not_found', 404);
      const stat = lstatSync(target);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) fail('not_found', 404);
      const bytes = readFileSync(target);
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': bytes.length }); res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch (error) { if (error instanceof ManagerError) throw error; fail('ui_unavailable', 503); }
  }
  async function route(req: IncomingMessage, res: ServerResponse) {
    validateRequest(req);
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || /[\\\x00-\x20\x7f]/.test(req.url)) fail('invalid_request');
    const rawPath = req.url.split('?')[0];
    let decoded;
    try { decoded = decodeURIComponent(rawPath); } catch { fail('invalid_request'); }
    if (decoded.split('/').some(part => part === '.' || part === '..') || decoded.includes('\\')) fail('not_found', 404);
    const url = new URL(`http://manager.invalid${req.url}`), path = url.pathname, method = req.method;
    if (!path.startsWith('/api/')) return staticFile(req, res, rawPath);
    const session = auth.session(req);
    if (method === 'GET' && path === '/api/session') { query(url, []); return json(res, 200, { managed, initialized: auth.initialized, authenticated: !!session, ...(session ? { csrfToken: session.csrf } : {}) }); }
    const publicAuth = method === 'POST' && ['/api/session/bootstrap', '/api/session/login'].includes(path);
    if (!publicAuth && !session) fail('unauthenticated', 401);
    query(url, path === '/api/logs' ? ['after', 'limit'] : path === '/api/login/qr' ? ['attemptId', 'generation'] : path === '/api/client/messages' ? ['limit'] : []);
    if (method === 'GET') {
      if (path === '/api/config') return json(res, 200, settings.public(effectiveRevision, restartRequired(), applyErrors));
      if (path === '/api/preferences') return json(res, 200, preferences.get());
      if (path === '/api/status') return json(res, 200, await status());
      if (path === '/api/client') return exclusive(async () => json(res, 200, managed ? await bundledClient.summary() : { managed: false }));
      if (path === '/api/client/profile') return json(res, 200, await inbox.profile());
      if (path === '/api/client/messages') return json(res, 200, await inbox.messages(decimal(url.searchParams.get('limit'), 50, 1, 100)));
      if (path === '/api/client/avatar') {
        const image = await inbox.avatar();
        res.writeHead(200, { 'Content-Type': image.contentType, 'Content-Length': image.bytes.length }); res.end(image.bytes); return;
      }
      if (path === '/api/accounts') {
        if (managed) return exclusive(async () => { const account = await login.managedAccount(); return json(res, 200, { items: account ? [account] : [], selectedAccountId: 'default' }); });
        const config = settings.effective(); await client(config).status(); return json(res, 200, { items: await client(config).accounts(), selectedAccountId: config.native.accountId });
      }
      if (path === '/api/login') return exclusive(async () => {
        if (managed && !await login.managedAccount()) return json(res, 200, login.snapshot(login.active()));
        return json(res, 200, await login.get());
      });
      if (path === '/api/login/qr') {
        const generation = decimal(url.searchParams.get('generation'), null, 1, 4), id = url.searchParams.get('attemptId');
        if (generation === null || !id) fail('invalid_request');
        return exclusive(async () => {
          if (managed && !await login.managedAccount()) fail('managed_account_missing', 409);
          const bytes = await login.qr(id, generation);
          res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': bytes.length }); res.end(bytes);
        });
      }
      if (path === '/api/logs') {
        const after = decimal(url.searchParams.get('after'), 0, 0, Number.MAX_SAFE_INTEGER), limit = decimal(url.searchParams.get('limit'), 200, 1, 500);
        const items = logs.filter(item => item.id > after).slice(0, limit);
        return json(res, 200, { items, nextCursor: items.at(-1)?.id ?? after, truncated: !!logs.length && after < logs[0].id - 1 });
      }
      if (path === '/api/capabilities') return json(res, 200, { supported: ['admin-session', 'configuration', 'preferences', 'native-accounts', 'native-qr-login', 'gateway-supervision', 'http-server', 'ws-server', 'ws-client', 'http-event-post'],
        unsupported: [{ id: 'reportSelfMessage', reason: 'Outgoing native message projection is not implemented.' },
          { id: 'downstream-sse', reason: 'Native SSE is intake, not downstream OneBot SSE.' }, { id: 'live-phone-validation', reason: 'Phone/profile/LAN compatibility requires separate operator verification.' },
          { id: 'manager-tls', reason: 'No TLS certificate or trusted-proxy authentication configuration is implemented.' },
          { id: 'remote-logout', reason: 'Only explicitly confirmed local logout is exposed.' }], limits: NETWORK_LIMITS,
        deliverySemantics: 'Outbox clears after at least one enabled event transport confirms a socket write or successful POST; not application ACK or recipient delivery.' });
      fail('not_found', 404);
    }
    if (!['POST', 'PUT'].includes(method ?? "")) fail('not_found', 404);
    if (!publicAuth) auth.csrf(req, session);
    const input = await body(req);
    return exclusive(async () => {
      const peer = req.socket.remoteAddress ?? 'unknown';
      if (path === '/api/session/bootstrap' && method === 'POST') { const result = await auth.bootstrapLogin(input, peer); log('administrator_initialized'); return json(res, 200, { ...result.body, managed }, { 'Set-Cookie': result.cookie }); }
      if (path === '/api/session/login' && method === 'POST') { const result = await auth.login(input, peer); auth.logout(session); log('administrator_login'); return json(res, 200, { ...result.body, managed }, { 'Set-Cookie': result.cookie }); }
      if (path === '/api/session/logout' && method === 'POST') { shape(input, []); return json(res, 200, { authenticated: false }, { 'Set-Cookie': auth.logout(session) }); }
      if (path === '/api/session/password' && method === 'POST') { const cookie = await auth.change(input, peer); log('administrator_password_changed'); return json(res, 200, { authenticated: false }, { 'Set-Cookie': cookie }); }
      if (path === '/api/preferences' && method === 'PUT') { shape(input, ['revision', 'preferences']); return json(res, 200, preferences.save(input.revision, input.preferences)); }
      if (path === '/api/config' && method === 'PUT') {
        shape(input, ['revision', 'config', 'apply']); if (typeof input.apply !== 'boolean') fail('invalid_request');
        if (login.blocking()) fail('operation_in_progress', 409);
        settings.save(input.revision, input.config as Parameters<ManagerSettings["save"]>[1]); log('configuration_saved');
        automaticAllowed = input.apply;
        if (input.apply) automaticAttempt = null;
        return json(res, 200, input.apply ? await apply(true) : result(true));
      }
      if (path === '/api/config/apply' && method === 'POST') { shape(input, []); automaticAllowed = true; automaticAttempt = null; return json(res, 200, await apply()); }
      if (path === '/api/client/login' && method === 'POST') {
        shape(input, []); if (!managed) fail('managed_client_only', 409);
        const current = await bundledClient.summary();
        if (current.canStart) { await stopGateway(); automaticAllowed = true; automaticAttempt = null; }
        return json(res, 200, await bundledClient.start());
      }
      if (path === '/api/client/refresh' && method === 'POST') {
        shape(input, []); if (!managed) fail('managed_client_only', 409);
        const current = await bundledClient.summary();
        if (['setup', 'login_required', 'awaiting_scan', 'expired', 'rejected', 'cancelled', 'failed'].includes(current.state)) {
          await stopGateway(); automaticAllowed = true; automaticAttempt = null;
        }
        return json(res, 200, await bundledClient.refresh());
      }
      if (managed && ['/api/accounts', '/api/login/start'].includes(path) && method === 'POST') fail('managed_client_only', 409);
      if (managed && ['/api/login/refresh', '/api/login/cancel', '/api/account/disconnect', '/api/account/logout-local'].includes(path) &&
        !await login.managedAccount()) fail('managed_account_missing', 409);
      if (path === '/api/native/test' && method === 'POST') {
        shape(input, managed ? [] : ['url', 'token']); const config = settings.effective();
        if (input.url !== undefined && input.url !== config.native.url && !input.token) fail('credential_target_changed', 400);
        if (input.url !== undefined) config.native.url = input.url as string;
        if (input.token !== undefined && input.token !== '') config.native.token = input.token as string;
        try { return json(res, 200, { reachable: true, ...await client(config).status() }); }
        catch (error) { if (error instanceof ManagerNativeError) return json(res, 200, { reachable: false, apiVersion: null, serverId: null, code: (error as { code: string }).code }); throw error; }
      }
      if (path === '/api/accounts' && method === 'POST') return json(res, 200, await login.createAccount(input));
      if (path === '/api/login/start' && method === 'POST') { await stopGateway(); automaticAllowed = true; automaticAttempt = null; return json(res, 200, await login.start(input)); }
      if (path === '/api/login/refresh' && method === 'POST') { automaticAllowed = true; automaticAttempt = null; return json(res, 200, await login.refresh(input as Parameters<ManagerLogin["refresh"]>[0])); }
      if (path === '/api/login/cancel' && method === 'POST') return json(res, 200, await login.cancel(input));
      if (path === '/api/account/disconnect' && method === 'POST') { shape(input, []); automaticAllowed = false; await stopGateway(); const config = settings.effective(); return json(res, 200, await client(config).disconnect(config.native.accountId)); }
      if (path === '/api/account/logout-local' && method === 'POST') { shape(input, ['confirm']); if (input.confirm !== true) fail('confirmation_required'); automaticAllowed = false; await stopGateway(); const config = settings.effective(); return json(res, 200, await client(config).logoutLocal(config.native.accountId)); }
      if (path === '/api/gateway/start' && method === 'POST') { shape(input, []); automaticAllowed = true; automaticAttempt = null; await apply(false, true); return json(res, 200, { state: gatewayState, ...(gatewayCode ? { code: gatewayCode } : {}) }); }
      if (path === '/api/gateway/stop' && method === 'POST') { shape(input, []); automaticAllowed = false; await stopGateway(); return json(res, 200, { state: 'stopped' }); }
      fail('not_found', 404);
    }, path.startsWith('/api/session/'));
  }
  try {
    settings = new ManagerSettings(storage, { ...options, env: options.env ?? process.env }); preferences = new ManagerPreferences(storage);
    auth = new ManagerAuth(storage, { bootstrapToken: options.bootstrapToken, now });
    login = new ManagerLogin(storage, { settings: () => settings.effective(), client, now, managed });
    if (managed) bundledClient = new ManagerClient(login);
    inbox = new ManagerInbox({ settings: () => settings.effective(), client, now });
    const config = settings.effective();
    bound = { host: config.system.host, port: config.system.port, configuredPort: config.system.port };
    server = http.createServer({ maxHeaderSize: 16384 }, (req, res) => {
      security(res);
      if (closed || inflight.size >= 32) { req.resume(); return json(res, 503, { error: { code: 'manager_busy', message: 'Management service is busy.' } }); }
      res.setTimeout(15000, () => res.destroy());
      const pending = route(req, res).catch(error => {
        const known = error instanceof ManagerError;
        const code = known ? error!.code! : 'internal_error';
        if (!['unauthenticated', 'csrf_rejected', 'origin_rejected', 'host_rejected', 'not_found'].includes(code)) log('management_request_failed', 'warn');
        req.resume();
        json(res, known ? error.status : 500, { error: { code, message: 'Management request could not be completed.',
          ...(known && Array.isArray(error.fields) ? { fields: error.fields.filter(value => typeof value === 'string' && /^[A-Za-z0-9_.$-]+$/.test(value)).slice(0, 10) } : {}) } });
      }).finally(() => inflight.delete(pending));
      inflight.add(pending);
    });
    server.requestTimeout = 15000; server.headersTimeout = 10000; server.keepAliveTimeout = 1000;
    server.maxConnections = 128;
    server.on('connection', socket => { sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => sockets.delete(socket)); });
    server.on('clientError', (_error, socket) => socket.destroy());
    const abort = () => { void close(); };
    externalSignal?.addEventListener('abort', abort, { once: true });
    if (externalSignal?.aborted) fail('aborted', 503);
    server.listen({ host: bound.host, port: bound.port });
    await once(server, 'listening', { signal: controller.signal });
    if (closed || externalSignal?.aborted) fail('aborted', 503);
    bound.port = (server.address() as AddressInfo).port;
    log('manager_listening');
    monitorTimer = setInterval(() => {
      if (closed || transition || gateway || !auth.initialized || !automaticAllowed) return;
      const config = settings.effective();
      if (!config.gateway.autoStart || !config.native.token || !config.native.accountId) return;
      const pending = exclusive(async () => {
        const snapshot = (managed ? await bundledClient.summary() : await login.get()) as Partial<Awaited<ReturnType<ManagerClient["summary"]>> & Awaited<ReturnType<ManagerLogin["get"]>>>; // Never POST a login.
        if (managed ? snapshot.state !== 'online' : login.active() ? !snapshot.confirmedOnline : !snapshot.account?.authenticated || snapshot.account.connection !== 'online' || !snapshot.account.ownUsername) return;
        const observed = await probe(config);
        const key = `${settings.revision}:${observed.serverId}:${observed.account?.ownUsername}`;
        if (observed.reachable && !observed.code && key !== automaticAttempt) await apply();
      }).catch(() => {}).finally(() => inflight.delete(pending));
      inflight.add(pending);
    }, options.monitorIntervalMs ?? 3000);
    monitorTimer.unref();
    if (auth.initialized && config.gateway.autoStart && config.native.token && config.native.accountId) {
      const pending = exclusive(() => apply()).catch(() => log('gateway_start_failed', 'error')).finally(() => inflight.delete(pending));
      inflight.add(pending);
    }
    return { address: () => server.address() as AddressInfo, close,
      inspect: () => ({ gatewayState, revision: settings.revision, effectiveRevision, listening: server.listening }),
      bootstrapPath: auth.bootstrapPath ?? null };
    async function close() {
      if (closing) return closing;
      closed = true; clearInterval(monitorTimer); controller.abort(); gatewayController?.abort();
      externalSignal?.removeEventListener('abort', abort);
      closing = (async () => {
        const stopped = new Promise<void>(resolve => server.close(() => resolve()));
        server.closeIdleConnections();
        await Promise.allSettled([...inflight]);
        await stopGateway();
        for (const socket of sockets) socket.destroy();
        await stopped; auth.close(); storage.close();
      })();
      return closing;
    }
  } catch (error) {
    closed = true; clearInterval(monitorTimer); controller.abort(); auth?.close();
    if (server) { for (const socket of sockets) socket.destroy(); server.close(); }
    storage.close(); throw error instanceof ManagerError ? error : new ManagerError('manager_start_failed', 503);
  }
}
