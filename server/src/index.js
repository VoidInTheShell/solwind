import { loadConfig } from './config.js';
import { startGateway } from './gateway.js';

process.umask(0o077);
let gateway, startup, stopping = false;
const startupController = new AbortController();
const log = code => console.error(JSON.stringify({ time: new Date().toISOString(), code }));
async function stop() {
  if (stopping) return;
  stopping = true;
  startupController.abort();
  const deadline = setTimeout(() => process.exit(1), 10000);
  deadline.unref();
  try {
    const acquired = await startup?.catch(() => undefined);
    await (gateway ?? acquired)?.close();
  } catch { process.exitCode = 1; }
  clearTimeout(deadline);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
try {
  const config = loadConfig();
  startup = startGateway(config, { log, signal: startupController.signal });
  gateway = await startup;
  if (stopping) await gateway.close();
  else console.log(JSON.stringify({ code: 'gateway_listening', address: gateway.address().address, port: gateway.address().port }));
} catch (error) {
  if (!stopping) {
    // Never render arbitrary upstream exception text, URLs, credentials or bodies.
    if (error.message?.startsWith('Invalid configuration:')) log(error.message);
    else log('gateway_start_failed_check_configuration_and_native_account');
    process.exitCode = 1;
    await stop();
  }
}
