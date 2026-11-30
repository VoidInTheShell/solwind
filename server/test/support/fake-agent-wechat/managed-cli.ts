import { readFileSync } from 'node:fs';
import { createFakeAgentWechat } from './index.ts';

const path = process.argv[process.argv.indexOf('--server-config') + 1];
const config = readFileSync(path, 'utf8');
const field = (key: string) => JSON.parse(new RegExp(`^${key} = (.+)$`, 'm').exec(config)![1]) as string;
const listen = new URL('http://' + field('listen'));
const fake = await createFakeAgentWechat({ port: Number(listen.port), accountId: 'default',
  token: readFileSync(field('tokenFile'), 'utf8').trim(), dataDir: field('dataDir'), nativeLogin: true, accountExists: false });
process.once('SIGTERM', () => { void fake.close().then(() => process.exit(0)); });
