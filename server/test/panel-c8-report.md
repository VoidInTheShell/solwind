# C8 report — conversation history from upstream, switch flash, member avatars

## 1. History

**Route chosen:** a new `GET /api/chats/:id/messages` (`HistoryQuery` → `HistoryPage` in
`contract/panel-api.ts`). It pages `NativePort.history(thread, { cursor, limit })`, newest first,
and passes the upstream `nextCursor` through unchanged. The `MessageQuery` filters (category, kind,
direction, endpoint, delivery, q) apply to the converted rows. To fill `limit`, the server reads up
to 10 upstream pages per request, so a page may hold fewer rows while `nextCursor` is still set.
`GET /api/messages` keeps its paged shape.

**Conversion and overlay** (`panel/history.ts`):
- A row the projection still holds keeps the projection's view: names resolved at receive time and
  `recalledBy`. If upstream now marks the row recalled, its kind is set to M21.
- Other rows go through the same `projectNative` used by live rows (`panel/messages.ts`, split out
  of `projectMessage`). Names come from `contact` / `group` / `member` lookups, cached for 5 min,
  so history rows show the same names as live rows.
- Every row then goes through the same `panelRows` decoration as the list and push: per-endpoint
  deliveries from the ledger, the endpoint/panel `source` label, a media link, `recordOutbound`,
  and `includeBody` stripping.

**全部消息:** the projection is merged with the newest upstream page of the most recently active
threads (threads sorted by `lastMessage.createdAt`), capped at `messageLog.maxEntries`.
- The walk stops once a full window exists and the next thread is older than that window.
- The backfill is cached for 30 s; live rows come from the projection, so the view stays current.
- Why not persist the projection instead? `messageLog.persist` defaults to off, and changing that
  default is a config-contract change. agent-wechat already holds the real history.
- Survives a restart: covered by a test.

**Also:**
- The detail route falls back to upstream for ids the projection does not hold.
- The chat list falls back to the upstream thread's `lastMessage` for its preview. Without
  `includeBody` the preview has no text.
- With `messageLog.enabled = false`, both routes return empty.

## 2. Flash: root cause and fix

**Reproduction.** panel-dev with `SOLWIND_PANEL_REALISTIC=1` and `SOLWIND_PANEL_DELAY_MS=150`:
- a busy group with 24 members and 240 messages;
- every id has an avatar, served with 120 ms latency;
- headless Chromium driven over CDP, with an in-page `requestAnimationFrame` sampler.

A *flash frame* is a painted frame in which an avatar whose image was already shown (same URL)
shows the initial tile.

| phase | before: flash frames / max avatars / remounts | after |
|---|---|---|
| open 示例大群 (first load) | 3 / 11 / 16 | 0 / 0 / 0 |
| switch → 示例好友 A | 0 / 0 / 19 | 0 / 0 / 8 |
| switch → 示例大群 (cached) | 1 / 18 / 18 | 0 / 0 / 8 |
| switch → 示例群 1 | 2 / 11 / 13 | 0 / 0 / 2 |
| switch → 示例大群 again | 1 / 18 / 18 | 0 / 0 / 8 |
| live pushes ×3 | 0 / 0 / 1 | 0 / 0 / 0 |
| state events (session/account/metrics) ×3 | 6 / 11 / 33 | 0 / 0 / 0 |
| state-stream reconnect (offline 1.5 s) | 0 / 0 / 0 | 0 / 0 / 0 |

After the fix, the remaining remounts are the new conversation's own bubbles; they paint the
cached image in their first frame.

**Cause.**
- `ChatList` declared its row component (`Item`) inside its render function. Every `ChatList`
  render creates a new component type, so React unmounts and remounts every row. `ChatList`
  re-renders on each click and, through `useAccount` → `useLive`, on every state-stream event
  (account, session, metrics).
- `Avatar` mounts in `loading` and paints the initial tile until `onLoad` fires, even when the image
  is cached. So every click and every status tick flashed the whole list.
- The bubbles flashed the same way when switching to a cached view.
- This did not show in C7's synthetic data because half the ids had no avatar.

