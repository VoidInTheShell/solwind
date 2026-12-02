import test from 'node:test';
import { request as httpRequest } from 'node:http';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPanel } from '../src/panel/server.ts';
import type { PanelOptions } from '../src/panel/server.ts';
import { ConfigStore } from '../src/config/store.ts';
import { UpstreamCallRecorder, traceNativePort } from '../src/panel/debug-actions.ts';
import type { NativePort } from '../src/contract/native.ts';
import type { ClientState } from '../src/contract/panel-api.ts';

async function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'solwind-panel-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const root = join(dir,'web'); mkdirSync(root); writeFileSync(join(root,'index.html'),'<html>frozen fixture</html>'); writeFileSync(join(root,'app.js'),'fixture');
  const calls: string[] = []; let available = true;
  const op = { accountId:'fixture',createdAt:'',id:'op_fixture',kind:'login',result:{qrGeneration:2,expiresAt:2000000000},state:'awaiting_scan',updatedAt:'' };
  const recorder = new UpstreamCallRecorder();
  const native = traceNativePort({
    account: async () => ({ id:'fixture',ownUsername:'wxid_fixture_self',alias:null,authenticated:true,connection:'online',autoConnect:true }),
    login:async () => { calls.push('login'); return op; }, loginAttempt:async () => op,
    cancelLogin:async () => { calls.push('cancel'); return op; }, loginQr:async () => Buffer.from('fixture_qr'),
    connect:async () => { calls.push('connect'); return op; }, disconnect:async () => { calls.push('disconnect'); },logoutLocal:async () => { calls.push('logout'); },
    syncContacts:async () => { calls.push('contacts'); return op; },syncGroups:async () => { calls.push('groups'); return {...op,id:'group_op'}; },
    capabilities:async () => ({mediaUploadMaxBytes:200}),
    threads:async () => ({items:[{id:'thread_fixture',peerId:'wxid_fixture_peer',displayName:'Fixture',kind:'direct',classification:null,lastMessage:null}],nextCursor:null}),
    contact:async (id: string) => ({id,username:id,relation:'friend'}),
  } as unknown as NativePort,recorder);
  const config = new ConfigStore({dataDir:dir});
  const state: ClientState = {account:null,session:{kind:'first_run',step:'awaiting_scan'},daemon:{kind:'ready'},login:null};
  const conversations: { native:string;forward:'default'|'on'|'off';last_inbound_at:null }[] = [];
  const options: PanelOptions = {dataDir:dir,config,native,host:'127.0.0.1',port:0,webRoot:root,bootstrapToken:'fixture_bootstrap_token',recorder,
    dispatcher:{invoke:async (_req,identity) => { calls.push(JSON.stringify(identity)); await native.account(); return {status:'ok',retcode:0,data:{},echo:null}; }},
    store:{configurePanelMessages:() => {},recordPanelMessage:() => {},panelMessages:() => [],panelMessage:() => undefined,panelMessageEvent:() => null,peer:(_kind,native) => ({kind:'user',native,num:1234567890,first_seen:''}),endpointLogs:() => ({items:[],total:0}),sendIntents:() => ({items:[],total:0}),deliveries:() => [],conversations:() => conversations,setConversation:(native,forward) => {conversations.push({native,forward,last_inbound_at:null});},reviewSend:() => {}},
    runtime:{ state:async () => available ? state : {account:null,session:null,daemon:{kind:'starting'},login:null}, restart:async () => {calls.push('restart');},skipToLatest:async () => {calls.push('skip');},avatar:async () => ({bytes:Buffer.from('avatar'),contentType:'image/png'})},
    metrics:() => ({inbound24h:0,forwarded24h:0,filtered24h:0,outbound24h:0,needsReview:0,failed24h:0,idMap:{users:0,groups:0,messages:0},storage:{dbMB:0,mediaCacheMB:0,mediaCacheLimitMB:0},lagEvents:0}),needsReview:() => [],endpointRuntime:() => ({state:'stopped'})};
  const panel = await startPanel(options); t.after(() => panel.close());
  const origin = `http://127.0.0.1:${panel.port}`;
  let cookie = '', csrf = '';
  async function request(path:string,method='GET',data?:unknown,headers:Record<string,string>={}) {
    const response = await fetch(origin+path,{method,headers:{cookie,origin,'content-type':'application/json','x-csrf-token':csrf,...headers},...(data === undefined ? {} : {body:JSON.stringify(data)})});
    return response;
  }
  async function bootstrap() {
    const r = await request('/api/session/bootstrap','POST',{bootstrapToken:'fixture_bootstrap_token',password:'fixture_password_123'});
    assert.equal(r.status,200); cookie = r.headers.get('set-cookie')!.split(';')[0]; csrf = (await r.json()).csrfToken;
    assert.match(r.headers.get('set-cookie')!,/HttpOnly; SameSite=Strict; Path=\//);
  }
  return { ...panel,native,options,dir,root,config,calls,request,bootstrap,origin,setUnavailable:() => {available=false;},get cookie() {return cookie;},get csrf(){return csrf;} };
}

