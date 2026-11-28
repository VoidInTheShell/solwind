import test from 'node:test';
import assert from 'node:assert/strict';
import { messageCategory } from '../src/message/category.ts';
import { validateMessageFilter, validateSettings, settingsToGateway } from '../src/config/legacy.ts';
import { defaultPreferences, validatePreferences } from '../src/config/legacy-preferences.ts';

test('message categories distinguish conversation source, not native body/type or display name', () => {
  for (const id of ['room@chatroom', 'room@im.chatroom', 'room@qy_g', 'wxid_person', 'legacyHandle']) assert.equal(messageCategory(id).category, 'chat', id);
  for (const id of ['gh_synthetic', 'newsapp', 'filehelper', 'weixin', 'notifymessage', 'service@kefu.openim']) assert.equal(messageCategory(id).category, 'other', id);
  assert.equal(messageCategory('ordinary', { nickname: '公众号', type: 49 }).category, 'chat');
  assert.deepEqual(messageCategory('legacy-business', { classification: { category: 'business' } }), { category: 'other', categorySource: 'native' });
  assert.equal(messageCategory('wxid_person', { classification: { category: 'system' } }).category, 'other');
  assert.equal(messageCategory('normal', { classification: { category: 'openim_customer_service' } }).category, 'other');
  assert.equal(messageCategory('peer@openim', { classification: { category: 'openim' } }).category, 'chat');
  assert.equal(messageCategory('unknown', { classification: { category: 'unknown' } }).categorySource, 'fallback');
});

test('global message filter defaults compatibly, validates strict booleans and maps gateway config', () => {
  assert.deepEqual(validateMessageFilter(), { chat: true, other: true });
  assert.deepEqual(validateSettings().onebot.messageFilter, { chat: true, other: true });
  for (const value of [null, [], 'chat', { chat: 'false' }, { other: 0 }, { chat: true, phantom: true }]) assert.throws(() => validateMessageFilter(value));
  const settings = validateSettings({ native: { token: 'synthetic-token-123', accountId: 'fixture' }, onebot: { messageFilter: { chat: true, other: false } } });
  assert.deepEqual(settingsToGateway(settings).messageFilter, { chat: true, other: false });
  assert.deepEqual(validateMessageFilter({ chat: false, other: false }), { chat: false, other: false });
});

test('message log refresh/filter preferences migrate absent fields and reject invalid controls', () => {
  const old = defaultPreferences(); delete old.messageLogs;
  assert.deepEqual(validatePreferences(old).messageLogs, { autoRefresh: true, chat: true, other: true });
  const p = defaultPreferences(); p.messageLogs = { autoRefresh: false, chat: true, other: false };
  assert.deepEqual(validatePreferences(p).messageLogs, p.messageLogs);
  for (const value of [null, { autoRefresh: 'true', chat: true, other: true }, { autoRefresh: true, chat: false, other: true, extra: true }]) {
    assert.throws(() => validatePreferences({ ...p, messageLogs: value }));
  }
});
