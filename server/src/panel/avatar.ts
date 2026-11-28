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
