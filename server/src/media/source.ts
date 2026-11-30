import { readFile, realpath, stat } from 'node:fs/promises';
import { relative, isAbsolute, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookup } from 'node:dns/promises';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import type { GatewayConfig } from '../contract/config.ts';
import type { NativeUploadRequest } from '../contract/native.ts';
import { MessageValidationError } from '../message/cq.ts';
const invalid = (message: string): never => { throw new MessageValidationError('invalid_media_source', message, 1400); };
function privateAddress(address: string): boolean {
  const a = address.toLowerCase();
  if (a.includes(':')) {
    if (a.startsWith('::ffff:')) return privateAddress(a.slice(7));
    return !/^[23]/.test(a); // Only global unicast IPv6 is public.
  }
  const [x, y] = a.split('.').map(Number);
  return x === 0 || x === 10 || x === 127 || x === 169 && y === 254 || x === 172 && y! >= 16 && y! <= 31 || x === 192 && y === 168 || x === 100 && y! >= 64 && y! <= 127 || x! >= 224;
}
export async function loadSource(source: string, config: GatewayConfig['media'], limit: number, signal: AbortSignal): Promise<NativeUploadRequest> {
  const check = (size: number) => { if (limit > 0 && size > limit) invalid('Media exceeds the upload size limit.'); };
  if (source.startsWith('base64://')) {
    const encoded = source.slice(9);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) invalid('Invalid base64 media.');
    check(Buffer.byteLength(encoded, 'base64'));
    const file = Buffer.from(encoded, 'base64'); check(file.length);
    return { file, filename: 'media', contentType: 'application/octet-stream' };
  }
  if (source.startsWith('file://')) {
    const path = await realpath(fileURLToPath(source));
    // A configured directory that doesn't exist (yet) is skipped, not an error for every file.
    const dirs = (await Promise.all(config.fileUri.allowedDirs.map(dir => realpath(dir).catch(() => undefined)))).filter((dir): dir is string => dir !== undefined);
    if (!dirs.some(dir => { const rel = relative(dir, path); return rel === '' || rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel); })) invalid('File is outside the allowed directories.');
    check((await stat(path)).size);
    const file = await readFile(path, { signal }); check(file.length);
    return { file, filename: basename(path), contentType: 'application/octet-stream' };
  }
  async function remote(url: URL, redirects = 0): Promise<NativeUploadRequest> {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) invalid('Use an HTTP or HTTPS media URL.');
    const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
    if (!config.remote.allowPrivateNetwork && addresses.some(item => privateAddress(item.address))) invalid('Private network media URLs are disabled.');
    const address = addresses[0]!;
    return new Promise((resolve, reject) => {
      const req = (url.protocol === 'https:' ? httpsGet : httpGet)(url, { signal, lookup: (_host, _options, callback) => callback(null, [address]) }, res => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirects >= 10) { reject(new Error('media_redirect_loop')); return; }
          resolve(remote(new URL(res.headers.location, url), redirects + 1)); return;
        }
        if (res.statusCode !== 200) { res.resume(); reject(new Error('media_download_failed')); return; }
        const chunks: Buffer[] = []; let size = 0;
        res.on('data', (chunk: Buffer) => { size += chunk.length; if (limit > 0 && size > limit) res.destroy(new Error('media_too_large')); else chunks.push(chunk); });
        res.on('error', reject);
        res.on('end', () => resolve({ file: Buffer.concat(chunks), filename: basename(url.pathname) || 'media', contentType: res.headers['content-type'] ?? 'application/octet-stream' }));
      }); req.on('error', reject);
    });
  }
  let url: URL; try { url = new URL(source); } catch { return invalid('Invalid media source.'); }
  return remote(url);
}
