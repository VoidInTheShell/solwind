import test from 'node:test';
import { request as httpRequest } from 'node:http';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startSolwind } from '../src/runtime/solwind.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { fixturePeerId } from './support/fake-agent-wechat/fixtures.ts';
import { ContractStore } from '../src/store/contract-store.ts';
import { toSendDtos } from '../src/panel/dto-mapper.ts';
import { NativeError } from '../src/native/client.ts';
import { projectMessage } from '../src/panel/messages.ts';
import { message as fixtureMessage } from './support/fake-agent-wechat/fixtures.ts';

test('panel send routes reconcile uncertain 1504, review without resend, and defer cancellation to upstream',async t => {
  const dir = mkdtempSync(join(tmpdir(),'solwind-c2-'));
  const fake = await createFakeAgentWechat();
  const tokenFile = join(dir,'token'); writeFileSync(tokenFile,fake.token,{mode:0o600});
  const runtime = await startSolwind({dataDir:dir,allowEphemeralPorts:true,bootstrapToken:'fixture_bootstrap',initialOverrides:{
    'upstream.mode':'headless','upstream.url':fake.url,'upstream.accountId':fake.accountId,'upstream.tokenFile':tokenFile,
    'manager.host':'127.0.0.1','manager.port':0,'upstream.sendTimeoutMs':1000,'upstream.statusIntervalMs':1000,
    'messageLog.enabled':true,'messageLog.persist':false,'messageLog.includeBody':false,'messageLog.maxEntries':2,
    'reliability.initialCursor':'zero',
  }});
  t.after(async () => {await runtime.close();await fake.close();rmSync(dir,{recursive:true,force:true});});
  const base = `http://127.0.0.1:${runtime.panel.port}`;
  const bootstrap = await fetch(base+'/api/session/bootstrap',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({bootstrapToken:'fixture_bootstrap',password:'fixture_password_123'})});
  const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0], csrf = (await bootstrap.json()).csrfToken;
  const request = (path:string, data?:unknown) => fetch(base+path,{method:data === undefined ? 'GET':'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json','X-CSRF-Token':csrf},...(data === undefined ? {}:{body:JSON.stringify(data)})});
  fake.control.seed({contacts:[{id:fixturePeerId,nickname:'Fixture peer'}]});
  const user = runtime.store.peer('user',fixturePeerId).num;
  fake.control.fault({method:'POST',path:'/sends',sendState:'needs_review',times:1});
  const response = await runtime.dispatcher.invoke({action:'send_private_msg',params:{user_id:user,message:'Fixture send',idempotency_key:'fixture-review'}},{kind:'panel'});
  assert.equal(response.retcode,1504);
  let list = await (await request('/api/sends?state=needs_review')).json();
  assert.equal(list.total,1); const id = encodeURIComponent(list.items[0].id);
  const detail = await (await request('/api/sends/'+id)).json(); assert.equal(detail.status.needs_review,true);
  assert.equal((await request('/api/sends/'+id+'/reconcile',{})).status,200);
  assert.equal((await request('/api/sends/'+id+'/review',{resolution:'invalid'})).status,400);
  const intent = runtime.store.send('panel','fixture-review')[0];
  assert.equal(toSendDtos([{...intent,payload:JSON.stringify({text:'x'.repeat(200)})}])[0].summary.length,120);
  assert.equal(toSendDtos([{...intent,payload:JSON.stringify({kind:'video'})}])[0].summary,'[video]');
  const error = new NativeError('fixture_code',409,'x'.repeat(3000));
  assert.equal(error.upstreamMessage?.length,2048); assert.ok(!error.message.includes('xxx')); assert.ok(!JSON.stringify(error).includes('xxx'));
  const before = fake.requests.filter(r => r.method === 'POST' && r.path.endsWith('/sends')).length;
  fake.control.fault({method:'POST',path:'/sends/*/cancel',status:409,body:{error:{code:'send_not_cancellable',message:'Fixture send has already started.'}},times:1});
  const refusal = await request('/api/sends/'+id+'/cancel',{});
  assert.equal(refusal.status,409);
  const refusalBody = await refusal.json(); assert.equal(refusalBody.error.wording,'send_not_cancellable'); assert.equal(refusalBody.error.message,'Fixture send has already started.');
  assert.equal(list.items[0].summary,'Fixture send'); assert.notEqual(list.items[0].thread,fixturePeerId);
  assert.equal((await request('/api/sends/'+id+'/review',{resolution:'not_sent'})).status,200);
  assert.equal(runtime.store.send('panel','fixture-review')[0].state,'needs_review');
  list = await (await request('/api/sends?state=needs_review')).json(); assert.equal(list.total,0);
  assert.equal((await (await request('/api/overview')).json()).metrics.needsReview,0);
  assert.equal(fake.requests.filter(r => r.method === 'POST' && r.path.endsWith('/sends')).length,before);
  assert.equal((await request('/api/sends/missing')).status,404);
  const pending = runtime.dispatcher.invoke({action:'send_private_msg',params:{user_id:user,message:'Fixture cancel',idempotency_key:'fixture-cancel'}},{kind:'panel'});
  await pending;
  const cancelled = await request('/api/sends/'+encodeURIComponent('panel:fixture-cancel')+'/cancel',{});
  assert.equal(cancelled.status,200); assert.equal((await cancelled.json()).state,'cancelled');
  await runtime.intake.stop();
  for (let i=0;i<3;i++) {
    const m = fake.control.commitMessage({id:'fixture_projection_'+i,threadId:fixturePeerId,body:'Fixture private body'});
    await runtime.intake.accept({cursor:String(100+i),kind:'message.committed',createdAt:new Date().toISOString(),data:{messageId:m.data.messageId,origin:'live'}});
  }
  const recalled = fake.control.updateMessage('fixture_projection_2',{recall:{observedAt:new Date().toISOString()},body:'Fixture recalled'});
  await runtime.intake.accept({cursor:'105',kind:'message.recalled',createdAt:new Date().toISOString(),data:{messageId:recalled.data.messageId,threadId:fixturePeerId,serverId:'18446744073709551001',observedAt:new Date().toISOString(),origin:'live',operatorId:'wxid_fixture_operator'}});
  const recalledView = await (await request('/api/messages/fixture_projection_2')).json();
  assert.equal(recalledView.message.kind,'M01'); assert.equal(recalledView.message.recalled,true); assert.equal(recalledView.message.recalledBy,'wxid_fixture_operator');
  fake.control.fault({method:'GET',path:'/messages/fixture_projection_2',status:410,times:1});
  await runtime.intake.accept({cursor:'106',kind:'message.recalled',createdAt:new Date().toISOString(),data:{messageId:'fixture_projection_2',threadId:fixturePeerId,serverId:'18446744073709551001',observedAt:new Date().toISOString(),origin:'live',operatorId:'wxid_fixture_other_operator'}});
  assert.equal((await (await request('/api/messages/fixture_projection_2')).json()).message.recalledBy,'wxid_fixture_other_operator');
  const messages = await (await request('/api/messages')).json(); assert.equal(messages.total,2); assert.equal(messages.items[0].body,'');
  // The recalled row keeps its chat kind (G1), so both projected rows are chat.
  assert.equal((await (await request('/api/messages?category=chat&direction=incoming&q=fixture_projection')).json()).total,2);
  assert.equal((await (await request('/api/messages?endpoint=missing')).json()).total,0);
  assert.equal((await (await request('/api/messages?thread=missing')).json()).total,0);
  assert.equal((await request('/api/messages/missing')).status,404);
  assert.equal(runtime.store.panelMessages(fake.accountId).length,0);
  assert.equal((await (await request('/api/messages/'+messages.items[0].id)).json()).onebot,null);
  await runtime.config.patchGlobal(runtime.config.revision,{'messageLog.recordOutbound':false}); await runtime.config.apply();
  const outbound = fake.control.commitMessage({id:'fixture_outbound_hidden',threadId:fixturePeerId,direction:'outgoing'},'local_send');
  await runtime.intake.accept({cursor:'107',kind:'message.committed',createdAt:new Date().toISOString(),data:{messageId:outbound.data.messageId,origin:'local_send'}});
  // 全部消息 also merges upstream history (C8); outbound rows stay hidden while recordOutbound is off.
  assert.ok(((await (await request('/api/messages')).json()).items as {direction:string}[]).every(m => m.direction !== 'outgoing'));
  await runtime.config.patchGlobal(runtime.config.revision,{'messageLog.recordOutbound':true}); await runtime.config.apply();
  const visible = fake.control.commitMessage({id:'fixture_outbound_visible',threadId:fixturePeerId,direction:'outgoing'},'local_send');
  await runtime.intake.accept({cursor:'108',kind:'message.committed',createdAt:new Date().toISOString(),data:{messageId:visible.data.messageId,origin:'local_send'}});
  assert.ok(((await (await request('/api/messages?direction=outgoing')).json()).items as {id:string}[]).some(m => m.id === 'fixture_outbound_visible'));
});

