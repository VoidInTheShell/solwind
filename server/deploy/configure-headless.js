import { ConfigStore } from '../src/config/store.ts';

// Offline provisioning through the same config validation as the panel.
process.umask(0o077);
const [url, accountId] = process.argv.slice(2);
if (!url || !accountId) throw new Error('Usage: node deploy/configure-headless.js URL ACCOUNT_ID');
const dataDir = process.env.SOLWIND_DATA_DIR ?? '/data';
const config = new ConfigStore({ dataDir, displayDataDir: dataDir, initialOverrides: {
  'manager.host': process.env.SOLWIND_BIND ?? '0.0.0.0',
  'manager.port': Number(process.env.SOLWIND_PORT ?? 5088),
} });
await config.patchGlobal(config.revision, {
  'upstream.mode': 'headless', 'upstream.url': url,
  'upstream.accountId': accountId, 'upstream.tokenFile': '/run/secrets/upstream-token',
});
console.log('Headless configuration saved.');
