import type { NativeContact, NativeGroup, NativeGroupMember, NativeMessage, NativePort, NativeTombstone, NativeThread } from '../contract/native.ts';
import type { HistoryPage, Message } from '../contract/panel-api.ts';
import type { StorePort } from '../contract/store.ts';
import { classifyPeerAndThread } from './dto-mapper.ts';
import { markRecalled, projectNative } from './messages.ts';

const message = (item: NativeMessage | NativeTombstone): item is NativeMessage => !('deleted' in item);
const thread = (item: NativeThread | NativeTombstone): item is NativeThread => !('deleted' in item);
const isGroup = (id: string) => { const kind = classifyPeerAndThread(id).kind; return kind === 'T02' || kind === 'T03'; };

/** The same filters GET /api/messages applies; the web page uses an identical copy for pushes. */
export function messageFilter(p: URLSearchParams): (m: Message) => boolean {
  const q = p.get('q')?.toLowerCase();
  return m => (!p.get('thread') || m.thread.id === p.get('thread')) && (!p.get('kind') || m.kind === p.get('kind'))
    && (!p.get('direction') || m.direction === p.get('direction'))
    && (!p.get('category') || (m.kind === 'M99' ? 'unsupported' : ['M12','M17','M18','M19','M20','M21'].includes(m.kind) ? 'system' : 'chat') === p.get('category'))
    && ((!p.get('endpoint') && !p.get('delivery')) || m.deliveries.some(d => (!p.get('endpoint') || d.endpoint === p.get('endpoint')) && (!p.get('delivery') || d.state === p.get('delivery'))))
    && (!q || [m.id,m.num,m.body,m.thread.id,m.thread.name,m.sender?.name].some(v => String(v ?? '').toLowerCase().includes(q)));
}

/** Short-lived lookups of contacts, groups and members so history pages show the same names as live
 * rows without one upstream read per message. A failed lookup falls back to the native id. */
