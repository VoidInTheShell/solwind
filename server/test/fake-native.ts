import http from 'node:http';
import { once } from 'node:events';

// A loopback-only native v1 fixture. All identities and message content are synthetic.
// Mutate state flags between requests to exercise recovery without a live account.
export async function startFakeNative(options = {}) {
  const accountId = 'account';
  const ownUsername = 'wxid_self';
  const events = [], sends = [], acks = [];
  const messages = new Map(), sockets = new Set(), streams = new Set();
  const state = {
    serverId: 'fixture-server', apiVersion: 1,
    account: { id: accountId, ownUsername, authenticated: true, connection: 'online' },
    contacts: [{ id: 'wxid_friend', nickname: 'Fixture friend', relation: 'contact' },
      { id: 'wxid_other', nickname: 'Other fixture' }],
    groups: [{ id: 'group@chatroom', displayName: 'Fixture group' },
      { id: 'other@chatroom', displayName: 'Other group' }],
    members: new Map(),
    cursor: '0', cursorExpired: false, dropSendResponse: false,
    sendState: 'accepted', projectionPending: false, sendModes: new Map(),
    postRequests: [], keyLookups: [], sendLookups: [], streamRequests: [],
    messageLookups: [], listRequests: [], jobLookups: [], messages, streams,
    onAck: null, onPost: null,
    ...options,
  };
  let nextMessage = 90071992547409930000n;
  let nextSend = 90071992547409950000n;
  let closed = false;
  const byKey = new Map();
  const json = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  const notFound = res => json(res, 404, { error: { code: 'not_found' } });
  const frame = event => `id: ${event.cursor}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`;
  function broadcast(event) {
    for (const res of streams) res.write(frame(event));
  }
  function makeMessage(message = {}, direction = 'incoming') {
    const result = { accountId, id: String(++nextMessage), threadId: 'wxid_friend',
      senderId: direction === 'incoming' ? 'wxid_friend' : ownUsername,
      type: 1, body: 'Synthetic fixture text', direction,
      createdAt: '2026-01-02T03:04:05.000Z', mentions: { state: 'unknown', userIds: [], self: null, all: null, source: null },
      appMessageType: null, quote: null, link: null, version: 'fixture-v1', media: [],
      serverId: '18446744073709551615', ...message };
    messages.set(result.id, result);
    return result;
  }
  const server = http.createServer(async (req, res) => {
    req.on('error', () => {});
    res.on('error', () => {});
    try {
      if (req.headers.authorization !== 'Bearer fixture-native-token') {
        req.resume();
        return json(res, 401, { error: { code: 'unauthorized' } });
      }
      const url = new URL(req.url, 'http://fixture.invalid');
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      if (req.method === 'GET' && url.pathname === '/v1/status') {
        if (state.statusFailures > 0) {
          state.statusFailures--;
          return json(res, 503, { error: { code: 'unavailable' } });
        }
        return json(res, 200, { serverId: state.serverId, state: 'ready', pid: 1,
          dataDir: '/synthetic-native', ownershipGeneration: 'fixture-generation',
          version: { product: 'agent-wechat', backend: 'native', version: '3.2.1', target: null,
            apiVersion: state.apiVersion, capabilities: ['native-login', 'events', 'text-send'] } });
      }
      if (parts[0] !== 'v1' || parts[1] !== 'accounts' || parts[2] !== accountId) return notFound(res);
      const resource = parts[3], id = parts[4];
      if (req.method === 'GET') {
        if (!resource) return json(res, 200, state.account);
        if (resource === 'threads') return json(res, 200, { items: [], nextCursor: null, asOfEventCursor: state.cursor });
        if (resource === 'contacts' || resource === 'groups') {
          if (resource === 'groups' && parts[5] === 'members' && parts[6]) {
            const username = parts[6], member = state.members.get(`${id}:${username}`) ?? null;
            return json(res, 200, { groupId: id, username, coverage: 'cached', state: member ? 'present' : 'unconfirmed', member });
          }
          if (resource === 'contacts' && id && state.contactFailures > 0) {
            state.contactFailures--; return json(res, 503, { error: { code: 'unavailable' } });
          }
          const catalog = resource === 'contacts' && !id && url.searchParams.get('relation') !== 'all'
            ? state.contacts.filter(item => item.relation === 'friend') : state[resource];
          if (id) return catalog.some(item => item.id === id)
            ? json(res, 200, catalog.find(item => item.id === id)) : notFound(res);
          state.listRequests.push({ resource, cursor: url.searchParams.get('cursor') });
          // A deliberately small page forces clients to exercise pagination.
          const offset = Number(url.searchParams.get('cursor') ?? '0');
          return json(res, 200, { items: catalog.slice(offset, offset + 1),
            nextCursor: offset + 1 < catalog.length ? String(offset + 1) : null });
        }
        if (resource === 'messages' && id) {
          state.messageLookups.push(id);
          return messages.has(id) ? json(res, 200, messages.get(id)) : notFound(res);
        }
        if (resource === 'sends' || resource === 'jobs') {
          let intent;
          if (id === 'by-idempotency-key') {
            const key = url.searchParams.get('key');
            state.keyLookups.push(key);
            intent = byKey.get(key);
          } else {
            (resource === 'jobs' ? state.jobLookups : state.sendLookups).push(id);
            intent = sends.find(item => item.id === id);
            if (resource === 'sends' && intent?.kind === 'send') return notFound(res);
          }
          await state.onSendLookup?.(intent, resource);
          return intent ? json(res, 200, intent) : notFound(res);
        }
        if (resource === 'events' && id === 'stream') {
          const after = url.searchParams.get('after') ?? '0';
          state.streamRequests.push(after);
          if (state.cursorExpired) return json(res, 410, { error: { code: 'event_cursor_expired' } });
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
          res.write(': fixture connected\n\n');
          streams.add(res);
          for (const event of events) if (BigInt(event.cursor) > BigInt(after)) res.write(frame(event));
          // Keep the connection active while idle, just as the native stream does.
          const timer = setInterval(() => res.write(': keepalive\n\n'), 1000);
          timer.unref();
          res.once('close', () => { clearInterval(timer); streams.delete(res); });
          return;
        }
        return notFound(res);
      }
      if (req.method !== 'POST') { req.resume(); return notFound(res); }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (resource === 'consumers' && id === 'onebot-v11' && parts[5] === 'ack') {
        await state.onAck?.(body.cursor);
        acks.push(body.cursor);
        return json(res, 200, { cursor: body.cursor });
      }
      if (resource === 'sends' && !id) {
        const key = req.headers['idempotency-key'];
        state.postRequests.push({ key, ...body });
        await state.onPost?.({ key, ...body });
        const mode = state.sendModes.get(key) ?? state;
        let intent = byKey.get(key);
        if (intent) {
          const prior = messages.get(intent.localMessageId);
          if (intent.destination !== body.threadId || (prior && prior.body !== body.text)) {
            return json(res, 409, { error: { code: 'idempotency_conflict' } });
          }
        }
        if (!intent) {
          const message = mode.projectionPending ? null : makeMessage({ threadId: body.threadId, body: body.text }, 'outgoing');
          intent = { id: String(++nextSend), accountId, destination: body.threadId,
            state: mode.sendState ?? state.sendState, localMessageId: message?.id ?? null,
            clientId: 'fixture-client', serverId: message?.serverId ?? null, errorCode: null,
            createdAt: '2026-01-02T03:04:05.000Z' };
          sends.push(intent);
          byKey.set(key, intent);
        }
        if (mode.dropSendResponse) { res.destroy(); return; }
        return json(res, 202, intent);
      }
      return notFound(res);
    } catch {
      if (!res.headersSent && !res.destroyed) json(res, 500, { error: { code: 'fixture_error' } });
      else res.destroy();
    }
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}`, accountId, ownUsername,
    state, events, sends, acks,
    async emit(message = {}, { origin = 'live', direction = 'incoming' } = {}) {
      const stored = makeMessage(message, direction);
      const event = { cursor: String(BigInt(state.cursor) + 1n), kind: 'message.committed',
        createdAt: '2026-01-02T03:04:05.000Z', data: { messageId: stored.id,
          threadId: stored.threadId, origin, direction } };
      state.cursor = event.cursor;
      events.push(event);
      broadcast(event);
      return event;
    },
    async update(id, patch = {}) {
      const stored = messages.get(id);
      Object.assign(stored, patch);
      const event = { cursor: String(BigInt(state.cursor) + 1n), kind: 'message.updated',
        createdAt: '2026-01-02T03:05:35.000Z', data: { messageId: id, threadId: stored.threadId,
          origin: 'live', direction: stored.direction } };
      state.cursor = event.cursor; events.push(event); broadcast(event);
      return event;
    },
    // Re-send the *same* source cursor, not a new event referring to an old message.
    replay(event) { broadcast(event); },
    disconnectStreams() { for (const res of streams) res.end(); },
    async close() {
      if (closed) return;
      closed = true;
      const finished = new Promise(resolve => server.close(resolve));
      for (const res of streams) res.destroy();
      for (const socket of sockets) socket.destroy();
      await finished;
    },
  };
}
