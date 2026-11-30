import { startSolwind } from './runtime/solwind.ts';

process.umask(0o077);
let stopping = false;
const startup = startSolwind({ log: line => console.log(JSON.stringify(line)) });
async function stop() {
  if (stopping) return;
  stopping = true;
  await (await startup.catch(() => undefined))?.close();
}
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
try { await startup; } catch (error) {
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' && /^[a-z_]{1,80}$/.test(error.code) ? error.code : 'startup_failed';
  console.error(JSON.stringify({ code: 'solwind_start_failed', reason: code }));
  process.exitCode = 1;
}
