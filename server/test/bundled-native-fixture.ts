// Synthetic child process for supervisor tests. Never connects to WeChat.
import http from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (process.argv.includes('--exit-early')) process.exit(7);
const index = process.argv.indexOf('--server-config');
const text = readFileSync(process.argv[index + 1], 'utf8');
const field = name => JSON.parse(text.match(new RegExp(`^${name} = (.+)$`, 'm'))[1]);
const listen = field('listen');
const token = readFileSync(field('tokenFile'), 'utf8').trim();
writeFileSync(join(field('dataDir'), 'fixture-state.json'), JSON.stringify({
  pid: process.pid, inheritedNativeToken: Object.hasOwn(process.env, 'WECHAT_TOKEN'),
  inheritedNativeData: Object.hasOwn(process.env, 'AGENT_WECHAT_DATA_DIR'),
}), { mode: 0o600 });
// Adversarial child output must be discarded by the supervisor, not relayed.
process.stderr.write(`fixture-sensitive-output-${token}\n`);
const server = http.createServer((req, res) => {
  if (req.url !== '/v1/status' || req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401); res.end(); return; }
  if (process.argv.includes('--unavailable')) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":{"code":"unavailable"}}'); return; }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ serverId: 'synthetic-bundled-server', state: 'ready', pid: process.pid,
    dataDir: field('dataDir'), ownershipGeneration: `synthetic-${process.pid}`, version: {
    product: process.argv.includes('--wrong-identity') ? 'not-native' : 'agent-wechat', backend: 'native', apiVersion: 1, capabilities: ['native-login'],
  } }));
});
server.listen(Number(listen.split(':').at(-1)), '127.0.0.1');
process.on('SIGTERM', () => { if (!process.argv.includes('--ignore-term')) server.close(() => process.exit(0)); });
