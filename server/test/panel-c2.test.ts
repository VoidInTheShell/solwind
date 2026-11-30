import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startSolwind } from '../src/runtime/solwind.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { fixturePeerId } from './support/fake-agent-wechat/fixtures.ts';
import { ContractStore } from '../src/store/contract-store.ts';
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
  const user = runtime.store.peer('user',fixturePeerId).num;
  fake.control.fault({method:'POST',path:'/sends',sendState:'needs_review',times:1});
  const response = await runtime.dispatcher.invoke({action:'send_private_msg',params:{user_id:user,message:'Fixture send',idempotency_key:'fixture-review'}},{kind:'panel'});
  assert.equal(response.retcode,1504);
  let list = await (await request('/api/sends?state=needs_review')).json();
  assert.equal(list.total,1); const id = encodeURIComponent(list.items[0].id);
  const detail = await (await request('/api/sends/'+id)).json(); assert.equal(detail.status.needs_review,true);
  assert.equal((await request('/api/sends/'+id+'/reconcile',{})).status,200);
  assert.equal((await request('/api/sends/'+id+'/review',{resolution:'invalid'})).status,400);
  const before = fake.requests.filter(r => r.method === 'POST' && r.path.endsWith('/sends')).length;
  assert.equal((await request('/api/sends/'+id+'/cancel',{})).status,409);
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
  for (let i=0;i<3;i++) {
    const m = fake.control.commitMessage({id:'fixture_projection_'+i,threadId:fixturePeerId,body:'Fixture private body'});
    await runtime.intake.accept({cursor:String(100+i),kind:'message.committed',createdAt:new Date().toISOString(),data:{messageId:m.id,origin:'live'}});
  }
  const messages = await (await request('/api/messages')).json(); assert.equal(messages.total,2); assert.equal(messages.items[0].body,'');
  assert.equal((await (await request('/api/messages?category=chat&direction=incoming&kind=M01&q=fixture_projection')).json()).total,2);
  assert.equal((await (await request('/api/messages?endpoint=missing')).json()).total,0);
  assert.equal((await (await request('/api/messages?thread=missing')).json()).total,0);
  assert.equal((await request('/api/messages/missing')).status,404);
  assert.equal(runtime.store.panelMessages(fake.accountId).length,0);
  assert.equal((await (await request('/api/messages/'+messages.items[0].id)).json()).onebot,null);
  await runtime.config.patchGlobal(runtime.config.revision,{'messageLog.recordOutbound':false}); await runtime.config.apply();
  const outbound = fake.control.commitMessage({id:'fixture_outbound_hidden',threadId:fixturePeerId,direction:'outgoing'},'local_send');
  await runtime.intake.accept({cursor:'103',kind:'message.committed',createdAt:new Date().toISOString(),data:{messageId:outbound.id,origin:'local_send'}});
  assert.equal((await (await request('/api/messages')).json()).total,0);
  await runtime.config.patchGlobal(runtime.config.revision,{'messageLog.recordOutbound':true}); await runtime.config.apply();
  const visible = fake.control.commitMessage({id:'fixture_outbound_visible',threadId:fixturePeerId,direction:'outgoing'},'local_send');
  await runtime.intake.accept({cursor:'104',kind:'message.committed',createdAt:new Date().toISOString(),data:{messageId:visible.id,origin:'local_send'}});
  assert.equal((await (await request('/api/messages?direction=outgoing')).json()).total,1);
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
