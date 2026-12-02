import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, relative, extname, join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';
import type { NativePort } from '../contract/native.ts';
import type { ActionDispatcher, PanelStorePort, StorePort } from '../contract/store.ts';
import type { Chat, Endpoint, Metrics, Overview, LogLine, Page, PageQuery, EndpointKey, GlobalKey, ValuePatch, Message, Send } from '../contract/panel-api.ts';
import { markRecalled, messageDeliveries, projectMedia } from './messages.ts';
import { PanelHistory, messageFilter } from './history.ts';
import type { SendStatusResult } from '../contract/onebot.ts';
import type { ActionRequest } from '../contract/onebot.ts';
import { ManagerStorage, ManagerError, plain, shape, fail } from '../runtime/private-files.ts';
import { ConfigStore, ConfigError, parseAllowedHostEntry } from '../config/store.ts';
import { ManagerAuth } from './auth.ts';
import { PanelClient } from './client.ts';
import type { ClientRuntime } from './client.ts';
import { PanelStreams } from './streams.ts';
import { toEndpointDto, toEndpointLogDto, classifyPeerAndThread, toSendDtos, sendThreadNames } from './dto-mapper.ts';
import type { EndpointRuntimeSnapshot } from './dto-mapper.ts';
import { DEBUG_ACTIONS, UpstreamCallRecorder } from './debug-actions.ts';
import { AvatarCache } from './avatar.ts';
import { streamDebugUpload } from './multipart.ts';
import { DebugSendTracker } from './runtime-observer.ts';

