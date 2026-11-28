import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';

// These constants are deliberately synthetic. Never point this fixture at WeChat.
export const FIXTURE_NATIVE_TOKEN = 'synthetic-manager-native-token-only';
export const FIXTURE_BOOTSTRAP = 'synthetic-manager-bootstrap-only';
export const FIXTURE_PASSWORD = 'Synthetic-manager-password-42!';
function syntheticPng() {
  const size = 232, rows = Buffer.alloc((size + 1) * size, 255);
  const finder = (x, y, left, top) => {
    x -= left; y -= top;
    if (x < 0 || y < 0 || x > 6 || y > 6) return null;
    return x === 0 || y === 0 || x === 6 || y === 6 || (x >= 2 && x <= 4 && y >= 2 && y <= 4);
  };
  for (let y = 0; y < size; y++) {
    rows[y * (size + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const mx = Math.floor(x / 8) - 4, my = Math.floor(y / 8) - 4;
      const square = finder(mx, my, 0, 0) ?? finder(mx, my, 14, 0) ?? finder(mx, my, 0, 14);
      const dark = mx >= 0 && my >= 0 && mx < 21 && my < 21 && (square ?? ((mx * 13 + my * 7 + mx * my) % 5 < 2));
      rows[y * (size + 1) + x + 1] = dark ? 0 : 255;
    }
  }
  function chunk(type, bytes) {
    const name = Buffer.from(type), length = Buffer.alloc(4), sum = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    let crc = 0xffffffff;
    for (const byte of Buffer.concat([name, bytes])) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, name, bytes, sum]);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8;
  // Deliberately NOT a usable login QR payload; just a deterministic visual grid.
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
export const FIXTURE_PNG = syntheticPng();
export async function startManagerFakeNative(options = {}) {
  const accounts = new Map(), operations = new Map(), keys = new Map(), calls = [], streams = new Set(), sockets = new Set();
  const state = { forbidden: false, dropLogin: false, dropCancel: false, dropCreate: false, badPng: false,
    generationRace: false, accountOnline: false, statusFailures: false, serverId: 'synthetic-manager-server',
    dropCreateBefore: false, forbiddenLogin: false, contacts: {}, groups: {}, messages: [], messageCursor: '0', avatar: null, avatarType: 'image/png', ...options };
  if (options.account !== false) accounts.set('fixture-account', { id: 'fixture-account', alias: 'fixture', ownUsername: 'wxid_fixture_manager', authenticated: !!options.online, connection: options.online ? 'online' : 'disconnected' });
  const json = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  const error = (res, status, code) => json(res, status, { error: { code } });
  function update(id, next, result = {}) {
    const op = operations.get(id);
    if (!op) throw new Error('Synthetic operation missing');
    op.state = next; op.result = result; op.updatedAt = new Date().toISOString();
    if (next === 'succeeded') { const account = accounts.get(op.accountId); account.ownUsername = 'wxid_fixture_manager'; account.authenticated = true; account.connection = 'online'; }
    return op;
  }
  const server = http.createServer(async (req, res) => {
    req.on('error', () => {}); res.on('error', () => {});
    try {
      if (req.headers.authorization !== `Bearer ${FIXTURE_NATIVE_TOKEN}`) { req.resume(); return error(res, 401, 'unauthorized'); }
      const url = new URL(req.url, 'http://fixture.invalid');
      let body;
      if (!['GET', 'HEAD'].includes(req.method)) {
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 262144) throw new Error('Synthetic request bound'); chunks.push(chunk); }
        const text = Buffer.concat(chunks).toString('utf8'); body = text ? JSON.parse(text) : undefined;
      }
      calls.push({ method: req.method, path: url.pathname, query: url.search, body, key: req.headers['idempotency-key'] });
      if (url.pathname === '/__fixture/transition' && req.method === 'POST') {
        if (Array.isArray(body.messages) && body.messages.length <= 200) state.messages = body.messages;
        if (typeof body.messageCursor === 'string' && /^\d{1,128}$/.test(body.messageCursor)) state.messageCursor = body.messageCursor;
        if (body.online !== undefined) for (const account of accounts.values()) { account.authenticated = body.online; account.connection = body.online ? 'online' : 'disconnected'; }
        const id = body.id ?? [...operations.keys()].at(-1);
        if (body.state) update(id, body.state, body.result ?? {});
        return json(res, 200, { state: body.state ?? null, attemptId: id ?? null });
      }
      if (url.pathname === '/v1/status') {
        if (state.statusFailures) return error(res, 503, 'unavailable');
        return json(res, 200, { serverId: state.serverId, state: 'ready', pid: 1,
          dataDir: '/synthetic-manager-native', ownershipGeneration: 'fixture-generation',
          version: { product: 'agent-wechat', backend: 'native', version: '3.2.1', target: null,
            apiVersion: 1, capabilities: ['native-login', 'events', 'scoped-tokens'] } });
      }
      if (state.forbidden) return error(res, 403, 'forbidden');
      if (url.pathname === '/v1/accounts') {
        if (req.method === 'GET') return json(res, 200, { items: [...accounts.values()] });
        if (req.method === 'POST') {
          if (state.dropCreateBefore) { res.destroy(); return; }
          if (accounts.has(body.id)) return error(res, 409, 'account_alias_conflict');
          accounts.set(body.id, { id: body.id, alias: body.alias, ownUsername: null, authenticated: false, connection: 'disconnected' });
          if (state.dropCreate) { res.destroy(); return; }
          return json(res, 201, { id: body.id, storageMode: 'managed', profilePath: '/synthetic-private-never-forward', schemaCompatibility: 'unverified' });
        }
      }
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      if (parts[0] !== 'v1' || parts[1] !== 'accounts') return error(res, 404, 'not_found');
      const accountId = parts[2], resource = parts[3], id = parts[4], account = accounts.get(accountId);
      if (!account) return error(res, 404, 'account_not_found');
      if (parts.length === 3 && req.method === 'GET') return json(res, 200, account);
      if (resource === 'login-attempts') {
        if (req.method === 'POST' && !id) {
          if (state.forbiddenLogin) return error(res, 403, 'forbidden');
          const key = `${accountId}:${req.headers['idempotency-key']}`, prior = keys.get(key);
          if (prior && JSON.stringify(prior.body) !== JSON.stringify(body)) return error(res, 409, 'idempotency_conflict');
          if (!prior && [...operations.values()].some(op => op.accountId === accountId && ['starting', 'resuming', 'awaiting_scan', 'awaiting_approval', 'authenticating'].includes(op.state))) return error(res, 409, 'operation_in_progress');
          const op = prior?.op ?? { id: `fixture-${randomUUID()}`, kind: 'login', accountId, state: body.strategy === 'saved-device' ? 'needs_login' : 'awaiting_scan',
            result: body.strategy === 'saved-device' ? { reason: 'no_usable_saved_trust' } : { qrGeneration: 1, qrAvailable: true, expiresAt: Math.floor(Date.now() / 1000) + 180, lanChallenge: null },
            createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
          keys.set(key, { op, body }); operations.set(op.id, op);
          if (state.dropLogin) { res.destroy(); return; }
          return json(res, 202, op);
        }
        const op = operations.get(id);
        if (!op || op.accountId !== accountId) return error(res, 404, 'not_found');
        if (parts[5] === 'qr' && req.method === 'GET') {
          if (!['awaiting_scan', 'awaiting_approval'].includes(op.state)) return error(res, 404, 'login_challenge_unavailable');
          if (Number(url.searchParams.get('generation')) !== op.result.qrGeneration) return error(res, 409, 'login_challenge_superseded');
          if (state.generationRace) { op.result.qrGeneration++; op.updatedAt = new Date().toISOString(); }
          res.writeHead(200, { 'Content-Type': state.badPng ? 'text/html' : 'image/png', 'Cache-Control': 'no-store' }); res.end(state.badPng ? '<html>not a PNG</html>' : FIXTURE_PNG); return;
        }
        if (req.method === 'DELETE') {
          if (!['succeeded', 'failed', 'cancelled', 'expired', 'rejected', 'needs_login'].includes(op.state)) update(id, 'cancelled', op.state === 'authenticating' ? { authenticationMayBeActive: true } : {});
          if (state.dropCancel) { res.destroy(); return; }
          return json(res, 200, op);
        }
        if (req.method === 'GET') return json(res, 200, op);
      }
      if (resource === 'disconnect' || resource === 'auth' && id === 'logout-local') {
        account.authenticated = false; account.connection = 'disconnected';
        return json(res, 200, resource === 'disconnect' ? { state: 'disconnected', trustRetained: true } : { state: 'logged_out', serverRevocation: 'not_requested' });
      }
      if (req.method === 'GET' && resource === 'avatars') {
        if (state.avatarRedirect) { res.writeHead(302, { Location: 'https://external.invalid/avatar' }); res.end(); return; }
        if (!state.avatar) return error(res, 404, 'not_found');
        res.writeHead(200, { 'Content-Type': state.avatarType }); res.end(state.avatar); return;
      }
      if (req.method === 'GET' && resource === 'messages' && !id) {
        const limit = Number(url.searchParams.get('limit') ?? 50);
        return json(res, 200, state.messagePage ?? { items: state.messages.slice(0, limit), nextCursor: state.messages.length > limit ? 'synthetic-next' : null, asOfEventCursor: state.messageCursor });
      }
      if (req.method === 'GET' && resource === 'threads') return json(res, 200, { items: [], nextCursor: null, asOfEventCursor: state.messageCursor });
      if (req.method === 'GET' && ['contacts', 'groups'].includes(resource)) {
        if (id) return state[resource][id] ? json(res, 200, state[resource][id]) : error(res, 404, 'not_found');
        return json(res, 200, { items: Object.values(state[resource]), nextCursor: null });
      }
      if (resource === 'events' && id === 'stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }); res.write(': synthetic fixture\n\n'); streams.add(res);
        const timer = setInterval(() => res.write(': synthetic keepalive\n\n'), 1000); timer.unref();
        res.once('close', () => { clearInterval(timer); streams.delete(res); }); return;
      }
      if (resource === 'consumers') return json(res, 200, { cursor: body.cursor });
      return error(res, 404, 'not_found');
    } catch { if (!res.destroyed) error(res, 500, 'fixture_error'); }
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => sockets.delete(socket)); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { url: `http://127.0.0.1:${server.address().port}/`, state, accounts, operations, calls, update,
    async close() { for (const res of streams) res.destroy(); for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); } };
}
