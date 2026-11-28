import type { JsonObject } from './schema.ts';

export const fixtureAccountId = 'fixture-account';
export const fixtureSelfId = 'wxid_fixture_self';
export const fixturePeerId = 'wxid_fixture_peer';
export const fixtureGroupId = '10000000001@chatroom';
export const now = () => new Date().toISOString();
export const classification = (category = 'unknown') => ({ category, namespace: 'wechat', businessType: null, businessKind: null, openIm: null });

export function contact(v: JsonObject): JsonObject {
  return { username: v.id, displayName: v.nickname ?? v.id, nickname: null, remark: null, alias: null, relation: 'friend', classification: classification(), ...v };
}
export function group(v: JsonObject): JsonObject {
  return { roomId: v.id, displayName: 'Fixture group', ownerId: fixtureSelfId, administratorIds: [], canMentionAll: true, announcement: null, name: 'Fixture group', remark: null, muted: false, minimized: false, isInGroup: true, myDisplayName: null, classification: classification('group'), ...v };
}
export function member(v: JsonObject): JsonObject {
  const nickname = v.nickname ?? v.id;
  const roomDisplayName = v.roomDisplayName ?? '';
  return { username: v.id, displayName: v.remark || roomDisplayName || nickname, nickname, roomDisplayName, mentionName: roomDisplayName || nickname, alias: null, classification: classification(), ...v };
}
export function message(v: JsonObject, accountId = fixtureAccountId): JsonObject {
  return { accountId, threadId: fixturePeerId, serverId: '18446744073709551001', senderId: fixturePeerId, type: 1, appMessageType: null, quote: null, link: null, direction: 'incoming', body: 'Fixture text', createdAt: now(), mentions: { state: 'known', userIds: [], self: false, all: false, source: 'msgsource.atuserlist' }, version: 'fixture-1', media: [], ...v };
}
/** A valid mono PCM WAV with silent samples, deliberately not a SILK encoder. */
export function wav(): Buffer {
  const bytes = Buffer.alloc(364);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}
export const fixturePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