export interface PanelOptions {
  dataDir: string; config: ConfigStore; native: NativePort; dispatcher: ActionDispatcher;
  store: PanelStorePort & Pick<StorePort, 'peer' | 'message'>; runtime: ClientRuntime;
  metrics: () => Metrics | Promise<Metrics>;
  needsReview: () => Overview['needsReview'] | Promise<Overview['needsReview']>;
  messageRows?: () => Message[];
  /** Endpoint id that sent each outgoing message (by OneBot message number); 'panel' = debug page. */
  messageSenders?: (nums: number[]) => Map<number, string>;
  mediaLink?: (id: string, kind: NonNullable<Message['media']>['kind']) => string;
  sendStatus?: (endpoint: string, key: string) => Promise<SendStatusResult>;
  cancelSend?: (endpoint: string, key: string) => Promise<void>;
  chatRuntime?: (native: string) => { in24h: number };
  endpointRuntime: (id: string) => EndpointRuntimeSnapshot;
  recorder?: UpstreamCallRecorder; streams?: PanelStreams;
  host?: string; port?: number; webRoot?: string; bootstrapToken?: string;
  /** Exact public origin when terminated by a trusted reverse proxy; never trust forwarded headers. */
  mediaRoute?: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  publicOrigin?: string | (() => string | undefined); version?: string;
  /** Login attempt re-read cadence while one is active (default 1000 ms). */
  loginPollMs?: number;
  /** Runtime log sink; debug invocations are written with source `panel-debug`. */
  log?: (text: string, level: LogLine['level'], source: LogLine['source']) => void;
}
function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) throw new ConfigError('invalid_request', 400, `${field} 必须是非空文本`);
  return value;
}
function pageQuery(url: URL): PageQuery {
  const page = Number(url.searchParams.get('page') ?? 1), pageSize = Number(url.searchParams.get('pageSize') ?? 20);
  if (!Number.isSafeInteger(page) || page < 1 || ![10,20,50,100].includes(pageSize)) fail('invalid_request', 400);
  const order = url.searchParams.get('order') ?? 'asc';
  if (!['asc','desc'].includes(order)) fail('invalid_request', 400);
  return { page, pageSize: pageSize as PageQuery['pageSize'], q: url.searchParams.get('q') ?? '', sort: url.searchParams.get('sort') ?? undefined, order: order as 'asc' | 'desc' };
}
function paginate<T extends object>(rows: T[], query: PageQuery): Page<T> {
  const page = query.page ?? 1, pageSize = query.pageSize ?? 20;
  let items = rows.filter(row => !query.q || Object.values(row).some(v => typeof v === 'string' || typeof v === 'number' ? String(v).toLowerCase().includes(query.q!.toLowerCase()) : false));
  if (query.sort) {
    const sort = query.sort;
    items = [...items].sort((a,b) => {
      const av = Reflect.get(a, sort) as unknown, bv = Reflect.get(b, sort) as unknown;
      const n = typeof av === 'number' && typeof bv === 'number' ? av-bv : String(av ?? '').localeCompare(String(bv ?? ''));
      return query.order === 'desc' ? -n : n;
    });
  }
  return { items: items.slice((page-1)*pageSize, page*pageSize), total: items.length, page, pageSize };
}
async function body(req: IncomingMessage): Promise<unknown> {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) fail('invalid_request', 400);
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 1048576) fail('request_too_large', 413); chunks.push(Buffer.from(chunk)); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail('invalid_request', 400); }
}
const CONTENT: Record<string,string> = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon', '.woff2':'font/woff2', '.webp':'image/webp', '.json':'application/json' };
export async function startPanel(options: PanelOptions) {
  const { config, native, store } = options;
  // Fresh auth namespace: never import prototype manager/auth.json or its bootstrap token.
  const storage = new ManagerStorage(join(options.dataDir, 'panel'));
  const livePublicOrigin = (): string | undefined => {
    if (typeof options.publicOrigin === 'function') return options.publicOrigin();
    if (typeof options.publicOrigin === 'string') return options.publicOrigin;
    if (config.hasExplicitPublicBaseUrl()) {
      try { return new URL(config.getGlobal('media.proxy.publicBaseUrl')).origin; } catch { return undefined; }
    }
    return undefined;
  };
  const isHttpsOrigin = (req?: IncomingMessage): boolean => {
    if (req?.headers.origin?.toLowerCase().startsWith('https://')) return true;
    const pub = livePublicOrigin();
    if (pub?.toLowerCase().startsWith('https://')) {
      if (!req?.headers.host) return true;
      try { if (new URL(pub).host.toLowerCase() === req.headers.host.toLowerCase()) return true; } catch { /* ignore */ }
    }
    return false;
  };
  const auth = new ManagerAuth(storage, { bootstrapToken: options.bootstrapToken, secure: () => isHttpsOrigin(),
    idleMs: () => config.getGlobal('manager.session.idleMinutes')*60000,
    absoluteMs: () => config.getGlobal('manager.session.absoluteHours')*3600000 });
  config.setPasswordHooks({ isConfigured: () => auth.initialized, onChange: password => auth.setPassword(password) });
  const streams = options.streams ?? new PanelStreams();
  const client = new PanelClient(native, config, options.runtime, { pollMs: options.loginPollMs, publish: state => {
    streams.state({ event: 'login', data: state.login });
    streams.state({ event: 'session', data: state.session });
    streams.state({ event: 'account', data: state.account });
  } });
  const recorder = options.recorder ?? new UpstreamCallRecorder();
  const sendTracker = new DebugSendTracker({ status: (endpoint,key) => options.sendStatus ? options.sendStatus(endpoint,key) : Promise.reject(new Error('no_send_status')),
    publish: data => streams.state({ event:'send-status',data }) });
  const host = options.host ?? config.getGlobal('manager.host');
  const port = options.port ?? config.getGlobal('manager.port');
  const endpoint = (id: string): Endpoint => {
    const flat = config.getEndpoint(id); if (!flat) fail('not_found', 404);
    return toEndpointDto(flat, options.endpointRuntime(id));
  };
  const endpoints = () => config.getEndpoints().map(ep => endpoint(ep['endpoints[].id']));
  const overview = async (): Promise<Overview> => ({ client: await client.state(), endpoints: endpoints(), metrics: await options.metrics(), needsReview: await options.needsReview() });
  const syncs = new Map<string,{contacts:string;groups:string}>();
  async function chats(): Promise<Chat[]> {
    const rows: Chat[] = [], overrides = new Map(store.conversations().map(row => [row.native, row]));
    let cursor: string | null = null;
    do {
      const page = await native.threads({ cursor });
      for (const item of page.items) {
        if ('deleted' in item) continue;
        const relation = item.kind === 'direct' ? (await native.contact(item.peerId).catch(() => undefined))?.relation ?? undefined : undefined;
        const classification = classifyPeerAndThread(item.peerId, { classification: item.classification, threadKind: item.kind, relation });
        const num = store.peer(classification.kind === 'T02' || classification.kind === 'T03' ? 'group' : 'user', item.peerId).num;
        const override = overrides.get(item.id);
        const projection = messages().filter(m => m.thread.id === item.id).sort((a,b) => b.at.localeCompare(a.at));
        const latest = projection[0];
        const in24h = options.chatRuntime?.(item.id).in24h ?? projection.filter(m => m.direction === 'incoming' && Date.parse(m.at) > Date.now()-86400000).length;
        const group = classification.kind === 'T02' || classification.kind === 'T03' ? await native.group(item.peerId).catch(() => undefined) : undefined;
        let members: number | undefined;
        if (group) {
          try {
            let count = 0, memberCursor: string | null = null;
            do { const page = await native.members(item.peerId,{cursor:memberCursor}); count += page.items.filter(m => !('deleted' in m)).length; memberCursor = page.nextCursor; } while (memberCursor);
            members = count;
          } catch { /* Missing group data leaves the field absent. */ }
        }
        const own = group ? (await native.account().catch(() => undefined))?.ownUsername : undefined;
        const myRole = own && group?.ownerId === own ? 'owner' : own && group?.administratorIds?.includes(own) ? 'admin' : group?.isInGroup === true && group.ownerId !== null && group.administratorIds !== null ? 'member' : undefined;
        rows.push({ ...(members === undefined ? {}:{members}),...(myRole ? {myRole}:{}),
          ...(latest ? {lastMessage:{at:latest.at,...(latest.sender ? {sender:latest.sender.name}:{}),text:(latest.body || (latest.media?.kind ? `[${latest.media.kind}]` : '')).slice(0,120)}}
            : item.lastMessage?.createdAt ? {lastMessage:{at:item.lastMessage.createdAt,...(item.lastMessage.senderName ? {sender:item.lastMessage.senderName}:{}),text:config.getGlobal('messageLog.includeBody') ? item.lastMessage.text.slice(0,120) : ''}} : {}), id: item.id, num, name: item.displayName ?? item.peerId, ...classification, lastAt: item.lastMessage?.createdAt ?? latest?.at ?? override?.last_inbound_at ?? '', in24h: in24h || (override?.last_inbound_at && Date.parse(override.last_inbound_at) > Date.now()-86400000 ? 1 : 0), forward: override?.forward ?? 'default' });
      }
      cursor = page.nextCursor;
    } while (cursor);
    return rows;
  }
  const sends = async () => {
    const rows = store.sendIntents({offset:0,limit:Number.MAX_SAFE_INTEGER}).items;
    const names = await sendThreadNames(native,rows,new Map(messages().map(m => [m.thread.id,m.thread.name])));
    return toSendDtos(rows,names);
  };
  const send = async (id: string): Promise<Send> => { const row = (await sends()).find(row => row.id === id); if (!row) fail('not_found',404); return row; };
  const status = async (row: Send): Promise<SendStatusResult> => {
    const key = row.id.slice(row.endpoint.length+1);
    if (options.sendStatus) return options.sendStatus(row.endpoint,key);
    const rows = store.sendIntents({offset:0,limit:Number.MAX_SAFE_INTEGER,endpointId:row.endpoint}).items.filter(r => r.caller_key === key);
    return {idempotency_key:key,state:row.state,needs_review:row.state === 'needs_review',parts:rows.map(r => ({key:r.key,state:r.state}))};
  };
  /** Panel rows as GET /api/messages serves them; the state stream pushes the same shape. */
  const panelRows = (rows: Message[]): Message[] => {
    const outbound = config.getGlobal('messageLog.recordOutbound');
    rows = rows.filter(m => outbound || m.direction !== 'outgoing');
    const senders = options.messageSenders?.(rows.filter(m => m.direction === 'outgoing').map(m => m.num)) ?? new Map<number,string>();
    return rows.map(m => {
      const linked = m.media?.kind && options.mediaLink ? {...m,media:{...m.media,url:options.mediaLink(m.id,m.media.kind)}} : m;
      const sender = senders.get(m.num);
      const source: Message['source'] = sender === undefined ? undefined : sender === 'panel' ? {kind:'panel',name:'面板调试'}
        : {kind:'endpoint',endpoint:sender,name:config.getEndpoint(sender)?.['endpoints[].name'] || sender};
      const row = {...linked,...(source ? {source}:{})};
      return messageDeliveries(config.getGlobal('messageLog.includeBody') ? row : {...row,body:'',link:undefined,quote:undefined,forward:undefined,location:undefined},config.getGlobal('upstream.accountId'),store);
    });
  };
  const projection = () => options.messageRows?.() ?? store.panelMessages(config.getGlobal('upstream.accountId'));
  const messages = () => config.getGlobal('messageLog.enabled') ? panelRows(projection()) : [];
  const history = new PanelHistory({ native, store, projection, decorate: panelRows, accountId: () => config.getGlobal('upstream.accountId'),
    includeBody: () => config.getGlobal('messageLog.includeBody'), maxEntries: () => config.getGlobal('messageLog.maxEntries') });
  const avatars = new AvatarCache({ load: native => options.runtime.avatar(native),
    refresh: options.runtime.refreshAvatar ? (native,room) => options.runtime.refreshAvatar!(native,room) : undefined });
  /** Called by the runtime after a projection is recorded or updated and its outbox rows are committed. */
  const publishMessage = (m: Message) => {
    if (!streams.stateSubscribers || !config.getGlobal('messageLog.enabled')) return;
    for (const row of panelRows([m])) streams.state({ event: 'message', data: row });
  };
  let boundPort = port;
  const sessionBody = (req: IncomingMessage) => {
    const session = auth.session(req);
    return { initialized: auth.initialized, authenticated: !!session, managed: config.getGlobal('upstream.mode') === 'managed', ...(session ? { csrfToken: session.csrf } : {}) };
  };
  const json = (res: ServerResponse, value: unknown, status = 200) => { res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
  function validate(req: IncomingMessage) {
    const hosts = new Set<string>();
    const originsByHost = new Map<string, Set<string>>();
    const allow = (h: string, ...origins: string[]) => {
      const k = h.toLowerCase();
      hosts.add(k);
      let set = originsByHost.get(k);
      if (!set) { set = new Set(); originsByHost.set(k, set); }
      for (const o of origins) set.add(o.toLowerCase());
    };
    const listenerHost = `${host.includes(':') ? `[${host}]` : host}:${boundPort}`;
    allow(listenerHost, `http://${listenerHost}`);
    if (['127.0.0.1','0.0.0.0','::1','::'].includes(host)) {
      allow(`localhost:${boundPort}`, `http://localhost:${boundPort}`);
      allow(`127.0.0.1:${boundPort}`, `http://127.0.0.1:${boundPort}`);
    }
    if (['0.0.0.0','::'].includes(host) && isIP(req.socket.localAddress ?? '')) {
      const local = `${req.socket.localAddress!.includes(':') ? `[${req.socket.localAddress}]` : req.socket.localAddress}:${boundPort}`;
      allow(local, `http://${local}`);
    }
    const pub = livePublicOrigin();
    if (pub) {
      try { const u = new URL(pub); allow(u.host, u.origin); } catch { /* ignore malformed */ }
    }
    for (const entry of config.getGlobal('manager.allowedHosts')) {
      const parsed = parseAllowedHostEntry(entry);
      if (!parsed) continue;
      if (parsed.origin) allow(parsed.host, parsed.origin);
      else allow(parsed.host, `http://${parsed.host}`, `https://${parsed.host}`);
    }
    const authority = req.headers.host;
    if (!authority || !hosts.has(authority.toLowerCase()) || req.rawHeaders.filter((v,i) => i%2 === 0 && v.toLowerCase() === 'host').length !== 1) fail('host_rejected',403);
    const allowedOrigins = originsByHost.get(authority.toLowerCase()) ?? new Set([`http://${authority.toLowerCase()}`]);
    if (req.headers.origin !== undefined && !allowedOrigins.has(req.headers.origin.toLowerCase())) fail('origin_rejected',403);
    if (!['GET','HEAD'].includes(req.method ?? '') && !req.headers.origin) fail('origin_rejected',403);
    if (req.headers['sec-fetch-site'] === 'cross-site') fail('origin_rejected',403);
  }
  async function staticFile(req: IncomingMessage, res: ServerResponse, raw: string) {
    if (!['GET','HEAD'].includes(req.method ?? '')) fail('not_found',404);
    let path: string; try { path = decodeURIComponent(raw); } catch { fail('not_found',404); }
    if (path.includes('\\') || path.includes('\0') || path.startsWith('//') || path.split('/').some(s => s === '.' || s === '..')) fail('not_found',404);
    const root = resolve(options.webRoot ?? fileURLToPath(new URL('../../../web/dist/',import.meta.url)));
    let target = resolve(root, `.${path}`);
    if (!extname(path)) target = join(root,'index.html');
    try {
      const canonical = await realpath(target), canonicalRoot = await realpath(root), rel = relative(canonicalRoot,canonical);
      if (rel.startsWith('..') || isAbsolute(rel)) fail('not_found',404);
      const type = CONTENT[extname(target)]; if (!type || !(await stat(canonical)).isFile()) fail('not_found',404);
      const bytes = await readFile(canonical); res.writeHead(200, { 'Content-Type': type, 'Content-Length': bytes.length }); res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch (e) { if (e instanceof ManagerError) throw e; fail('not_found',404); }
  }
  const logMatches = (line: LogLine, u: URL) => (!u.searchParams.get('level') || line.level === u.searchParams.get('level')) && (!u.searchParams.get('source') || line.source === u.searchParams.get('source')) && (!u.searchParams.get('after') || line.at > u.searchParams.get('after')!) && (!u.searchParams.get('q') || line.text.toLowerCase().includes(u.searchParams.get('q')!.toLowerCase()));
  async function route(req: IncomingMessage, res: ServerResponse) {
    validate(req);
    const raw = req.url ?? '/'; if (!raw.startsWith('/') || raw.startsWith('//') || /[\\\x00-\x20\x7f]/.test(raw)) fail('invalid_request',400);
    const u = new URL(raw,'http://panel.invalid'), path = u.pathname, method = req.method;
    if (path.startsWith('/media/') && options.mediaRoute && await options.mediaRoute(req, res)) return;
    if (!path.startsWith('/api/')) return staticFile(req,res,raw.split('?')[0]);
    if (method === 'GET' && path === '/api/session') return json(res,sessionBody(req));
    if (method === 'POST' && ['/api/session/login','/api/session/bootstrap'].includes(path)) {
      const input = await body(req), peer = req.socket.remoteAddress ?? '', secure = isHttpsOrigin(req);
      const result = path.endsWith('bootstrap') ? await auth.bootstrapLogin(input,peer,secure) : await auth.login(input,peer,secure);
      res.setHeader('Set-Cookie',result.cookie); return json(res,{ ...result.body, managed: config.getGlobal('upstream.mode') === 'managed' });
    }
    const session = auth.session(req); if (!session) fail('unauthenticated',401);
    const alive = () => auth.sessions.has(session.key) && Date.now()-session.created <= auth.absoluteMs() && Date.now()-(auth.sessions.get(session.key)?.last ?? 0) <= auth.idleMs();
    if (!['GET','HEAD'].includes(method ?? '')) auth.csrf(req,session);
    if (method === 'GET') {
      if (path === '/api/messages') {
        const q = pageQuery(u), p = u.searchParams;
        if (!config.getGlobal('messageLog.enabled')) return json(res,paginate([],{...q,q:''}));
        // One conversation: GET /api/chats/:id/messages pages its upstream history. Without a thread
        // this is "全部消息": the projection merged with recent upstream history (survives restarts).
        const rows = p.get('thread') ? messages() : await history.all();
        return json(res,paginate(rows.filter(messageFilter(p)),{...q,q:''}));
      }
      const chatHistory = /^\/api\/chats\/([^/]+)\/messages$/.exec(path);
      if (chatHistory) return json(res,config.getGlobal('messageLog.enabled') ? await history.page(decodeURIComponent(chatHistory[1]),u.searchParams) : {items:[],nextCursor:null});
      const msg = /^\/api\/messages\/([^/]+)$/.exec(path);
      if (msg) {
        const id = decodeURIComponent(msg[1]), m = messages().find(m => m.id === id) ?? (config.getGlobal('messageLog.enabled') ? await history.one(id) : undefined); if (!m) fail('not_found',404);
        const fresh = await native.message(id).catch(() => undefined);
        // Refresh body/media from upstream, except after a recall: upstream then holds only a stub and
        // the row keeps the content stored at receive time.
        if (fresh?.recall) Object.assign(m,markRecalled(m,{recalledAt:fresh.recall.recalledAt || fresh.recall.observedAt}));
        else if (fresh) { m.body = config.getGlobal('messageLog.includeBody') ? fresh.body ?? '' : ''; const media = projectMedia(fresh); if (media) m.media = {...media,...(options.mediaLink ? {url:options.mediaLink(id,media.kind)}:{})}; }
        return json(res,{message:m,onebot:config.getGlobal('messageLog.includeBody') ? store.panelMessageEvent(config.getGlobal('upstream.accountId'),id,u.searchParams.get('endpoint') ?? undefined):null});
      }
      if (path === '/api/sends') {
        const rows = (await sends()).filter(s => (!u.searchParams.get('state') || s.state === u.searchParams.get('state') && !(u.searchParams.get('state') === 'needs_review' && s.detail?.startsWith('Manual review:'))) && (!u.searchParams.get('endpoint') || s.endpoint === u.searchParams.get('endpoint')));
        rows.sort((a,b) => Number(b.state === 'needs_review')-Number(a.state === 'needs_review'));
        const result = paginate(rows,pageQuery(u)); return json(res,result);
      }
      const detail = /^\/api\/sends\/([^/]+)$/.exec(path);
      if (detail) { const row = await send(decodeURIComponent(detail[1])), current = await status(row); return json(res,{send:await send(row.id),status:current}); }
      if (path === '/api/overview') return json(res,await overview());
      if (path === '/api/client') return json(res,await client.state());
      if (path === '/api/endpoints') return json(res,endpoints());
      if (path === '/api/config') return json(res,config.snapshot());
      if (path === '/api/about') return json(res,{ version: options.version ?? '0.1.0', node: process.version, uptimeSeconds: process.uptime(), platform: process.platform });
      const sync = /^\/api\/chats\/sync\/([^/]+)$/.exec(path);
      if (sync) {
        const ids = syncs.get(decodeURIComponent(sync[1])); if (!ids) fail('not_found',404);
        const [contacts,groups] = await Promise.all([native.operation(ids.contacts),native.operation(ids.groups)]);
        const part = (op: typeof contacts) => ({state:op.state,...(plain(op.result) && typeof op.result.code === 'string' ? {code:op.result.code}:{})});
        const states = [contacts.state,groups.state];
        return json(res,{state:states.some(v => ['failed','cancelled'].includes(v)) ? 'failed' : states.every(v => v === 'succeeded') ? 'succeeded' : 'running',contacts:part(contacts),groups:part(groups)});
      }
      if (path === '/api/chats') return json(res,paginate((await chats()).filter(c => !u.searchParams.get('kind') || c.kind === u.searchParams.get('kind')),pageQuery(u)));
      if (path === '/api/debug/actions') return json(res,DEBUG_ACTIONS);
      if (path === '/api/logs') return json(res,paginate(streams.logs.filter(l => logMatches(l,u)),pageQuery(u)));
      if (path === '/api/state/stream') return streams.subscribe('state',res,{ event:'ready',data:await overview() },alive);
      if (path === '/api/logs/stream') return streams.subscribe('logs',res,{ event:'ready',data:paginate(streams.logs.filter(l => logMatches(l,u)),pageQuery(u)) },alive,e => e.event !== 'log' || logMatches(e.data,u));
      if (path === '/api/debug/stream') {
        streams.subscribe('debug',res,{ event:'ready',data:{ at:new Date().toISOString() } },alive,e => !['event','action','upstream'].includes(e.event) || (e.data !== null && 'kind' in e.data && (!u.searchParams.get('kind') || e.data.kind === u.searchParams.get('kind')) && (!u.searchParams.get('endpoint') || ('endpoint' in e.data && e.data.endpoint === u.searchParams.get('endpoint')))), streams.activities.map(row => ({ event: row.kind, id: String(row.id), data: row }) as import('../contract/panel-api.ts').DebugStreamEvent));
        return;
      }
      if (path === '/api/client/login/qr' || path === '/api/client/avatar') {
        const generation = Number(u.searchParams.get('generation'));
        if (path.endsWith('/qr') && (!Number.isSafeInteger(generation) || generation < 1)) fail('invalid_request',400);
        const binary = path.endsWith('/qr') ? await client.qr(text(u.searchParams.get('attemptId'),'attemptId'),generation) : await options.runtime.avatar(u.searchParams.get('native') ?? undefined);
        res.writeHead(200,{ 'Content-Type':binary.contentType }); return res.end(binary.bytes);
      }
      const avatar = /^\/api\/avatars\/([^/]+)$/.exec(path);
      if (avatar) {
        const room = u.searchParams.get('room') || undefined;
        const hit = await avatars.get(decodeURIComponent(avatar[1]),room);
        // Still being fetched upstream: not cacheable, the panel asks again shortly.
        if (hit === 'refreshing') { res.setHeader('Cache-Control','no-store'); res.setHeader('Retry-After','2'); fail('avatar_refreshing',404); }
        if (!hit) { res.setHeader('Cache-Control',`private, max-age=${avatars.missTtlMs/1000}`); fail('avatar_unavailable',404); }
        const headers = { 'Cache-Control':`private, max-age=${avatars.ttlMs/1000}`, ETag:hit.etag };
        if (req.headers['if-none-match'] === hit.etag) { res.writeHead(304,headers); return res.end(); }
        res.writeHead(200,{ ...headers,'Content-Type':hit.contentType,'Content-Length':hit.bytes.length }); return res.end(hit.bytes);
      }
      const ep = /^\/api\/endpoints\/([^/]+)(\/logs)?$/.exec(path);
      if (ep) {
        const id = decodeURIComponent(ep[1]); endpoint(id);
        if (!ep[2]) return json(res,config.endpointEditor(id,flat => toEndpointDto(flat,options.endpointRuntime(id))));
        const q = pageQuery(u), page = q.page!, pageSize = q.pageSize!;
        const rows = store.endpointLogs(id,{ offset:(page-1)*pageSize,limit:pageSize,q:q.q,kind:u.searchParams.get('kind') ?? undefined,result:u.searchParams.get('result') ?? undefined });
        return json(res,{ items:rows.items.map(toEndpointLogDto),total:rows.total,page,pageSize });
      }
    }
    if (method === 'POST' && path === '/api/debug/upload') {
      const upstreamLimit = (await native.capabilities()).mediaUploadMaxBytes;
      const configuredLimit = config.getGlobal('media.upload.maxBytes');
      const limit = configuredLimit ? Math.min(configuredLimit, upstreamLimit) : upstreamLimit;
      const uploaded = await streamDebugUpload(req,{ dataDir:options.dataDir,maxBytes:limit }); return json(res,{ file:uploaded.file },201);
    }
    if (!['POST','PATCH','DELETE'].includes(method ?? '')) fail('not_found',404);
    const input = await body(req);
    const sendMutation = /^\/api\/sends\/([^/]+)\/(reconcile|review|cancel)$/.exec(path);
    if (sendMutation && method === 'POST') {
      const row = await send(decodeURIComponent(sendMutation[1])), key = row.id.slice(row.endpoint.length+1);
      if (sendMutation[2] === 'review') {
        const b = shape(input,['resolution']); if (b.resolution !== 'sent' && b.resolution !== 'not_sent') fail('invalid_request',400);
        store.reviewSend(row.endpoint,key,b.resolution); return json(res,await send(row.id));
      }
      shape(input,[]);
      if (sendMutation[2] === 'cancel') { if (!options.cancelSend) fail('upstream_failed',502); await options.cancelSend(row.endpoint,key); return json(res,await send(row.id)); }
      const current = await status(row); return json(res,{send:await send(row.id),status:current});
    }
    if (path === '/api/session/logout' && method === 'POST') { shape(input,[]); res.setHeader('Set-Cookie',auth.logout(session,isHttpsOrigin(req))); return json(res,{ authenticated:false }); }
    if (path === '/api/session/password' && method === 'POST') { res.setHeader('Set-Cookie',await auth.change(input,req.socket.remoteAddress ?? '',isHttpsOrigin(req))); return json(res,{ authenticated:false }); }
    if (path === '/api/config' && method === 'PATCH') { const b = shape(input,['revision','values']); return json(res,await config.patchGlobal(b.revision,b.values as ValuePatch<GlobalKey>)); }
    if (path === '/api/config/apply' && method === 'POST') { shape(input,[]); return json(res,await config.apply()); }
    if (path === '/api/endpoints' && method === 'POST') {
      const b = shape(input,['values']), result = await config.createEndpoint(b.values as ValuePatch<EndpointKey>);
      return json(res,config.endpointEditor(result.flat['endpoints[].id'], flat => toEndpointDto(flat, options.endpointRuntime(result.flat['endpoints[].id']))),201);
    }
    const ep = /^\/api\/endpoints\/([^/]+)$/.exec(path);
    if (ep && ['PATCH','DELETE'].includes(method!)) {
      const id = decodeURIComponent(ep[1]), b = shape(input,method === 'PATCH' ? ['revision','values'] : ['revision']);
      if (method === 'DELETE') { await config.deleteEndpoint(id,b.revision); return json(res,{ deleted:true }); }
      await config.patchEndpoint(id,b.revision,b.values as ValuePatch<EndpointKey>); return json(res,config.endpointEditor(id, flat => toEndpointDto(flat, options.endpointRuntime(id))));
    }
    if (path === '/api/chats/sync' && method === 'POST') {
      shape(input,[]); const [contacts,groups] = await Promise.all([native.syncContacts(),native.syncGroups()]);
      const operationId = randomUUID(); syncs.set(operationId,{contacts:contacts.id,groups:groups.id});
      while (syncs.size > 100) syncs.delete(syncs.keys().next().value!);
      return json(res,{ operationId },202);
    }
    const chat = /^\/api\/chats\/([^/]+)$/.exec(path);
    if (chat && method === 'PATCH') {
      const b = shape(input,['forward']); if (!['default','on','off'].includes(b.forward as string)) fail('invalid_request',400);
      const id = decodeURIComponent(chat[1]), row = (await chats()).find(c => c.id === id); if (!row) fail('not_found',404);
      store.setConversation(id,b.forward as Chat['forward']); return json(res,{ ...row,forward:b.forward });
    }
    if (path === '/api/debug/invoke' && method === 'POST') {
      const b = shape(input,['action','params','as_endpoint']); text(b.action,'action');
      if (b.params !== undefined && !plain(b.params)) fail('invalid_request',400);
      const identity = b.as_endpoint === undefined ? { kind:'panel' as const } : { kind:'endpoint' as const,endpointId:text(b.as_endpoint,'as_endpoint') };
      if (identity.kind === 'endpoint') endpoint(identity.endpointId);
      const started = Date.now();
      const doc = DEBUG_ACTIONS.find(a => a.name === b.action || a.aliases.includes(b.action as string));
      const params: Record<string,unknown> = { ...(b.params as Record<string,unknown> | undefined) };
      // Catalog: a send without a caller key gets debug-<uuid>, so its progress can be followed.
      if (doc?.tracksSend && doc.params.some(p => p.name === 'idempotency_key') && (typeof params.idempotency_key !== 'string' || !params.idempotency_key)) params.idempotency_key = `debug-${randomUUID()}`;
      const result = await recorder.run(() => options.dispatcher.invoke({ action:b.action,params } as ActionRequest,identity));
      const who = identity.kind === 'panel' ? 'panel' : `endpoint ${identity.endpointId}`;
      const response = result.result;
      options.log?.(`debug invoke ${b.action as string} as ${who}: retcode ${response.retcode}${response.wording ? ` (${response.wording})` : ''}`, response.retcode === 0 ? 'info' : 'warn', 'panel-debug');
      const key = doc?.tracksSend && typeof params.idempotency_key === 'string' ? params.idempotency_key : undefined;
      const sendStages = key ? await sendTracker.begin(identity.kind === 'panel' ? 'panel' : identity.endpointId,key,started) : undefined;
      return json(res,{ response,upstream:result.upstream,ms:Date.now()-started,...(sendStages ? { sendStages } : {}) });
    }
    if (path.startsWith('/api/client/') && method === 'POST') {
      if (path === '/api/client/login') {
        const b = shape(input,['strategy']); if (b.strategy !== undefined && !['auto','saved-device','qr'].includes(b.strategy as string)) fail('invalid_request',400);
        return json(res,await client.start(b.strategy as 'auto' | 'saved-device' | 'qr' | undefined),202);
      }
      if (path === '/api/client/login/refresh' || path === '/api/client/login/cancel') {
        const b = shape(input,['attemptId']), id = text(b.attemptId,'attemptId');
        return json(res,path.endsWith('refresh') ? await client.refresh(id) : await client.cancel(id),path.endsWith('refresh') ? 202 : 200);
      }
      shape(input,[]);
      switch (path) {
        case '/api/client/connect': await native.connect(); break;
        case '/api/client/disconnect': await native.disconnect(); break;
        case '/api/client/logout': await native.logoutLocal(); break;
        case '/api/client/restart': await options.runtime.restart(); break;
        case '/api/client/skip-to-latest': await options.runtime.skipToLatest(); break;
        default: fail('not_found',404);
      }
      return json(res,await client.state(),path.endsWith('connect') && !path.endsWith('disconnect') || path.endsWith('restart') ? 202 : 200);
    }
    fail('not_found',404);
  }
  let mutation: Promise<void> = Promise.resolve();
  const server = createServer((req,res) => {
    res.setHeader('Cache-Control','no-store'); res.setHeader('X-Content-Type-Options','nosniff'); res.setHeader('X-Frame-Options','DENY'); res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    const run = () => route(req,res).then(async () => {
      if (['POST','PATCH','DELETE'].includes(req.method ?? '') && res.statusCode < 400 && streams.stateSubscribers > 0 && !req.url?.startsWith('/api/session/')) {
        const snapshot = await overview();
        streams.state({ event: 'ready', data: snapshot });
      }
    }).catch((error: unknown) => {
      if (res.headersSent) { res.end(); return; }
      const known = error instanceof ConfigError || error instanceof ManagerError;
      const nativeError = plain(error) ? error : error instanceof Error ? error as Error & { status?: unknown; code?: unknown } : {};
      const nativeStatus = 'status' in nativeError && typeof nativeError.status === 'number' && nativeError.status >= 400 && nativeError.status <= 599 ? nativeError.status : 502;
      const code = known ? error.code : error instanceof URIError || error instanceof SyntaxError ? 'invalid_request' : 'code' in nativeError && typeof nativeError.code === 'string' ? nativeError.code : 'upstream_failed';
      json(res,{ error:{ code,...('upstreamMessage' in nativeError && typeof nativeError.upstreamMessage === 'string' ? {message:nativeError.upstreamMessage}:{}),wording:error instanceof ConfigError ? error.wording : code,...(error instanceof ConfigError && error.fields ? { fields:error.fields } : {}) } },known ? error.status : code === 'invalid_request' ? 400 : nativeStatus);
    });
    if (['GET','HEAD'].includes(req.method ?? '')) void run(); else { mutation = mutation.then(run,run).then(() => undefined); }
  });
  try {
    await new Promise<void>((ok,reject) => { server.once('error',reject); server.listen(port,host,() => { server.off('error',reject); ok(); }); });
  } catch (error) { auth.close(); storage.close(); throw error; }
  const address = server.address(); if (address && typeof address === 'object') boundPort = address.port;
  const staticOrigin = typeof options.publicOrigin === 'string' ? options.publicOrigin : undefined;
  config.setDerivePublicBaseUrl(() => `${staticOrigin ?? `http://${host.includes(':') ? `[${host}]` : host}:${boundPort}`}/media/`);
  return { server, auth, client, streams, recorder, port:boundPort, publishMessage,
    /** Upstream send.updated / job.updated: re-read sends started from the debug page. */
    sendEvent: () => sendTracker.size ? sendTracker.refresh() : Promise.resolve(),
    close:async () => { server.closeAllConnections(); await new Promise<void>((ok,reject) => server.close(e => e ? reject(e) : ok())); client.close(); streams.close(); auth.close(); storage.close(); } };
}