test('panel message projection persists a bounded disposable view across reopen', t => {
  const dir = mkdtempSync(join(tmpdir(),'solwind-c2-store-')); t.after(() => rmSync(dir,{recursive:true,force:true}));
  let store = new ContractStore({path:join(dir,'store.sqlite')});
  for (let i=0;i<3;i++) {
    const m = fixtureMessage({id:'fixture_projection_'+i,body:'Fixture body',createdAt:new Date(i*1000).toISOString()});
    store.recordPanelMessage(m.accountId,projectMessage(m,store,false),2);
  }
  const account = fixtureMessage({}).accountId;
  assert.equal(store.panelMessages(account).length,2); assert.equal(store.panelMessage(account,'fixture_projection_0'),undefined);
  store.close(); store = new ContractStore({path:join(dir,'store.sqlite')});
  assert.equal(store.panelMessage(account,'fixture_projection_2')!.body,'');
  store.configurePanelMessages({enabled:true,persist:false,includeBody:false,recordOutbound:false,maxEntries:2});
  assert.equal(store.panelMessages(account).length,0); store.close();
});


test('C3 media, embedded quote, forward, mentions and display-name projection degrade independently',t => {
  const dir = mkdtempSync(join(tmpdir(),'solwind-c3-view-')); t.after(() => rmSync(dir,{recursive:true,force:true}));
  const store = new ContractStore({path:join(dir,'store.sqlite')}); t.after(() => store.close());
  const native = fixtureMessage({id:'fixture_media',type:43,media:[{kind:'video',state:'available',byteLength:512,durationMs:2500,filename:'fixture.mp4'}],mentions:{state:'known',self:true,userIds:[]},quote:{senderName:'Fixture quote',embeddedText:'Fixture excerpt'},body:'Fixture body'}) as unknown as import('../src/contract/native.ts').NativeMessage;
  const prepared = {event:{kind:'message.updated',cursor:'1',createdAt:'',data:{messageId:native.id}},contact:{displayName:'Fixture display',nickname:'Fixture nickname',username:fixturePeerId}} as import('../src/contract/store.ts').PreparedInbound;
  const projected = projectMessage(native,store,true,prepared);
  assert.equal(projected.thread.name,'Fixture display'); assert.equal(projected.sender?.name,'Fixture display');
  assert.equal(projected.mentionsSelf,true); assert.deepEqual(projected.media,{kind:'video',state:'available',size:'512 B',duration:'2.5 s',name:'fixture.mp4'});
  assert.deepEqual(projected.quote,{name:'Fixture quote',text:'Fixture excerpt'});
  assert.equal(projectMessage({...native,media:[null,{}]},store,false).media?.state,'unknown');
  assert.equal(projectMessage(native,store,false).quote,undefined);
  const forward = projectMessage({...native,type:49,appMessageType:19,body:'Fixture title\nFixture line'},store,true);
  assert.deepEqual(forward.forward,{title:'Fixture title',lines:['Fixture line']});
});

