import type { IncomingMessage } from 'node:http';
import { closeSync, constants, lstatSync, openSync, readdirSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { ConfigError } from '../config/store.ts';
import { privateDir } from '../runtime/private-files.ts';

const STAGING_TTL_MS = 24 * 60 * 60 * 1000;

export function cleanupDebugStaging(stagingDir: string, now = Date.now()): void {
  let entries: string[];
  try {
    entries = readdirSync(stagingDir);
  } catch {
    return;
  }
  for (const name of entries) {
    const full = join(stagingDir, name);
    try {
      const stat = lstatSync(full);
      if (stat.isFile() && !stat.isSymbolicLink() && now - stat.mtimeMs > STAGING_TTL_MS) {
        unlinkSync(full);
      }
    } catch {
      /* ignore concurrent removal */
    }
  }
}

function sanitizeFilename(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? 'upload.bin';
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 96);
  return cleaned || 'upload.bin';
}

function parseBoundary(contentType: string | undefined): string {
  if (!contentType || !/^multipart\/form-data\s*;/i.test(contentType)) {
    throw new ConfigError('invalid_request', 400, 'Content-Type 必须是 multipart/form-data');
  }
  const match = /;\s*boundary=(?:"([^"]+)"|([!#$%&'*+\-.^_`|~0-9A-Za-z]+))/i.exec(contentType);
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary || boundary.length > 128) {
    throw new ConfigError('invalid_request', 400, '缺少有效的 multipart boundary');
  }
  return boundary;
}

/**
 * Streams a single `file` part from multipart/form-data to private staging directory.
 * Aborts immediately with 413 if incoming stream exceeds maxBytes + framing overhead.
 */
export async function streamDebugUpload(
  req: IncomingMessage,
  options: { dataDir: string; maxBytes: number; now?: () => number },
): Promise<{ file: string; filename: string; byteLength: number }> {
  const boundary = parseBoundary(req.headers['content-type']);
  const stagingDir = privateDir(join(options.dataDir, 'debug-uploads'));
  cleanupDebugStaging(stagingDir, options.now ? options.now() : Date.now());

  const contentLengthHeader = req.headers['content-length'];
  const framingOverhead = 16 * 1024;
  if (contentLengthHeader !== undefined) {
    const declared = Number(contentLengthHeader);
    if (!Number.isSafeInteger(declared) || declared < 0) {
      throw new ConfigError('invalid_request', 400, 'Content-Length 无效');
    }
    if (declared > options.maxBytes + framingOverhead) {
      req.resume();
      throw new ConfigError('upload_too_large', 413, `上传文件超过上限（${options.maxBytes} 字节）`);
    }
  }

  const startBoundary = Buffer.from(`--${boundary}\r\n`, 'utf8');
  const endMarker = Buffer.from(`\r\n--${boundary}`, 'utf8');
  const headerSep = Buffer.from('\r\n\r\n', 'utf8');

  let fd: number | undefined;
  let targetPath: string | undefined;
  let filename = 'upload.bin';
  let fileBytesWritten = 0;
  let totalRead = 0;
  let state: 'preamble' | 'body' | 'done' = 'preamble';
  let buffer = Buffer.alloc(0);

  try {
    for await (const rawChunk of req) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      totalRead += chunk.length;
      if (totalRead > options.maxBytes + framingOverhead) {
        throw new ConfigError('upload_too_large', 413, `上传文件超过上限（${options.maxBytes} 字节）`);
      }
      if (state === 'done') {
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length > 2 || !Buffer.from('\r\n').subarray(0, buffer.length).equals(buffer)) throw new ConfigError('invalid_request', 400, 'multipart 结束标记无效');
        continue;
      }

      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);

      if (state === 'preamble') {
        if (buffer.length > framingOverhead && buffer.indexOf(headerSep) === -1) {
          throw new ConfigError('invalid_request', 400, 'multipart 头部过大或格式无效');
        }
        const startIdx = buffer.indexOf(startBoundary);
        if (startIdx === -1) continue;
        const headersStart = startIdx + startBoundary.length;
        const sepIdx = buffer.indexOf(headerSep, headersStart);
        if (sepIdx === -1) continue;

        const headerText = buffer.subarray(headersStart, sepIdx).toString('utf8');
        const dispLine = headerText
          .split('\r\n')
          .find((l) => /^content-disposition:/i.test(l));
        if (!dispLine || !/(?:^|;)\s*name="file"/i.test(dispLine)) {
          throw new ConfigError('invalid_request', 400, 'multipart 必须包含名为 file 的字段');
        }
        const fnMatch = /\bfilename="([^"]*)"/i.exec(dispLine);
        if (fnMatch?.[1]) filename = sanitizeFilename(fnMatch[1]);

        const uniquePrefix = randomBytes(6).toString('hex');
        targetPath = join(stagingDir, `${uniquePrefix}__${filename}`);
        fd = openSync(targetPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);

        buffer = buffer.subarray(sepIdx + headerSep.length);
        state = 'body';
      }

      if (state === 'body') {
        const markerIdx = buffer.indexOf(endMarker);
        if (markerIdx !== -1 && buffer.length < markerIdx + endMarker.length + 2) continue;
        if (markerIdx !== -1) {
          const payloadSlice = buffer.subarray(0, markerIdx);
          fileBytesWritten += payloadSlice.length;
          if (fileBytesWritten > options.maxBytes) {
            throw new ConfigError('upload_too_large', 413, `上传文件超过上限（${options.maxBytes} 字节）`);
          }
          if (payloadSlice.length > 0) writeSync(fd!, payloadSlice);
          const after = buffer.subarray(markerIdx + endMarker.length);
          // Verify no second file part follows (either `--` closing boundary or whitespace)
          if (after.subarray(0, 2).toString('utf8') !== '--') {
            throw new ConfigError('invalid_request', 400, '仅支持单个 file 字段上传');
          }
          buffer = after.subarray(2);
          if (buffer.length > 2 || !Buffer.from('\r\n').subarray(0, buffer.length).equals(buffer)) throw new ConfigError('invalid_request', 400, 'multipart 结束标记无效');
          state = 'done';
        } else {
          // Keep tail of endMarker.length bytes in buffer so boundary split across chunks is caught
          const safeFlushLen = buffer.length - endMarker.length;
          if (safeFlushLen > 0) {
            const flushSlice = buffer.subarray(0, safeFlushLen);
            fileBytesWritten += flushSlice.length;
            if (fileBytesWritten > options.maxBytes) {
              throw new ConfigError('upload_too_large', 413, `上传文件超过上限（${options.maxBytes} 字节）`);
            }
            writeSync(fd!, flushSlice);
            buffer = buffer.subarray(safeFlushLen);
          }
        }
      }
    }

    if (state !== 'done' || !targetPath) {
      throw new ConfigError('invalid_request', 400, 'multipart 内容不完整');
    }
    closeSync(fd!);
    fd = undefined;

    return {
      file: pathToFileURL(targetPath).href,
      filename,
      byteLength: fileBytesWritten,
    };
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    if (targetPath) {
      try { unlinkSync(targetPath); } catch { /* ignore */ }
    }
    throw err;
  }
}