class Directory {
  #native: NativePort; #ttlMs: number;
  #cache = new Map<string, { at: number; value: Promise<unknown> }>();
  constructor(native: NativePort, ttlMs: number) { this.#native = native; this.#ttlMs = ttlMs; }
  #get<T>(key: string, load: () => Promise<T>): Promise<T | undefined> {
    const hit = this.#cache.get(key);
    if (hit && Date.now() - hit.at < this.#ttlMs) return hit.value as Promise<T | undefined>;
    if (this.#cache.size > 5000) this.#cache.clear();
    const value = load().catch(() => undefined);
    this.#cache.set(key, { at: Date.now(), value });
    return value;
  }
  own() { return this.#get('account', async () => (await this.#native.account()).ownUsername ?? ''); }
  contact(id: string) { return this.#get<NativeContact>(`c:${id}`, () => this.#native.contact(id)); }
  group(id: string) { return this.#get<NativeGroup>(`g:${id}`, () => this.#native.group(id)); }
  member(room: string, id: string) { return this.#get<NativeGroupMember | null>(`m:${room}:${id}`, async () => (await this.#native.member(room, id)).member); }
  async context(m: NativeMessage) {
    const sender = m.senderId ?? m.threadId;
    if (!isGroup(m.threadId)) {
      const [contact, peer] = await Promise.all([this.contact(sender), this.contact(m.threadId)]);
      return { contact, threadName: peer?.displayName || peer?.nickname || undefined };
    }
    const [contact, group, member] = await Promise.all([this.contact(sender), this.group(m.threadId), this.member(m.threadId, sender)]);
    return { contact, group, member: member ?? undefined };
  }
}

export interface HistoryOptions {
  native: NativePort;
  store: Pick<StorePort, 'peer' | 'message'>;
  accountId: () => string;
  includeBody: () => boolean;
  maxEntries: () => number;
  /** The gateway's own projection rows (raw, before panel decoration), newest first. */
  projection: () => Message[];
  /** Adds what only the gateway knows (deliveries, source, media link) and applies includeBody. */
  decorate: (rows: Message[]) => Message[];
  /** How long names and the merged "all messages" backfill are reused. */
  ttlMs?: number;
}

/**
 * Conversation history comes from agent-wechat (`/threads/{t}/messages`, newest first, opaque
 * cursors), not from the in-memory projection, so it survives restarts. Rows the projection also
 * holds keep the projection's view (names resolved at receive time, content stored before a recall,
 * recall operator); everything
 * else is converted here with the same projection code.
 */
export class PanelHistory {
  #o: HistoryOptions; #names: Directory; #ttlMs: number;
  #recent: { at: number; rows: Promise<NativeMessage[]> } | undefined;
  constructor(options: HistoryOptions) {
    this.#o = options; this.#ttlMs = options.ttlMs ?? 30_000;
    this.#names = new Directory(options.native, Math.max(this.#ttlMs, 300_000));
  }

  /** Upstream rows → decorated panel rows, newest first as given. */
  async convert(natives: NativeMessage[]): Promise<Message[]> {
    const known = new Map(this.#o.projection().map(m => [m.id, m]));
    const own = await this.#names.own() ?? '';
    const rows = await Promise.all(natives.map(async m => {
      const projected = known.get(m.id);
      // A recall stub from upstream: show the content stored at receive time, marked recalled.
      if (projected) return m.recall && !projected.recalled ? markRecalled(projected, { recalledAt: m.recall.recalledAt || m.recall.observedAt }) : projected;
      return projectNative(m, this.#o.store, this.#o.includeBody(), await this.#names.context(m), own);
    }));
    return this.#o.decorate(rows);
  }

  /** One page of a conversation. Filters apply to the converted rows; upstream pages are read until
   * `limit` rows match or a few pages have been scanned, and the cursor continues from there. */
  async page(thread: string, p: URLSearchParams): Promise<HistoryPage> {
    const limit = Math.min(200, Math.max(1, Number(p.get('limit')) || 50));
    const keep = messageFilter(p);
    const items: Message[] = [];
    let cursor = p.get('cursor') || null, scanned = 0;
    do {
      const page = await this.#o.native.history(thread, { cursor, limit });
      items.push(...(await this.convert(page.items.filter(message))).filter(m => m.thread.id === thread && keep(m)));
      cursor = page.nextCursor; scanned++;
    } while (cursor && items.length < limit && scanned < 10);
    return { items, nextCursor: cursor };
  }

  /** One message for the detail sheet when the projection no longer (or never) held it. */
  async one(id: string): Promise<Message | undefined> {
    const m = await this.#o.native.message(id).catch(() => undefined);
    return m ? (await this.convert([m]))[0] : undefined;
  }

  /**
   * "全部消息" after a restart: the newest page of the most recently active conversations, merged
   * with the projection and cut to messageLog.maxEntries. Conversations are read in lastMessage
   * order and the walk stops once a full window exists and the next conversation is older than it.
   */
  async all(): Promise<Message[]> {
    if (!this.#recent || Date.now() - this.#recent.at >= this.#ttlMs) {
      const rows = this.#backfill();
      this.#recent = { at: Date.now(), rows };
      rows.catch(() => { if (this.#recent?.rows === rows) this.#recent = undefined; });
    }
    const natives = await this.#recent.rows.catch(() => [] as NativeMessage[]);
    const max = this.#o.maxEntries();
    const upstream = await this.convert(natives);
    const projection = this.#o.decorate(this.#o.projection());
    const merged = new Map<string, Message>();
    for (const m of [...upstream, ...projection]) merged.set(m.id, m);
    return [...merged.values()].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)).slice(0, max);
  }

  async #backfill(): Promise<NativeMessage[]> {
    const threads: NativeThread[] = [];
    let cursor: string | null = null;
    do { const page = await this.#o.native.threads({ cursor }); threads.push(...page.items.filter(thread)); cursor = page.nextCursor; } while (cursor);
    threads.sort((a, b) => (b.lastMessage?.createdAt ?? '').localeCompare(a.lastMessage?.createdAt ?? ''));
    const max = this.#o.maxEntries(), out: NativeMessage[] = [];
    for (const t of threads) {
      if (out.length >= max) {
        out.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
        out.length = max;
        if ((t.lastMessage?.createdAt ?? '') < (out[max - 1].createdAt ?? '')) break;
      }
      const page = await this.#o.native.history(t.id, { limit: Math.min(200, max) }).catch(() => undefined);
      if (page) out.push(...page.items.filter(message));
    }
    return out.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')).slice(0, max);
  }
}
