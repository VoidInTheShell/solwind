import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

process.umask(0o077);
const controller = new AbortController();
const log = code => {
  const safe = typeof code === 'string' && /^[a-z][a-z0-9_]{0,95}$/.test(code)
    ? code : 'management_event';
  console.error(JSON.stringify({ time: new Date().toISOString(), code: safe }));
};
const bundled = process.env.BUNDLED_NATIVE === '1';
let manager, native, startup, stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  controller.abort();
  const deadline = setTimeout(() => process.exit(1), bundled ? 45000 : 10000);
  deadline.unref();
  try {
    const acquired = await startup?.catch(() => undefined);
    await (manager ?? acquired)?.close();
  } catch { process.exitCode = 1; }
  try { await native?.close(); } catch { process.exitCode = 1; }
  clearTimeout(deadline);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

function bootstrapSecret(env) {
  if (env.MANAGER_BOOTSTRAP_TOKEN && env.MANAGER_BOOTSTRAP_TOKEN_FILE) throw new Error('invalid_configuration');
  let value = env.MANAGER_BOOTSTRAP_TOKEN;
  if (env.MANAGER_BOOTSTRAP_TOKEN_FILE) {
    value = readFileSync(env.MANAGER_BOOTSTRAP_TOKEN_FILE, 'utf8').replace(/\r?\n$/, '');
  }
  if (value !== undefined && (value.length < 16 || value.length > 4096 || /[^\x21-\x7e]/.test(value))) {
    throw new Error('invalid_configuration');
  }
  return value;
}
function portValue(value) {
  if (value === undefined) return undefined;
  if (!/^\d{1,5}$/.test(value) || Number(value) > 65535 || Number(value) < 1) throw new Error('invalid_configuration');
  return Number(value);
}
try {
  const dataRoot = resolve(process.env.MANAGER_DATA_DIR ?? './data');
  let env = process.env;
  if (bundled) {
    const { startBundledNative } = await import('../src/runtime/bundled-native.ts');
    native = await startBundledNative({ dataRoot, env, signal: controller.signal, log,
      onFatal: () => { process.exitCode = 1; void stop(); } });
    env = native.env;
    native.ready.catch(() => { if (!stopping) { log('bundled_native_not_ready'); process.exitCode = 1; void stop(); } });
  }
  const { startManager } = await import('../src/panel/legacy-server.ts');
  startup = startManager({
    dataRoot,
    webRoot: resolve(process.env.MANAGER_WEB_ROOT ?? './webui/dist'),
    host: process.env.MANAGER_HOST,
    port: portValue(process.env.MANAGER_PORT),
    bootstrapToken: bootstrapSecret(process.env),
    env, bundledNative: bundled, log, signal: controller.signal,
  });
  manager = await startup;
  if (stopping) await manager.close();
  else {
    const address = manager.address();
    console.log(JSON.stringify({ code: 'management_listening', address: address.address, port: address.port }));
  }
} catch {
  if (!stopping) {
    log('management_start_failed_check_configuration');
    process.exitCode = 1;
    await stop();
  }
}
