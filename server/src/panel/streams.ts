import type { ServerResponse } from 'node:http';
import type { StateStreamEvent, LogStreamEvent, DebugStreamEvent, ActivityRow, LogLine } from '../contract/panel-api.ts';

type StreamEvent = StateStreamEvent | LogStreamEvent | DebugStreamEvent;
/** Producer hooks are called by runtime; no independent native intake or ACK consumer. */
export class PanelStreams {
  readonly activities: ActivityRow[] = [];
  readonly logs: LogLine[] = [];
  private listeners = new Set<{ channel: string; send: (event: StreamEvent) => void }>();
  private activityId = 0;
  private logLevel: LogLine['level'] = 'debug';
  private logMaxEntries = 3000;
  configureLogs(level: LogLine['level'], maxEntries: number) {
    this.logLevel = level; this.logMaxEntries = maxEntries;
    this.logs.splice(0, Math.max(0, this.logs.length - maxEntries));
  }
  get stateSubscribers() { return [...this.listeners].filter(l => l.channel === 'state').length; }
  get debugSubscribers() { return [...this.listeners].filter(l => l.channel === 'debug').length; }
  subscribe(channel: string, res: ServerResponse, ready: StreamEvent, alive: () => boolean, filter: (e: StreamEvent) => boolean = () => true, replay: StreamEvent[] = []) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    let blocked = false, dropped = 0;
    const write = (e: StreamEvent) => { blocked = !res.write(`${e.id ? `id: ${e.id}\n` : ''}event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`); };
    const listener = { channel, send: (e: StreamEvent) => {
      if (!alive()) { res.end(); return; }
      if (!filter(e)) return;
      if (blocked) { dropped++; return; }
      write(e);
    } };
    const drain = () => {
      blocked = false;
      if (dropped) { const count = dropped; dropped = 0;
        if (channel === 'state') { res.end(); return; } // reconnect fetches a current snapshot
        write({ event: 'dropped', data: { count } });
      }
    };
    const timer = setInterval(() => { if (!alive()) res.end(); else if (!blocked) blocked = !res.write(': keepalive\n\n'); }, 15000);
    timer.unref();
    res.on('drain', drain);
    res.once('close', () => { clearInterval(timer); this.listeners.delete(listener); res.off('drain', drain); });
    this.listeners.add(listener); write(ready);
    for (const event of replay) listener.send(event);
  }
  state(event: StateStreamEvent) { this.publish('state', event); }
  log(line: LogLine) {
    const levels = ['debug', 'info', 'warn', 'error'];
    if (levels.indexOf(line.level) < levels.indexOf(this.logLevel)) return false;
    this.logs.push(line); if (this.logs.length > this.logMaxEntries) this.logs.shift();
    this.publish('logs', { event: 'log', data: line });
    return true;
  }
  activity(row: Omit<ActivityRow, 'id'>) {
    if (!this.debugSubscribers) return;
    const value = { ...row, id: ++this.activityId };
    this.activities.unshift(value); if (this.activities.length > 300) this.activities.pop();
    this.publish('debug', { event: value.kind, id: String(value.id), data: value } as DebugStreamEvent);
  }
  private publish(channel: string, event: StreamEvent) { for (const l of this.listeners) if (l.channel === channel) l.send(event); }
  close() { this.listeners.clear(); }
}