test('panel auth boundary, fresh initialization, logout and password invalidate sessions',async t => {
  const f = await fixture(t);
  assert.deepEqual(await (await f.request('/api/session')).json(),{initialized:false,authenticated:false,managed:true});
  assert.equal((await f.request('/api/config')).status,401);
  await f.bootstrap();
  assert.equal((await f.request('/api/config/apply','POST',{}, {'x-csrf-token':'bad'})).status,403);
  assert.equal((await f.request('/api/config','GET',undefined,{origin:'http://evil.example'})).status,403);
  const rejectedHost = await new Promise<number | undefined>((ok,reject) => { const r = httpRequest(f.origin+'/api/config',{headers:{host:'evil.example'}},res => {res.resume();ok(res.statusCode);}); r.on('error',reject);r.end(); });
  assert.equal(rejectedHost,403);
  assert.equal((await f.request('/api/session/password','POST',{currentPassword:'fixture_password_123',newPassword:'fixture_next_password'})).status,200);
  assert.equal((await f.request('/api/config')).status,401);
  const login = await f.request('/api/session/login','POST',{password:'fixture_next_password'}); assert.equal(login.status,200);
});

test('panel config, endpoints, chat sync and real dispatcher identity use contract shapes',async t => {
  const f = await fixture(t); await f.bootstrap();
  const create = await f.request('/api/endpoints','POST',{values:{'endpoints[].id':'fixture','endpoints[].role':'Api','endpoints[].policy.inbound.groupMode':'blocklist','endpoints[].accessToken':'fixture_secret_token'}});
  assert.equal(create.status,201); const ep = await create.json();
  assert.equal(ep.endpoint.kind,'ws-server'); assert.equal(ep.endpoint.role,'API'); assert.equal(ep.endpoint.policy.groupMode,'denylist');
  assert.deepEqual(ep.values['endpoints[].accessToken'],{configured:true});
  const patch = await f.request('/api/endpoints/fixture','PATCH',{revision:ep.revision,values:{'endpoints[].enabled':false}}); assert.equal(patch.status,200);
  assert.equal((await f.request('/api/endpoints/fixture','PATCH',{revision:ep.revision,values:{'endpoints[].enabled':true}})).status,409);
  const invoke = await f.request('/api/debug/invoke','POST',{action:'get_status',params:{},as_endpoint:'fixture'}); assert.equal(invoke.status,200);
  const result = await invoke.json(); assert.equal(result.response.retcode,0); assert.equal(result.upstream[0].method,'GET');
  assert.ok(f.calls.includes('{"kind":"endpoint","endpointId":"fixture"}'));
  const chats = await (await f.request('/api/chats?q=1234567890')).json(); assert.equal(chats.total,1); assert.equal(chats.items[0].peer,'P01');
  assert.equal((await f.request('/api/chats/thread_fixture','PATCH',{forward:'off'})).status,200);
  assert.equal((await f.request('/api/chats/sync','POST',{})).status,202); assert.ok(f.calls.includes('contacts') && f.calls.includes('groups'));
  const cfg = await (await f.request('/api/config')).json();
  assert.equal((await f.request('/api/config','PATCH',{revision:cfg.revision,values:{'media.upload.maxBytes':0}})).status,200);
  assert.equal((await f.request('/api/config/apply','POST',{})).status,200);
  assert.equal((await f.request('/api/ids/export')).status,404);
  assert.equal((await f.request('/api/client/logout','POST',{confirm:true})).status,400);
  assert.equal((await f.request('/api/endpoints/fixture','DELETE',{revision:f.config.revision})).status,200);
});

