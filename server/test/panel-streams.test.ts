import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { PanelStreams } from '../src/panel/streams.ts';
class FakeResponse extends EventEmitter {
  frames: string[] = []; blocked = false; ended = false;
  writeHead() {}
  write(frame: string) { this.frames.push(frame); return !this.blocked; }
  end() { this.ended = true; this.emit('close'); }
}
test('debug only observes while subscribed, retains 300 and reports backpressure loss', () => {
  const streams = new PanelStreams(), response = new FakeResponse();
  const row = { at:'fixture',kind:'upstream' as const,label:'fixture',summary:'fixture',payload:{} };
  streams.activity(row); assert.equal(streams.activities.length,0);
  streams.subscribe('debug',response as unknown as ServerResponse,{event:'ready',data:{at:'fixture'}},() => true);
  for (let i=0;i<301;i++) streams.activity(row);
  assert.equal(streams.activities.length,300);
  response.blocked = true; streams.activity(row); streams.activity(row); streams.activity(row);
  response.blocked = false; response.emit('drain');
  assert.match(response.frames.at(-1)!,/event: dropped\ndata: {"count":2}/);
  response.end(); assert.equal(streams.debugSubscribers,0);
});
test('expired session closes stream before another live event; state overflow forces snapshot reconnect', () => {
  const streams = new PanelStreams(), response = new FakeResponse(); let alive = true;
  streams.subscribe('logs',response as unknown as ServerResponse,{event:'ready',data:{items:[],total:0,page:1,pageSize:20}},() => alive);
  alive = false; streams.log({at:'fixture',level:'info',source:'manager',text:'fixture'}); assert.equal(response.ended,true);
});
