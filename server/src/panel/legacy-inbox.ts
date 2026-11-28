import type { ManagerNative, ManagerNativeError } from '../native/manager-client.ts';
import type { validateSettings } from '../config/legacy.ts';
type Settings = ReturnType<typeof validateSettings>;
type Context = {
  native: ManagerNative; account: Awaited<ReturnType<ManagerNative['account']>>;
  root: string; binding: string; url: string; token: string;
};
type Catalog = { displayName: string | null; wechatId?: string | null; classification?: { category: string | null } };
type InboxMessage = { id: string; threadId: string; senderId: string | null; groupId: string | null; chatType: string; direction: unknown; type: number; text: string | null; textTruncated: boolean; recalled: boolean; createdAt: unknown; senderName: string | null; threadName: string | null; origin: string };
import { ManagerError, fail, plain } from '../runtime/private-files.ts';
import { nativeIdentifier } from '../native/manager-client.ts';
import { messageCategory } from '../message/category.ts';

const validId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 512 && value.isWellFormed() && !/[\x00-\x20\x7f-\x9f/\\]/.test(value) && value !== '.' && value !== '..';
function invalid(): never { throw new ManagerError('native_invalid_response', 502); }
function name(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > 512 || /[\x00-\x1f\x7f-\x9f]/.test(value)) invalid();
  return value;
}
function id(value: unknown) { if (!validId(value)) invalid(); return value; }
function optionalId(value: unknown) { return value === null || value === undefined ? null : id(value); }

/** Private management-only read model. Never acquires the gateway Store, allocates
 * OneBot IDs, ACKs native events, refreshes contacts, sends or changes login state. */
