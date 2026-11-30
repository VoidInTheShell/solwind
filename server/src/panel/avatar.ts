import { createHash } from 'node:crypto';
import { ManagerError } from '../runtime/private-files.ts';

const invalid = () => { throw new ManagerError('native_invalid_response', 502); };
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** Only bounded raster files may cross the authenticated same-origin avatar proxy. */
export function safeAvatar(bytes: Buffer, contentType: string | null | undefined) {
  const type = (contentType ?? '').split(';', 1)[0].trim().toLowerCase();
  if (!Buffer.isBuffer(bytes) || bytes.length > 4 * 1024 * 1024) invalid();
  let width = 0, height = 0;
  if (type === 'image/png' && bytes.length >= 33 && bytes.subarray(0, 8).equals(PNG) && bytes.toString('ascii', 12, 16) === 'IHDR') {
    width = bytes.readUInt32BE(16); height = bytes.readUInt32BE(20);
  } else if (type === 'image/gif' && bytes.length >= 14 && ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) {
    width = bytes.readUInt16LE(6); height = bytes.readUInt16LE(8);
  } else if (type === 'image/jpeg' && bytes.length >= 12 && bytes[0] === 255 && bytes[1] === 216) {
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset++] !== 255) invalid();
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 217 || marker === 218) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      if (offset + 2 > bytes.length) invalid();
      const size = bytes.readUInt16BE(offset);
      if (size < 2 || offset + size > bytes.length) invalid();
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
        if (size < 8) invalid();
        height = bytes.readUInt16BE(offset + 3); width = bytes.readUInt16BE(offset + 5); break;
      }
      offset += size;
    }
  } else if (type === 'image/webp' && bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const format = bytes.toString('ascii', 12, 16);
    if (format === 'VP8X') { width = 1 + bytes.readUIntLE(24, 3); height = 1 + bytes.readUIntLE(27, 3); }
    else if (format === 'VP8 ' && bytes.subarray(23, 26).equals(Buffer.from([157, 1, 42]))) {
      width = bytes.readUInt16LE(26) & 16383; height = bytes.readUInt16LE(28) & 16383;
    } else if (format === 'VP8L' && bytes[20] === 47) {
      const bits = bytes.readUInt32LE(21); width = 1 + (bits & 16383); height = 1 + ((bits >>> 14) & 16383);
    }
  }
  if (!width || !height || width > 2048 || height > 2048 || width * height > 4_194_304) invalid();
  return { bytes, contentType: type };
}

export interface CachedAvatar { bytes: Buffer; contentType: string; etag: string }
/** `refreshing`: upstream is fetching the picture right now; ask again shortly. */
export type AvatarLookup = CachedAvatar | 'refreshing' | null;
interface AvatarCacheOptions {
  load: (native: string) => Promise<{ bytes: Uint8Array; contentType: string }>;
  /** Asks upstream to fetch a missing avatar (group context for members) and resolves once that
   * upstream operation has finished, whatever its outcome. */
  refresh?: (native: string, room?: string) => Promise<unknown>;
  maxEntries?: number; ttlMs?: number; missTtlMs?: number;
  /** Upstream refreshes start at most once per interval (each one is a WeChat request). */
  refreshIntervalMs?: number;
  /** How long a request waits for the refresh it started before answering `refreshing`. */
  refreshWaitMs?: number;
}
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms).unref());

/**
 * Bounded in-process avatar cache behind GET /api/avatars/:native. A picture upstream has not cached
 * (typically a group member) gets one upstream refresh per id, queued and rate-limited so a busy
 * group does not fire a burst of WeChat requests; only ids the panel actually requests are refreshed.
 * The request that started the refresh waits briefly for it; while it is still running the answer is
 * `refreshing` and nothing is cached. A miss after the refresh is remembered for missTtlMs.
 */
export class AvatarCache {
  readonly ttlMs: number; readonly missTtlMs: number;
  #entries = new Map<string, { at: number; value: CachedAvatar | null }>();
  #loading = new Map<string, Promise<AvatarLookup>>();
  #refreshing = new Map<string, Promise<void>>();
  #refreshed = new Set<string>();
  #next = 0;
  #options: AvatarCacheOptions; #max: number; #interval: number; #wait: number;
  constructor(options: AvatarCacheOptions) {
    this.#options = options; this.#max = options.maxEntries ?? 1000;
    this.ttlMs = options.ttlMs ?? 600_000; this.missTtlMs = options.missTtlMs ?? 60_000;
    this.#interval = options.refreshIntervalMs ?? 500; this.#wait = options.refreshWaitMs ?? 3000;
  }
  async get(native: string, room?: string): Promise<AvatarLookup> {
    const hit = this.#entries.get(native);
    if (hit && Date.now() - hit.at < (hit.value ? this.ttlMs : this.missTtlMs)) return hit.value;
    const refreshing = this.#refreshing.get(native);
    if (refreshing) return this.#settle(native, refreshing, false);
    let loading = this.#loading.get(native);
    if (!loading) {
      loading = this.#load(native, room).finally(() => this.#loading.delete(native));
      this.#loading.set(native, loading);
    }
    return loading;
  }
  async #fetch(native: string): Promise<CachedAvatar | null> {
    try {
      const raw = await this.#options.load(native); // runtime.avatar already passed safeAvatar
      const bytes = Buffer.from(raw.bytes);
      return { bytes, contentType: raw.contentType, etag: `"${createHash('sha1').update(bytes).digest('base64url').slice(0, 16)}"` };
    } catch { return null; }
  }
  #store(native: string, value: CachedAvatar | null) {
    this.#entries.delete(native); this.#entries.set(native, { at: Date.now(), value });
    while (this.#entries.size > this.#max) this.#entries.delete(this.#entries.keys().next().value!);
  }
  async #load(native: string, room?: string): Promise<AvatarLookup> {
    const value = await this.#fetch(native);
    if (value || !this.#options.refresh || this.#refreshed.has(native)) { this.#store(native, value); return value; }
    if (this.#refreshed.size >= this.#max * 4) this.#refreshed.clear();
    this.#refreshed.add(native);
    const start = Math.max(Date.now(), this.#next); this.#next = start + this.#interval;
    const queued = start - Date.now();
    const done = (async () => {
      if (queued > 0) await sleep(queued);
      await this.#options.refresh!(native, room).catch(() => {});
      this.#store(native, await this.#fetch(native));
    })().finally(() => this.#refreshing.delete(native));
    this.#refreshing.set(native, done);
    // Only the request whose refresh starts now holds its connection; queued ones answer at once.
    return this.#settle(native, done, queued === 0);
  }
  async #settle(native: string, done: Promise<void>, wait: boolean): Promise<AvatarLookup> {
    let finished = false;
    if (wait) await Promise.race([done.then(() => { finished = true; }), sleep(this.#wait)]);
    return finished ? this.#entries.get(native)?.value ?? null : 'refreshing';
  }
}
