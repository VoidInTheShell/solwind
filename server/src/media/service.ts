import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GatewayConfig } from '../contract/config.ts';
import type { MediaAsset, NativeMessage, NativePort, NativeSendRequest } from '../contract/native.ts';
import type { MessageSegment } from '../contract/onebot.ts';
import { MessageValidationError } from '../message/cq.ts';
import { loadSource } from './source.ts';
import { transcode } from './voice.ts';
import type { VoiceFormat } from './voice.ts';
export const defaultMediaConfig: GatewayConfig['media'] = {
  proxy: { publicBaseUrl: '', tokenTtlSeconds: 3600 }, download: { when: 'before_push', readyTimeoutMs: 30000, maxBytes: 0 },
  voice: { transcodeFormat: 'mp3', ffmpegPath: 'ffmpeg' }, fileUri: { allowedDirs: [] }, remote: { allowPrivateNetwork: true }, upload: { maxBytes: 0 },
  file: { urlInSegment: false }, video: { mode: 'token_url' }, sticker: { mode: 'image' },
};
interface Reference { messageId: string; kind: 'image' | 'voice' | 'video' | 'file'; format?: VoiceFormat }
interface Token { ref: Reference; expires: number }
export class MediaService {
  readonly native: NativePort; readonly config: GatewayConfig['media'];
  readonly tokenKey: Buffer;
  /** Gateway-private directories that are always readable as file:// sources (e.g. the panel's debug uploads). */
  alwaysAllowedDirs: string[] = [];
  readonly encode: typeof transcode;
  constructor(native: NativePort, config = structuredClone(defaultMediaConfig), encode = transcode, tokenKey = randomBytes(32)) { this.tokenKey = tokenKey; this.native = native; this.config = config; this.encode = encode; }
  fileId(ref: Reference): string { return `swmedia:${Buffer.from(JSON.stringify(ref)).toString('base64url')}`; }
  reference(file: string): Reference {
    const token = this.decodeToken(file.split('/').at(-1)!);
    if (token) return token.ref;
    try {
      if (!file.startsWith('swmedia:')) throw Error();
      const value: unknown = JSON.parse(Buffer.from(file.slice(8), 'base64url').toString());
      if (typeof value !== 'object' || value === null || !('messageId' in value) || typeof value.messageId !== 'string' || !('kind' in value) || !['image', 'voice', 'video', 'file'].includes(String(value.kind))) throw Error();
      return { messageId: value.messageId, kind: value.kind as Reference['kind'] };
    } catch { throw new MessageValidationError('unknown_media', 'Unknown media file identifier.', 1400); }
  }
  decodeToken(token: string): Token | undefined {
    try {
      const packed = Buffer.from(token, 'base64url'), iv = packed.subarray(0, 12);
      const cipher = createDecipheriv('aes-256-gcm', this.tokenKey, iv); cipher.setAuthTag(packed.subarray(12, 28));
      return JSON.parse(Buffer.concat([cipher.update(packed.subarray(28)), cipher.final()]).toString()) as Token;
    } catch { return undefined; }
  }
  link(ref: Reference): string {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.tokenKey, iv);
    const bytes = Buffer.concat([cipher.update(JSON.stringify({ ref, expires: Date.now() + this.config.proxy.tokenTtlSeconds * 1000 })), cipher.final()]);
    const token = Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url');
    return `${this.config.proxy.publicBaseUrl.replace(/\/$/, '')}/media/${token}`;
  }
  async retry<T>(work: () => Promise<T>, deadline: number): Promise<T> {
    let backoff = 100;
    for (;;) {
      try { return await work(); } catch (error) {
        if (!(typeof error === 'object' && error !== null && 'status' in error && error.status === 503) || Date.now() + backoff >= deadline) throw error;
        await delay(backoff); backoff = Math.min(backoff * 2, 2000);
      }
    }
  }
  async asset(ref: Reference, fetch = true): Promise<MediaAsset> {
    const deadline = Date.now() + this.config.download.readyTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = async () => {
      let assets = (await this.retry(() => this.native.media(ref.messageId), deadline)).items;
      const pick = () => { const matching = assets.filter(a => (a.kind === ref.kind || ref.kind === 'image' && a.kind === 'sticker') && (ref.kind !== 'voice' || a.variant === (ref.format === 'raw' ? 'encoded' : 'normal'))); return matching.find(a => a.state === 'available') ?? matching[0]; };
      if (pick()?.state === 'available') return pick()!;
      if (fetch && Date.now() < deadline) await this.retry(() => this.native.transfer(ref.messageId, { messageId: ref.messageId, quality: ref.kind === 'voice' ? ref.format === 'raw' ? 'encoded' : 'normal' : 'best' }), deadline);
      while (Date.now() < deadline) {
        assets = (await this.retry(() => this.native.media(ref.messageId), deadline)).items;
        const asset = pick();
        if (asset?.state === 'available') return asset;
        if (asset && ['failed', 'cancelled', 'expired'].includes(asset.state)) throw new Error('media_unavailable');
        await delay(Math.min(100, Math.max(0, deadline - Date.now())));
      }
      throw Error('media_not_ready');
    };
    try { return await Promise.race([work(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('media_not_ready')), this.config.download.readyTimeoutMs); })]); }
    finally { clearTimeout(timer); }
  }
  async bytes(ref: Reference): Promise<{ bytes: Uint8Array; type: string; name: string }> {
    const asset = await this.asset(ref);
    const bytes = await this.retry(() => this.native.content(asset.id), Date.now() + this.config.download.readyTimeoutMs);
    if (this.config.download.maxBytes > 0 && bytes.length > this.config.download.maxBytes) throw Error('media_too_large');
    const format = ref.format ?? this.config.voice.transcodeFormat;
    return { bytes: ref.kind === 'voice' ? await this.encode(bytes, format, this.config.voice.ffmpegPath, AbortSignal.timeout(this.config.download.readyTimeoutMs)) : bytes,
      type: ref.kind === 'voice' && format !== 'raw' ? { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', amr: 'audio/amr' }[format] : asset.contentType ?? 'application/octet-stream', name: asset.filename ?? 'media' };
  }
  async result(file: string, format?: VoiceFormat, voice = false) {
    const ref = { ...this.reference(file), ...(format ? { format } : {}) };
    const url = this.link(ref);
    if (!voice) return { file: url, url };
    const content = await this.bytes(ref);
    return { file: url, url, base64: Buffer.from(content.bytes).toString('base64'), file_size: content.bytes.length, file_name: content.name };
  }
  async inbound(message: NativeMessage): Promise<MessageSegment[] | undefined> {
    if (message.type === 47 && this.config.sticker?.mode === 'text_only') {
      return [{ type: 'text', data: { text: '[表情]' } }];
    }
    const kind = message.type === 3 || message.type === 47 ? 'image' : message.type === 34 ? 'voice' : message.type === 43 ? 'video' : message.type === 49 && message.appMessageType === 6 ? 'file' : undefined;
    if (!kind) return undefined;
    const ref: Reference = { messageId: message.id, kind, ...(kind === 'voice' ? { format: this.config.voice.transcodeFormat } : {}) };
    let asset: MediaAsset | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { if (this.config.download.when === 'before_push') await Promise.race([(async () => { asset = await this.asset(ref); if (kind === 'voice') await this.bytes(ref); })(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('media_not_ready')), this.config.download.readyTimeoutMs); })]); }
    catch { return [{ type: 'text', data: { text: { image: '[图片未就绪]', voice: '[语音未就绪]', video: '[视频未就绪]', file: '[文件未就绪]' }[kind] } }]; }
    finally { clearTimeout(timer); }
    const url = this.link(ref), file = this.fileId(ref);
    if (kind === 'file') return [{ type: 'file', data: { file_id: file, name: asset?.filename ?? 'file', ...(asset?.byteLength != null ? { size: asset.byteLength } : {}), ...(this.config.file.urlInSegment ? { url } : {}) } }];
    if (kind === 'video' && this.config.video.mode === 'text_only') return [{ type: 'text', data: { text: `[视频] ${asset?.filename ?? ''}${asset?.byteLength != null ? ` (${asset.byteLength} bytes)` : ''}` } }];
    return [{ type: kind === 'voice' ? 'record' : kind, data: { file: url, url } }];
  }
  async outbound(segment: MessageSegment, threadId: string, deadline: number): Promise<NativeSendRequest> {
    if (segment.type === 'share' && (typeof segment.data.url !== 'string' || typeof segment.data.title !== 'string')) throw new MessageValidationError('invalid_share', 'Share requires a URL and title.', 1400);
    if (segment.type === 'share') return { kind: 'share', threadId, title: segment.data.title, url: segment.data.url, description: segment.data.content, thumbnailUrl: segment.data.image };
    if (!['image', 'record', 'video', 'file'].includes(segment.type)) throw Error('invalid_media_segment');
    const data = segment.data as { file?: string; image_quality?: 'standard' | 'original' };
    if (typeof data.file !== 'string' || !data.file) throw new MessageValidationError('invalid_media_source', 'Provide a media file source.', 1400);
    const kind = segment.type === 'record' ? 'voice' : segment.type as 'image' | 'video' | 'file';
    const caps = await this.native.capabilities();
    const limits = [this.config.upload.maxBytes, caps.mediaUploadMaxBytes, caps.mediaSendMaxBytes[kind]].filter((n): n is number => typeof n === 'number' && n > 0);
    const config = { ...this.config, fileUri: { ...this.config.fileUri, allowedDirs: [...this.config.fileUri.allowedDirs, ...this.alwaysAllowedDirs] } };
    const source = await loadSource(data.file, config, limits.length ? Math.min(...limits) : 0, AbortSignal.timeout(Math.max(1, deadline - Date.now())));
    const upload = await this.retry(() => this.native.upload(source), deadline);
    return { kind, sourceId: upload.id, threadId, ...(segment.type === 'image' ? { imageQuality: data.image_quality } : {}) };
  }
  async route(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = new URL(req.url ?? '/', 'http://media.invalid').pathname;
    if (!path.startsWith('/media/')) return false;
    if (req.method !== 'HEAD' && req.method !== 'GET') { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return true; }
    const token = this.decodeToken(path.slice(7));
    if (!token || token.expires <= Date.now()) { res.writeHead(410, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'media_token_expired', wording: 'Media link expired or is invalid; request a fresh link.' } })); return true; }
    try {
      const content = await this.bytes(token.ref), total = content.bytes.length;
      let start = 0, end = total - 1;
      const range = req.headers.range;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match || !match[1] && !match[2]) { res.writeHead(416, { 'Content-Range': `bytes */${total}` }); res.end(); return true; }
        start = match[1] ? Number(match[1]) : Math.max(0, total - Number(match[2]));
        end = match[1] && match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
        if (start > end || start >= total || Number(match[2]) === 0 && !match[1]) { res.writeHead(416, { 'Content-Range': `bytes */${total}` }); res.end(); return true; }
      }
      res.writeHead(range ? 206 : 200, { 'Content-Type': content.type, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${total}` } : {}) });
      res.end(req.method === 'HEAD' ? undefined : content.bytes.subarray(start, end + 1));
    } catch (error) { const status = typeof error === 'object' && error !== null && 'status' in error && (error.status === 410 || error.status === 409) ? error.status : 503; res.writeHead(status, { 'Content-Type': 'application/json', 'Retry-After': '1' }); res.end(JSON.stringify({ error: { code: 'media_not_ready', wording: 'Media is not ready or could not be converted.' } })); }
    return true;
  }
}