export class ManagerInbox {
  #settings: () => Settings; #client: (settings: Settings) => ManagerNative; #now: () => number; #binding?: string; #token?: string; #cache = new Map<string, { expires: number; promise: Promise<Catalog | null> | null }>();
  constructor({ settings, client, now = Date.now }: { settings: () => Settings; client: (settings: Settings) => ManagerNative; now?: () => number }) { this.#settings = settings; this.#client = client; this.#now = now; }
  async #context() {
    const config = this.#settings();
    if (!config.native.token || !config.native.accountId) fail('native_unconfigured', 503);
    // This is a dashboard read: short per-request bounds leave room for a
    // bounded name-resolution batch within the management request deadline.
    const native = this.#client({ ...config, native: { ...config.native, requestTimeoutMs: Math.min(config.native.requestTimeoutMs ?? 3000, 3000) } });
    const [server, account] = await Promise.all([native.status(), native.account(config.native.accountId)]);
    if (!account.ownUsername) fail('auth_required', 409);
    id(account.ownUsername);
    const binding = JSON.stringify([config.native.url, server.serverId, account.id, account.ownUsername]);
    if (binding !== this.#binding || config.native.token !== this.#token) {
      this.#cache.clear(); this.#binding = binding; this.#token = config.native.token;
    }
    return { native, account, root: `v1/accounts/${nativeIdentifier(account.id)}/`, binding, url: config.native.url, token: config.native.token };
  }
  #assertCurrent(ctx: Context) {
    const config = this.#settings();
    if (ctx.binding !== this.#binding || ctx.url !== config.native.url || ctx.token !== config.native.token || ctx.account.id !== config.native.accountId) fail('account_changed', 409);
  }
  async #catalog(ctx: Context, kind: string, nativeId: string | null): Promise<Catalog | null> {
    if (!nativeId) return null;
    id(nativeId);
    const key = `${kind}:${nativeId}`, now = this.#now();
    const prior = ctx.binding === this.#binding ? this.#cache.get(key) : null;
    if (prior && prior.expires > now) return prior.promise!;
    if (this.#cache.size >= 256) this.#cache.delete(this.#cache.keys().next().value!);
    const entry: { expires: number; promise: Promise<Catalog | null> | null } = { expires: now + 30000, promise: null };
    entry.promise = (async () => {
      try {
        const result = await ctx.native.request(`${ctx.root}${kind}/${nativeIdentifier(nativeId)}`);
        if (!plain(result) || result.id !== nativeId || result.deleted === true) invalid();
        return kind === 'groups' ? { displayName: name(result.displayName) ?? name(result.name) } :
          { displayName: name(result.nickname) ?? name(result.displayName), wechatId: name(result.alias),
            classification: { category: plain(result.classification) && typeof result.classification.category === 'string' ? result.classification.category : null } };
      } catch (error) {
        if ((error as ManagerNativeError).nativeStatus === 404) return null;
        // Failed reads are not a cached successful profile. Retry on a later
        // user-configured read, never by automatically issuing a refresh POST.
        if (this.#cache.get(key) === entry) this.#cache.delete(key);
        throw error;
      }
    })();
    // Scope the result to its original account binding; in-flight old reads
    // cannot populate a newly selected account's cache.
    if (ctx.binding === this.#binding) this.#cache.set(key, entry);
    return entry.promise;
  }
  async profile() {
    const ctx = await this.#context();
    const contact = await this.#catalog(ctx, 'contacts', ctx.account.ownUsername);
    this.#assertCurrent(ctx);
    return { accountId: ctx.account.id, nativeId: ctx.account.ownUsername,
      displayName: contact?.displayName ?? null, wechatId: contact?.wechatId ?? null,
      avatarUrl: '/api/client/avatar', authenticated: ctx.account.authenticated,
      connection: ctx.account.connection, profileAvailable: !!contact, updatedAt: new Date(this.#now()).toISOString() };
  }
  async avatar(): Promise<{ contentType: string; bytes: Buffer }> {
    const ctx = await this.#context();
    try { const result = await ctx.native.request(`${ctx.root}avatars/${nativeIdentifier(ctx.account.ownUsername)}`, { image: true }); this.#assertCurrent(ctx); return result as { contentType: string; bytes: Buffer }; }
    catch (error) { if ((error as ManagerNativeError).nativeStatus === 404) fail('avatar_unavailable', 404); throw error; }
  }
  async messages(limit = 50) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('invalid_request');
    const ctx = await this.#context();
    const page = await ctx.native.request(`${ctx.root}messages?limit=${limit}`);
    if (!plain(page) || !Array.isArray(page.items) || page.items.length > limit ||
      !(page.nextCursor === null || (typeof page.nextCursor === 'string' && page.nextCursor.length > 0 && page.nextCursor.length <= 8192)) ||
      !(page.asOfEventCursor === undefined || (typeof page.asOfEventCursor === 'string' && /^\d{1,128}$/.test(page.asOfEventCursor)))) invalid();
    const seen = new Set<string>(), items: InboxMessage[] = [];
    for (const value of page.items) {
      if (!plain(value)) invalid();
      if (value.deleted === true) { id(value.id); continue; }
      if (value.accountId !== ctx.account.id || typeof value.type !== "number" || !Number.isSafeInteger(value.type) || value.type < 0 ||
        !['incoming', 'outgoing', null].includes(value.direction as string | null) ||
        !(value.body === null || (typeof value.body === 'string' && value.body.isWellFormed() && !value.body.includes('\0'))) ||
        !(value.createdAt === null || (typeof value.createdAt === 'string' && value.createdAt.length <= 64 && Number.isFinite(Date.parse(value.createdAt))))) invalid();
      const messageId = id(value.id), threadId = id(value.threadId), senderId = optionalId(value.senderId);
      if (seen.has(messageId)) invalid(); seen.add(messageId);
      const group = threadId.endsWith('@chatroom'), recalled = value.recall !== undefined && value.recall !== null;
      const text = value.type === 1 && !recalled ? value.body : null;
      items.push({ id: messageId, threadId, senderId, groupId: group ? threadId : null,
        chatType: group ? 'group' : 'private', direction: value.direction, type: value.type,
        text: text === null ? null : text.slice(0, 16384).replace(/[\uD800-\uDBFF]$/, ''), textTruncated: text !== null && text.length > 16384,
        recalled, createdAt: value.createdAt, senderName: null, threadName: null, origin: 'unknown' });
    }
    // At most four concurrent cached GET lookups, at most five seconds of
    // scheduling. A catalog outage must not make otherwise valid messages vanish.
    const lookups = new Map<string, [string, string]>();
    for (const item of items) {
      if (item.senderId) lookups.set(`contacts:${item.senderId}`, ['contacts', item.senderId]);
      lookups.set(`${item.groupId ? 'groups' : 'contacts'}:${item.threadId}`, [item.groupId ? 'groups' : 'contacts', item.threadId]);
    }
    const queue = [...lookups.entries()], names = new Map<string, Catalog | null>(), deadline = Date.now() + 5000;
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (index < queue.length && Date.now() < deadline) {
        const [key, [kind, peer]] = queue[index++];
        try { names.set(key, await this.#catalog(ctx, kind, peer)); }
        catch (error) { if ((error as ManagerError).code === 'native_invalid_response') throw error; names.set(key, null); }
      }
    }));
    for (const item of items) {
      item.senderName = names.get(`contacts:${item.senderId}`)?.displayName ?? null;
      const thread = names.get(`${item.groupId ? 'groups' : 'contacts'}:${item.threadId}`);
      item.threadName = thread?.displayName ?? null;
      Object.assign(item, messageCategory(item.threadId, thread));
    }
    this.#assertCurrent(ctx);
    return { items, asOfEventCursor: page.asOfEventCursor ?? null, nextCursor: page.nextCursor,
      truncated: page.nextCursor !== null, updatedAt: new Date(this.#now()).toISOString() };
  }
}