test('client native calls, local QR URL, daemon unavailable and runtime recovery hooks',async t => {
  const f = await fixture(t); await f.bootstrap();
  const login = await f.request('/api/client/login','POST',{strategy:'qr'}); assert.equal(login.status,202);
  const attempt = await login.json(); assert.match(attempt.qrUrl,/^\/api\/client\/login\/qr/);
  assert.equal((await f.request(attempt.qrUrl)).status,200);
  assert.equal((await f.request('/api/client/login/qr?attemptId=op_fixture&generation=1')).status,409);
  for (const action of ['connect','disconnect','logout','restart','skip-to-latest']) assert.ok((await f.request(`/api/client/${action}`,'POST',{})).ok);
  f.setUnavailable(); const client = await (await f.request('/api/client')).json(); assert.equal(client.account,null); assert.equal(client.session,null);
});

test('static SPA, assets and HEAD share panel listener; three authenticated SSE streams deliver live frames',async t => {
  const f = await fixture(t);
  assert.match(await (await f.request('/')).text(),/frozen fixture/);
  assert.match(await (await f.request('/client')).text(),/frozen fixture/);
  assert.equal((await f.request('/app.js','HEAD')).headers.get('content-length'),'7');
  assert.equal((await f.request('/missing.js')).status,404);
  await f.bootstrap();
  for (const channel of ['state','logs','debug']) {
    const abort = new AbortController();
    const r = await fetch(`${f.origin}/api/${channel}/stream`,{headers:{cookie:f.cookie},signal:abort.signal});
    assert.equal(r.headers.get('content-type'),'text/event-stream');
    const reader = r.body!.getReader(); const first = new TextDecoder().decode((await reader.read()).value); assert.match(first,/event: ready/);
    if (channel === 'logs') f.streams.log({at:'fixture',level:'info',source:'manager',text:'fixture'});
    if (channel === 'debug') f.streams.activity({at:'fixture',kind:'event',label:'fixture',summary:'fixture',payload:{}});
    if (channel === 'state') f.streams.state({event:'session',data:null});
    const next = new TextDecoder().decode((await reader.read()).value); assert.match(next,/event: (log|event|session)/);
    abort.abort();
  }
});

test('browser multipart upload is streamed to private staging, upstream limits and malformed input enforced',async t => {
  const f = await fixture(t); await f.bootstrap();
  const form = new FormData(); form.append('file',new Blob(['fixture bytes']),'fixture.txt');
  const r = await fetch(f.origin+'/api/debug/upload',{method:'POST',headers:{cookie:f.cookie,origin:f.origin,'x-csrf-token':f.csrf},body:form});
  assert.equal(r.status,201); assert.match((await r.json()).file,/^file:/);
  const large = new FormData(); large.append('file',new Blob(['x'.repeat(201)]),'fixture.txt');
  assert.equal((await fetch(f.origin+'/api/debug/upload',{method:'POST',headers:{cookie:f.cookie,origin:f.origin,'x-csrf-token':f.csrf},body:large})).status,413);
});


