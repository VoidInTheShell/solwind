# C2 (web) handover

Wired 消息, 发送记录, the overview needs-review link and the debug composer's upload limit to the C2 panel routes (`GET /api/messages[/:id]`, `GET /api/sends[/:id]`, `POST /api/sends/:id/{reconcile,review,cancel}`, `GET /api/config`). `src/lib/mock.ts` is deleted; no page imports mock data any more. No contract, config schema or server runtime file changed.

## Page checklist

| Page | State |
| --- | --- |
| 消息 · 会话列表 | `/api/chats` (search debounced, `sort=lastAt desc`, first 50 plus a “还有 N 个会话，搜索查找” line). “全部消息” count comes from the `/api/messages` total |
| 消息 · 消息流 | server paged (`sort=at desc`, 50 per page, shown oldest → newest), “加载更早的消息” fetches the next page and keeps the scroll position. Filters map to `MessageQuery`: category radios, `kind`, `delivery`, plus `direction` and `endpoint` selects in the existing filter row, and `q`. Pause/resume is real: while running it re-reads the newest page every 5 s, merges by id (so delivery states update), and follows to the bottom only if you are already there. Initial state comes from the `preferences.messageLog.autoRefresh` browser preference |
| 消息 · messageLog | `messageLog.enabled=false` → empty state “消息日志已关闭…” plus a 去设置开启 link to 设置 › 数据与日志 › 消息日志. Subtitle shows `maxEntries`; `includeBody=false` adds “按设置不记录正文” |
| 消息 · 详情 | `GET /api/messages/:id`: refreshed body, kind and sender. A 媒体链接 row lists the `data.url` of image/record/video/file segments in the retained OneBot event (“—” when there is none). The 投递 tab lists each endpoint's state and reason. The OneBot 事件 tab shows the retained payload; when a message went to more than one endpoint, a select passes `?endpoint=`. It never builds an event itself: with no endpoints, `includeBody=false` or a payload that has been cleaned up, it shows an empty-state sentence |
| 发送记录 · 列表 | server paged/sorted, with state filters (all/needs_review/failed/accepted/submitting/queued/cancelled) and an endpoint filter. With no sort chosen the backend order puts unresolved first. Unresolved rows are tinted; a reviewed row shows “人工确认：…（原说明：…）” and is no longer tinted. Each row has a 详情 button. `#/sends?state=needs_review` preselects the filter |
| 发送记录 · 待核对 | the banner comes from the state stream's `needsReview` (same list as the overview); it refreshes through the `ready` the backend broadcasts after each mutation |
| 发送记录 · 人工核对 | two-step in place: 1st click → red sentence (“只把这条记录标为已/未发出，不会再发送/不会自动重发…”) + `destructive` 确认执行 + 取消; posts `review` |
| 发送记录 · 详情 Sheet | the Send fields and a `SendStatusResult` section (key, state, needs_review, then each part with state, progress, native send id, job id, message id, error code). The 核对 button posts `reconcile` and replaces the data; 取消发送 (two-step, shown for queued/submitting) posts `cancel`. An upstream refusal is shown as returned: a toast plus an inline “上游拒绝取消：…” line |
| 总览 | the “结果未知” stat and the “去核对” attention links go to `#/sends?state=needs_review` |
| 设置 › 消息与媒体 | already rendered from `/api/config` by C1's generic form; checked: `media.upload.maxBytes` 0 shows the “0 · 跟随上游” chip |
| 调试 › 消息构建 | image/record/video/file segments via URL (`https://…`/`base64://…`), server path or upload (`/api/debug/upload` → `file://…` staged path). The upload hint now reads `media.upload.maxBytes` from `/api/config`: 0 → “上限跟随上游”, otherwise “上限 N（且不超过上游上限）” |

`catalog.ts` gains the upstream part states `prepared`, `inflight`, `conflict` (and `running` for the send domain), so no state is displayed raw (spec §7).

## Verification

Panel-dev harness (`server/test/support/panel-dev/start.ts`, extended in this task with synthetic message projections, retained OneBot events, multipart send intents, review/cancel/status fakes and `message`/`log-off` stdin scenarios). The real `startPanel` served the built `web/dist`, and headless Chromium clicked through it at 1400×900 and 390×800. All data was synthetic and no daemon was involved. Checked:

- all messages: 50 of 69 shown → 加载更早的消息 → 69; group thread; 系统 category returns M19 and M21 only; image detail shows the `/media/…` link and its OneBot JSON; a message whose payload was not retained shows the empty-state sentence
- live: stdin `message` → the open group went from 35 to 36 messages within one poll, no reload
- `log-off` → empty state; the link opened `#/system?cat=data&sec=message-log`
- sends: multipart detail (2 parts: accepted + needs_review, with send id and job id), 核对, cancel of an inflight send → 409 `send_not_cancellable` shown inline and in a toast, cancel of a queued send → 已取消, two-step review from the banner → banner 2 → 1, nav badge 2 → 1, and the row shows “人工确认：聊天里有，记为已发出（原说明：…）”
- overview “结果未知” → `#/sends?state=needs_review`; `?state=failed` filter
- debug: image segment upload → staged `file://` path; limit hint “上限跟随上游（agent-wechat 报告的上限）”
- 390 px: no page-level horizontal scroll

Commands: `cd web && npm ci && npx tsc --noEmit && npx vite build` passes (1820 modules). `cd server && npm ci && npm run typecheck && npm run check && npm test` passes (185/185, config parity 146/146, observables 42/42).

## Backend gaps (shown empty or unknown, never faked)

1. `Message.media` is never set by the projection (`server/src/panel/messages.ts`), so image, voice, video and file bubbles have no state, size or duration. Media links exist only while the OneBot payload is retained; there is no URL field on `Message`.
2. The projection also never sets `quote`, `forward`, `mentionsSelf` or `recalledBy`, and `thread.name`/`sender.name` fall back to the raw id when the intake has no contact or group name.
3. `GET /api/sends` passes no thread names to `toSendDtos`, so `Send.thread` is the raw thread id. `Send.summary` is the action name, not the content.
4. A cancel refusal reaches the panel as `wording = code` (e.g. `send_not_cancellable`): the upstream's own message text is not passed through.
5. `Chat` has no last-message preview. The list subtitle shows the thread kind and OneBot number instead of the mock's “sender：text”.
6. There is no push stream for messages; the page polls (5 s, UI-only interval). The sends list refreshes after its own mutations and from the state stream's `ready`/`send` events.
7. The message detail's `onebot` is the first retained payload; per-endpoint selection relies on `?endpoint=`, which the route reads but the contract (`Route<None, …>`) does not declare. A contract note may be worth adding.
8. The send state filter has no per-state counts (server gives only the filtered total), same as C1's chats type filter.

## Deviations

- Message filter row gained 收发方向 and 投递端点 selects (same `Select` component, same row) to cover the remaining `MessageQuery` filters; the row is 5 columns at `xl`.
- 发送记录 gained a pinned 详情 column (ghost button) and a detail Sheet. The MVP had no detail view; this follows the spec's Sheet pattern.
- Review buttons are now two-step (spec §6 破坏性操作), not one click as in the MVP.
- The preference filters (`preferences.messageLog.filter.*`) are not applied to the message stream; only `autoRefresh` is read.
