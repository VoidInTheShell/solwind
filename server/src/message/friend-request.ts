import { MessageValidationError } from './cq.ts';

/** Opaque OneBot flag pins approval to the request version inspected for the event. */
export function friendRequestFlag(id: string, version: string): string {
  return Buffer.from(JSON.stringify([id, version])).toString('base64url');
}
export function parseFriendRequestFlag(flag: string): { id: string; version: string } {
  try {
    const value: unknown = JSON.parse(Buffer.from(flag, 'base64url').toString('utf8'));
    if (Array.isArray(value) && value.length === 2 && value.every(v => typeof v === 'string' && v.length > 0))
      return { id: value[0] as string, version: value[1] as string };
  } catch { /* Invalid HTTP input is reported without exposing the flag. */ }
  throw new MessageValidationError('invalid_request_flag', 'Provide the flag from a friend request event.');
}
