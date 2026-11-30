import { ConfigStore } from '../src/config/store.ts';

// Unauthenticated panel liveness only; no native token or login state.
const dataDir = process.env.SOLWIND_DATA_DIR ?? '/data';
const config = new ConfigStore({ dataDir, displayDataDir: dataDir }).gatewayConfig();
const host = ['0.0.0.0', '::'].includes(config.manager.host) ? '127.0.0.1' : config.manager.host;
const authority = host.includes(':') ? `[${host}]` : host;
try {
  const response = await fetch(`http://${authority}:${config.manager.port}/api/session`, { signal: AbortSignal.timeout(4000) });
  process.exitCode = response.ok ? 0 : 1;
} catch { process.exitCode = 1; }
