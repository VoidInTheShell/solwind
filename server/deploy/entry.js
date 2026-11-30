import { existsSync } from "node:fs";
import { ConfigStore } from '../src/config/store.ts';

// Bootstrap defaults only; persisted configuration owns subsequent changes.
process.umask(0o077);
const dataDir = process.env.SOLWIND_DATA_DIR ?? '/data';
const fresh = !existsSync(`${dataDir}/config.json`);
const config = new ConfigStore({ dataDir, displayDataDir: dataDir, initialOverrides: {
  'manager.host': process.env.SOLWIND_BIND ?? '0.0.0.0',
  'manager.port': Number(process.env.SOLWIND_PORT ?? 5088),
  ...(process.argv.includes('--headless') ? { 'upstream.mode': 'headless', 'upstream.tokenFile': '/run/secrets/upstream-token' } : {}),
} });
if (fresh) await config.patchGlobal(config.revision, {});
await import('../src/index.ts');
