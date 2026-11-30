import type { NativeContact, NativeGroup, NativeGroupMember, NativePort, PageQuery } from '../contract/native.ts';
import type { StorePort } from '../contract/store.ts';
import { classifyConversation, parseOneBotId, resolveGroupRole, MessageValidationError } from '../message/index.ts';
export async function allPages<T>(read: (query: PageQuery) => Promise<{ items: T[]; nextCursor: string | null }>): Promise<T[]> {
  const items: T[] = []; let cursor: string | null = null;
  do { const page = await read({ cursor }); items.push(...page.items); cursor = page.nextCursor; } while (cursor);
  return items;
}
export class Resources {
  readonly native: NativePort; readonly store: StorePort;
  constructor(native: NativePort, store: StorePort) { this.native = native; this.store = store; }
  peer(kind: 'user' | 'group', id: number): string {
    const row = this.store.nativePeer(kind, parseOneBotId(id));
    if (!row) throw new MessageValidationError('unknown_id', 'Unknown mapped ID.', 1400);
    return row.native;
  }
  friend(contact: NativeContact) {
    return { user_id: this.store.peer('user', contact.id).num, nickname: contact.nickname || contact.displayName || contact.id, remark: contact.remark ?? '', wechat: { platform: 'wechat' as const, user: contact.id } };
  }
  group(group: NativeGroup) {
    return { group_id: this.store.peer('group', group.id).num, group_name: group.displayName || group.name || group.id, wechat: { platform: 'wechat' as const, group: group.id } };
  }
  member(group: NativeGroup, member: NativeGroupMember) {
    const nickname = member.nickname || member.displayName || member.id;
    const role = resolveGroupRole(member.id, group);
    return { group_id: this.store.peer('group', group.id).num, user_id: this.store.peer('user', member.id).num, nickname, card: member.roomDisplayName || nickname, role: role.role, wechat: { platform: 'wechat' as const, user: member.id, group: group.id, role_known: role.roleKnown } };
  }
  async friends() {
    const contacts = await allPages(query => this.native.contacts({ ...query, relation: 'friend' }));
    return contacts.filter((c): c is NativeContact => 'relation' in c && c.relation === 'friend' && classifyConversation(c.id, c) === 'T01' && (!c.classification || c.classification.namespace === 'wechat' && c.classification.category === 'unknown')).map(c => this.friend(c));
  }
  // Real v3.2.1 list items carry no isInGroup (only the group detail does): drop tombstones and
  // groups explicitly marked as left, keep everything else.
  async groups() { return (await allPages(query => this.native.groups(query))).filter((g): g is NativeGroup => !('deleted' in g) && (g as { isInGroup?: boolean | null }).isInGroup !== false).map(g => this.group(g)); }
}
