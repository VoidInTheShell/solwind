import { spawn } from 'node:child_process';
import type { GatewayConfig } from '../contract/config.ts';
export type VoiceFormat = GatewayConfig['media']['voice']['transcodeFormat'];
export function transcode(bytes: Uint8Array, format: VoiceFormat, executable: string, signal?: AbortSignal): Promise<Uint8Array> {
  if (format === 'raw') return Promise.resolve(bytes);
  const codecs = { mp3: ['libmp3lame', 'mp3'], wav: ['pcm_s16le', 'wav'], ogg: ['libopus', 'ogg'], amr: ['libopencore_amrnb', 'amr'] };
  const [codec, muxer] = codecs[format];
  return new Promise((resolve, reject) => {
    const child = spawn(executable || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', ...(format === 'amr' ? ['-ar', '8000', '-ac', '1'] : []), '-c:a', codec!, '-f', muxer!, 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'], signal });
    const chunks: Buffer[] = [];
    child.stdout.on('data', chunk => chunks.push(Buffer.from(chunk)));
    child.on('error', reject);
    child.stdin.on('error', () => {});
    child.on('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error('voice_transcode_failed')));
    child.stdin.end(bytes);
  });
}