test('C3 chat reads include recorded activity, previews, group metadata and both sync operations',async t => {
  const f = await fixture(t); await f.bootstrap();
  f.native.threads = async () => ({items:[{id:'fixture_room@chatroom',peerId:'fixture_room@chatroom',displayName:'Fixture room',kind:'group',classification:null,lastMessage:null}],nextCursor:null}) as Awaited<ReturnType<NativePort['threads']>>;
  f.native.group = async () => ({ownerId:'wxid_fixture_self',administratorIds:[],isInGroup:true}) as Awaited<ReturnType<NativePort['group']>>;
  f.native.members = async () => ({items:[{id:'wxid_fixture_member'}],nextCursor:null}) as Awaited<ReturnType<NativePort['members']>>;
  f.options.messageRows = () => [{id:'fixture_preview',num:12,at:new Date().toISOString(),kind:'M01',thread:{id:'fixture_room@chatroom',num:13,name:'Fixture room',kind:'T02',peer:'P01'},sender:{id:'wxid_fixture_member',num:14,name:'Fixture member',peer:'P01'},body:'Fixture preview',direction:'incoming',deliveries:[]}];
  const config = f.config;
  await config.patchGlobal(config.revision,{'messageLog.enabled':true,'messageLog.includeBody':true});
  const chat = (await (await f.request('/api/chats')).json()).items[0];
  assert.equal(chat.in24h,1); assert.equal(chat.members,1); assert.equal(chat.myRole,'owner');
  assert.equal(chat.lastMessage.sender,'Fixture member'); assert.equal(chat.lastMessage.text,'Fixture preview');
  let groupState = 'running';
  const polled: string[] = [];
  f.native.operation = async id => { polled.push(id); return {id,state:id === 'group_op' ? groupState : 'succeeded',result:groupState === 'failed' ? {code:'fixture_sync_failed'}:{}} as Awaited<ReturnType<NativePort['operation']>>; };
  const sync = await (await f.request('/api/chats/sync','POST',{})).json();
  assert.notEqual(sync.operationId,'op_fixture');
  const url = '/api/chats/sync/'+sync.operationId;
  assert.equal((await (await f.request(url)).json()).state,'running');
  groupState = 'succeeded'; assert.equal((await (await f.request(url)).json()).state,'succeeded');
  groupState = 'failed'; const failed = await (await f.request(url)).json();
  assert.equal(failed.state,'failed'); assert.equal(failed.groups.code,'fixture_sync_failed');
  assert.ok(polled.includes('op_fixture') && polled.includes('group_op'));
  assert.equal((await f.request('/api/chats/sync/missing')).status,404);
});

test('B4: manager.allowedHosts and publicBaseUrl apply live for Host/Origin and Secure cookies', async t => {
  const f = await fixture(t); await f.bootstrap();
  const rawReq = (path: string, opts: { method?: string; headers: Record<string, string>; body?: string }) =>
    new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }>((resolve, reject) => {
      const req = httpRequest(f.origin + path, opts, res => {
        const chunks: Buffer[] = [];
        res.on('data', c => chunks.push(Buffer.from(c)));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end(opts.body);
    });

  // Initially rejected before adding to manager.allowedHosts.
  assert.equal((await rawReq('/api/session', { headers: { Host: 'lan.fixture.local:5088' } })).status, 403);

  // Hot-update manager.allowedHosts without restart.
  const cfg = await (await f.request('/api/config')).json();
  const patched = await f.request('/api/config', 'PATCH', {
    revision: cfg.revision,
    values: { 'manager.allowedHosts': ['lan.fixture.local:5088', 'https://proxy.fixture.example'] },
  });
  assert.equal(patched.status, 200);

  // Bare host:port accepts both http and https origins and does not set Secure cookie on HTTP login.
  assert.equal((await rawReq('/api/session', { headers: { Host: 'lan.fixture.local:5088', Origin: 'http://lan.fixture.local:5088' } })).status, 200);
  const lanLogin = await rawReq('/api/session/login', {
    method: 'POST',
    headers: { Host: 'lan.fixture.local:5088', Origin: 'http://lan.fixture.local:5088', 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'fixture_password_123' }),
  });
  assert.equal(lanLogin.status, 200);
  assert.doesNotMatch(String(lanLogin.headers['set-cookie']), /Secure/);

  // Explicit https:// origin rejects http:// origin and sets Secure cookie on HTTPS login.
  assert.equal((await rawReq('/api/session', { headers: { Host: 'proxy.fixture.example', Origin: 'http://proxy.fixture.example' } })).status, 403);
  const httpsLogin = await rawReq('/api/session/login', {
    method: 'POST',
    headers: { Host: 'proxy.fixture.example', Origin: 'https://proxy.fixture.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'fixture_password_123' }),
  });
  assert.equal(httpsLogin.status, 200);
  assert.match(String(httpsLogin.headers['set-cookie']), /Secure/);

  // Live update to media.proxy.publicBaseUrl also takes effect without restart.
  const cfg2 = await (await f.request('/api/config')).json();
  assert.equal((await f.request('/api/config', 'PATCH', {
    revision: cfg2.revision,
    values: { 'media.proxy.publicBaseUrl': 'https://media-entry.fixture.example/media/' },
  })).status, 200);
  assert.equal((await rawReq('/api/session', { headers: { Host: 'media-entry.fixture.example', Origin: 'https://media-entry.fixture.example' } })).status, 200);
});
