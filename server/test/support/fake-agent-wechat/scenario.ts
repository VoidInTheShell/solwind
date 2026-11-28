import { readFile } from 'node:fs/promises';
import type { FakeAgentWechat, Seed, Fault } from './index.ts';
import type { JsonObject } from './schema.ts';

export type ScenarioAction = { atMs: number } & (
  | { action: 'emit'; kind: string; data?: any }
  | { action: 'seed'; seed: Seed }
  | { action: 'commit'; message: JsonObject; origin?: string }
  | { action: 'update'; id: string; patch: JsonObject }
  | { action: 'send' | 'job' | 'operation'; id: string; state: string; patch?: JsonObject }
  | { action: 'connection'; connection: string; authenticated?: boolean }
  | { action: 'fault'; fault: Fault }
  | { action: 'expireCursor' | 'disconnectSse' }
);
export interface Scenario { name?: string; seed?: Seed; faults?: Fault[]; timeline?: ScenarioAction[] }

/** JSON object, or JSONL: one seed/header record followed by timed action records. */
export async function loadScenario(path: string | URL): Promise<Scenario> {
  const text = await readFile(path, 'utf8');
  let parsed: any;
  try { parsed = JSON.parse(text); }
  catch {
    const records = text.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
    parsed = { timeline: [] };
    for (const record of records) {
      if (record.action) parsed.timeline.push(record);
      else { const { timeline = [], ...header } = record; Object.assign(parsed, header); parsed.timeline.push(...timeline); }
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Scenario must be an object');
  for (const event of parsed.timeline ?? []) {
    if (!Number.isFinite(event.atMs) || event.atMs < 0) throw new Error('Scenario atMs must be a nonnegative number');
    if (!['emit', 'seed', 'commit', 'update', 'send', 'job', 'operation', 'connection', 'fault', 'expireCursor', 'disconnectSse'].includes(event.action)) throw new Error(`Unknown scenario action: ${event.action}`);
  }
  return parsed;
}

/** Timers are relative to replay start; cancel resolves done and releases all timers. */
export function replayScenario(fake: FakeAgentWechat, scenario: Scenario, options: { speed?: number } = {}) {
  const speed = options.speed ?? 1;
  if (!Number.isFinite(speed) || speed <= 0) throw new Error('Scenario speed must be positive');
  fake.control.seed(scenario.seed ?? {});
  for (const fault of scenario.faults ?? []) fake.control.fault(fault);
  const timers = new Set<NodeJS.Timeout>();
  let remaining = scenario.timeline?.length ?? 0;
  let resolveDone: () => void, rejectDone: (e: unknown) => void;
  const done = new Promise<void>((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
  const cancel = () => { for (const timer of timers) clearTimeout(timer); timers.clear(); resolveDone(); unregister(); };
  const unregister = fake.control.onClose(cancel);
  const apply = (event: ScenarioAction) => {
    const c = fake.control;
    switch (event.action) {
      case 'emit': c.emit(event.kind, event.data); break;
      case 'seed': c.seed(event.seed); break;
      case 'commit': c.commitMessage(event.message, event.origin); break;
      case 'update': c.updateMessage(event.id, event.patch); break;
      case 'send': c.driveSend(event.id, event.state, event.patch); break;
      case 'job': c.driveJob(event.id, event.state, event.patch); break;
      case 'operation': c.driveOperation(event.id, event.state, event.patch); break;
      case 'connection': c.setConnection(event.connection, event.authenticated); break;
      case 'fault': c.fault(event.fault); break;
      case 'expireCursor': c.expireCursor(); break;
      case 'disconnectSse': c.disconnectSse(); break;
    }
  };
  if (!remaining) { resolveDone!(); unregister(); }
  for (const event of [...scenario.timeline ?? []].sort((a, b) => a.atMs - b.atMs)) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      try { apply(event); if (--remaining === 0) { resolveDone(); unregister(); } }
      catch (error) { for (const t of timers) clearTimeout(t); timers.clear(); unregister(); rejectDone(error); }
    }, event.atMs / speed);
    timers.add(timer);
  }
  return { done, cancel };
}