**Fix.**
- The row is now a top-level `ChatItem`. `Bubble` and `SystemLine` are memoized with a stable
  `onOpen`.
- `Avatar` keeps a module-level set of loaded URLs and renders them immediately (eager, sync
  decode).
- On a `src` change, `Avatar` resets its state during render, not in an effect, so no frame paints
  with stale state.
- There is no layout or colour change on swap.
- The active-row highlight now animates through the row's existing `transition-colors` (the rows
  persist), as the frozen design intended.

## 3. Member avatars (coordinator addition)

`AvatarCache` behaviour on a miss:
- It starts **one** upstream refresh per id, with the room context.
- Refreshes go through a queue that starts at most 1 per 500 ms.
- The request that started a refresh waits up to 3 s for it. If the refresh completes in time, the
  image is served.
- Otherwise the answer is 404 `avatar_refreshing` with `Cache-Control: no-store` and
  `Retry-After: 2`. Requests queued behind other refreshes get this answer at once, so they do not
  hold browser connections.
- Nothing is cached while a refresh is in flight. A miss after the refresh is cached for 60 s as
  before.

Other parts:
- `runtime.refreshAvatar` polls the upstream operation until it finishes (≤ ~10 s).
- The frontend tells `avatar_refreshing` apart from a real miss by re-fetching on `img` error, then
  retries with backoff (2, 3, 5, 8, 13 s).
- Only avatars the page actually renders are requested (`loading="lazy"`). There is no member
  prefetch.

The fake upstream gains `GET /avatars/{id}` and `POST /avatars/{id}/refresh` (miss → refresh →
available).

In the browser (members uncached), visible avatars in 示例大群 went from 0/7 images at 0.5 s to
7/7 at 12 s, with no duplicate refreshes.

## 4. From MaiBot (patterns only, no code copied)

- **Conversation sidebar.** `ChatWorkspaceSidebar` declares `ConversationItem` at module level
  (`memo`), so selection and status updates never remount rows. This is the pattern applied to
  `ChatItem` and `Bubble`.
- **Scroll anchoring.** MessageList captures a visible-message anchor and restores it in a layout
  effect when older rows load, and only follows the bottom when the user is near it. C7's
  `scrollNext` layout effect already does the equivalent; it is kept.
- **History paging.** `service.get_history` loads the newest N messages for a session from the
  store and merges sources by `(timestamp, id)`. The 全部消息 backfill is the same idea
  (newest-first merge, cut to a window), with agent-wechat as the store.
- **Avatar identity.** MaiBot resolves avatar URLs per (platform, id, type), with a fallback tile
  underneath the image. Here the tile stays as the background, and known images skip it.

## Deviations / notes for the coordinator

- **Contract.** Added `HistoryQuery`, `HistoryPage` and `'GET /api/chats/:id/messages'` (allowed
  scope). The avatar route's doc comment still names only `avatar_unavailable`; the new
  `avatar_refreshing` code keeps status 404, so the route type is unchanged. That comment is
  outside my allowed contract edit, so I left it.
- **Hard-coded bounds** (performance bounds, not validation):
  - up to 10 upstream pages per history request;
  - name cache 5 min and 全部 backfill cache 30 s;
  - refresh poll ≤ 40 × 250 ms;
  - refresh queue 500 ms per refresh and refresh wait 3 s (constructor options with these
    defaults).
- **Frontend retries.** The brief said "retry once". The queue can take longer than one short delay
  for a busy group, so the frontend retries up to 5 times with backoff. Each retry is cheap: the
  server answers immediately while queued.
- **Test updates.**
  - `panel-c2`: 全部消息 now includes upstream history after the ring is cleared. The two
    total-count assertions became content assertions.
  - `panel-c5`: the avatar test now expects one reload after the refresh.
  - `fake-agent-wechat`: the route coverage test covers the two new routes (55 → 57).
- **Upstream history reads.** The first open of a conversation reads upstream history and looks up
  each distinct sender once. The 全部 backfill reads one history page per recent thread, every
  30 s at most.
