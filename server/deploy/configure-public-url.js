import { ConfigStore } from '../src/config/store.ts';

// Offline provisioning through the same config validation as the panel.
process.umask(0o077);
const [rawUrl] = process.argv.slice(2);
if (!rawUrl) throw new Error('Usage: node deploy/configure-public-url.js URL');
let parsed;
try {
  parsed = new URL(rawUrl);
} catch {
  throw new Error(`Invalid URL: ${rawUrl}`);
}
if (!['http:', 'https:'].includes(parsed.protocol)) {
  throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
}
const normalized = parsed.pathname === '/' || parsed.pathname === ''
  ? `${parsed.origin}/media/`
  : rawUrl.endsWith('/') ? rawUrl : `${rawUrl}/`;
const dataDir = process.env.SOLWIND_DATA_DIR ?? '/data';
const config = new ConfigStore({ dataDir, displayDataDir: dataDir, initialOverrides: {
  'manager.host': process.env.SOLWIND_BIND ?? '0.0.0.0',
  'manager.port': Number(process.env.SOLWIND_PORT ?? 5088),
} });
await config.patchGlobal(config.revision, {
  'media.proxy.publicBaseUrl': normalized,
});
console.log(`Public base URL saved: ${normalized}`);
