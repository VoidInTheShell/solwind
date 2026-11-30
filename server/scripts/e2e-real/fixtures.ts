import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

export async function fixtures(): Promise<{ directory: string; media: Record<string, string> }> {
  const directory = await mkdtemp(join(tmpdir(), 'solwind-e2e-fixtures-'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=', 'base64');
  const wav = Buffer.alloc(44 + 16000 * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  for (let n = 0; n < 16000; n++) wav.writeInt16LE(Math.round(Math.sin(n * 2 * Math.PI * 440 / 16000) * 3000), 44 + n * 2);
  const buffers: Record<string, Buffer> = { image: png, record: wav, file: Buffer.from('SolWind synthetic E2E fixture\n') };
  await Promise.all(Object.entries(buffers).map(([name, bytes]) => writeFile(join(directory, `${name}.${name === 'image' ? 'png' : name === 'record' ? 'wav' : 'txt'}`), bytes, { mode: 0o600 })));
  const video = join(directory, 'video.mp4');
  const result = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:d=1', '-c:v', 'mpeg4', '-y', video], { timeout: 30000, stdio: 'ignore' });
  if (result.status === 0) buffers.video = await readFile(video);
  return { directory, media: Object.fromEntries(Object.entries(buffers).map(([key, value]) => [key, `base64://${value.toString('base64')}`])) };
}