test('C3 composed runtime trusts configured TLS origin and refreshes projection media links',async t => {
  const dir = mkdtempSync(join(tmpdir(),'solwind-c3-origin-'));
  const fake = await createFakeAgentWechat(); const tokenFile = join(dir,'token'); writeFileSync(tokenFile,fake.token,{mode:0o600});
  const runtime = await startSolwind({dataDir:dir,allowEphemeralPorts:true,bootstrapToken:'fixture_bootstrap',initialOverrides:{
    'upstream.mode':'headless','upstream.url':fake.url,'upstream.accountId':fake.accountId,'upstream.tokenFile':tokenFile,
    'manager.host':'127.0.0.1','manager.port':0,'media.proxy.publicBaseUrl':'https://panel.example.com/media/',
    'media.download.when':'on_demand','messageLog.enabled':true,'messageLog.persist':true,'messageLog.includeBody':true,'reliability.initialCursor':'zero',
  }});
  t.after(async () => {await runtime.close();await fake.close();rmSync(dir,{recursive:true,force:true});});
  const base = `http://127.0.0.1:${runtime.panel.port}`;
  const headers: Record<string,string> = {Host:'panel.example.com',Origin:'https://panel.example.com','Content-Type':'application/json'};
  const proxyRequest = async (path: string, options: {method?:string;headers:Record<string,string>;body?:string}) => new Promise<Response>((resolve,reject) => {
    const req = httpRequest(base+path,options,res => { const chunks: Buffer[] = []; res.on('data',chunk => chunks.push(Buffer.from(chunk))); res.on('end',() => resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:res.headers as Record<string,string>}))); });
    req.on('error',reject); req.end(options.body);
  });
  const bootstrap = await proxyRequest('/api/session/bootstrap',{method:'POST',headers,body:JSON.stringify({bootstrapToken:'fixture_bootstrap',password:'fixture_password_123'})});
  assert.equal(bootstrap.status,200,JSON.stringify(await bootstrap.clone().json())); assert.match(bootstrap.headers.get('set-cookie')!,/Secure/);
  headers.Cookie = bootstrap.headers.get('set-cookie')!.split(';')[0];
  const m = fake.control.commitMessage({id:'fixture_media_link',threadId:fixturePeerId,type:3});
  await runtime.intake.accept({cursor:'100',kind:'message.committed',createdAt:new Date().toISOString(),data:{messageId:m.data.messageId,origin:'live'}});
  const read = async () => (await (await proxyRequest('/api/messages',{headers})).json()).items[0];
  const first = await read(), second = await read();
  assert.match(first.media.url,/^https:\/\/panel.example.com\/media\//); assert.notEqual(first.media.url,second.media.url);
  assert.equal(runtime.store.panelMessage(fake.accountId,m.data.messageId)?.media?.url,undefined);
  assert.equal((await proxyRequest('/api/session',{headers:{...headers,Origin:'https://evil.example'}})).status,403);
});
