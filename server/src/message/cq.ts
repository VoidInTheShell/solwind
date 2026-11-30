import type { MessageSegment, Retcode, UnknownSegment } from '../contract/onebot.ts';

const CQ_NAME_RE = /^[A-Za-z0-9_.-]+$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export class MessageValidationError extends Error {
  wording: string;
  retcode: Retcode;

  constructor(wording: string, message: string, retcode: Retcode = 1400) {
    super(message);
    this.name = 'MessageValidationError';
    this.wording = wording;
    this.retcode = retcode;
  }
}

export function escapeCQText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('[', '&#91;')
    .replaceAll(']', '&#93;');
}

export const escapeCQ = escapeCQText;

export function unescapeCQText(text: string): string {
  return text
    .replaceAll('&#91;', '[')
    .replaceAll('&#93;', ']')
    .replaceAll('&amp;', '&');
}

export function escapeCQParam(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('[', '&#91;')
    .replaceAll(']', '&#93;')
    .replaceAll(',', '&#44;');
}

export function unescapeCQParam(value: string): string {
  return value
    .replaceAll('&#91;', '[')
    .replaceAll('&#93;', ']')
    .replaceAll('&#44;', ',')
    .replaceAll('&amp;', '&');
}

export function formatCQ(segments: readonly (MessageSegment | UnknownSegment)[]): string {
  let out = '';
  for (const segment of segments) {
    if (segment.type === 'text') {
      const raw = (segment.data as { text?: unknown }).text;
      out += escapeCQText(typeof raw === 'string' ? raw : String(raw ?? ''));
      continue;
    }
    let tag = `[CQ:${segment.type}`;
    for (const [key, val] of Object.entries(segment.data)) {
      if (val === undefined || val === null) continue;
      tag += `,${key}=${escapeCQParam(String(val))}`;
    }
    tag += ']';
    out += tag;
  }
  return out;
}

export function parseAutoEscape(value: unknown): boolean {
  if (value === undefined || value === false || value === 'false' || value === '0') return false;
  if (value === true || value === 'true' || value === '1') return true;
  throw new MessageValidationError(
    'invalid_auto_escape',
    'Parameter auto_escape must be a boolean or boolean string.',
    1400,
  );
}

export function parseCQ(input: string, autoEscape = false): (MessageSegment | UnknownSegment)[] {
  if (!input.isWellFormed() || input.includes('\0')) {
    throw new MessageValidationError(
      'invalid_text',
      'Message string contains malformed UTF-16 or NUL characters.',
      1400,
    );
  }
  if (autoEscape) {
    return input.length > 0 ? [{ type: 'text', data: { text: input } }] : [];
  }
  const segments: (MessageSegment | UnknownSegment)[] = [];
  let cursor = 0;
  while (cursor < input.length) {
    const start = input.indexOf('[CQ:', cursor);
    if (start === -1) {
      const tail = unescapeCQText(input.slice(cursor));
      if (tail.length > 0) {
        segments.push({ type: 'text', data: { text: tail } });
      }
      break;
    }
    if (start > cursor) {
      const text = unescapeCQText(input.slice(cursor, start));
      if (text.length > 0) {
        segments.push({ type: 'text', data: { text } });
      }
    }
    const end = input.indexOf(']', start + 4);
    if (end === -1) {
      throw new MessageValidationError('invalid_cq_code', 'Unclosed CQ code in message string.', 1400);
    }
    const inner = input.slice(start + 4, end);
    if (inner.includes('[')) {
      throw new MessageValidationError('invalid_cq_code', 'Nested unescaped bracket inside CQ code.', 1400);
    }
    const parts = inner.split(',');
    const type = parts[0] ?? '';
    if (!type || !CQ_NAME_RE.test(type)) {
      throw new MessageValidationError('invalid_cq_code', 'Invalid CQ segment type name.', 1400);
    }
    const data: Record<string, unknown> = {};
    for (let i = 1; i < parts.length; i++) {
      const entry = parts[i]!;
      const eq = entry.indexOf('=');
      if (eq <= 0) {
        throw new MessageValidationError('invalid_cq_code', `Malformed CQ parameter in [CQ:${type}].`, 1400);
      }
      const key = entry.slice(0, eq);
      if (!CQ_NAME_RE.test(key)) {
        throw new MessageValidationError('invalid_cq_code', `Invalid CQ parameter key "${key}".`, 1400);
      }
      data[key] = unescapeCQParam(entry.slice(eq + 1));
    }
    segments.push({ type, data });

    cursor = end + 1;
  }
  return segments;
}

export function normalizeOutgoingMessage(
  message: unknown,
  autoEscape?: unknown,
): (MessageSegment | UnknownSegment)[] {
  const shouldEscape = parseAutoEscape(autoEscape);
  if (typeof message === 'string') {
    return parseCQ(message, shouldEscape);
  }
  if (!Array.isArray(message)) {
    throw new MessageValidationError(
      'invalid_message',
      'Parameter message must be a segment array or CQ string.',
      1400,
    );
  }

  const normalized: (MessageSegment | UnknownSegment)[] = [];
  for (const raw of message) {
    if (!isPlainObject(raw) || typeof raw.type !== 'string' || !raw.type.length || !isPlainObject(raw.data)) {
      throw new MessageValidationError(
        'invalid_message',
        'Each message segment must be an object with string type and object data.',
        1400,
      );
    }
    if (raw.type === 'text') {
      const text = raw.data.text;
      if (typeof text !== 'string' || !text.isWellFormed() || text.includes('\0')) {
        throw new MessageValidationError('invalid_text', 'Text segment requires a valid UTF-16 string.', 1400);
      }
    }
    normalized.push({ type: raw.type, data: { ...raw.data } });
  }
  return normalized;
}
