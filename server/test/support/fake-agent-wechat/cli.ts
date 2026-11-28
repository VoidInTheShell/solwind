import { parseArgs } from 'node:util';
import { createFakeAgentWechat, loadScenario, replayScenario } from './index.ts';

const { values } = parseArgs({ options: { port: { type: 'string', default: '6174' }, scenario: { type: 'string', default: 'basic-private-and-group' }, token: { type: 'string' } } });
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port');
const scenarioPath = ['basic-private-and-group', 'media-and-voice', 'faults'].includes(values.scenario!) ? new URL(`./scenarios/${values.scenario}.json`, import.meta.url) : values.scenario!;
const scenario = await loadScenario(scenarioPath);
const fake = await createFakeAgentWechat({ port, token: values.token });
const replay = replayScenario(fake, scenario);
console.log(`URL: ${fake.url}\nAccount: ${fake.accountId}\nToken: ${fake.token}`);
let stopping = false;
const stop = async () => { if (stopping) return; stopping = true; replay.cancel(); await fake.close(); };
process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });
void replay.done.catch(async error => { console.error(`Scenario failed: ${error.message}`); process.exitCode = 1; await stop(); });
