# C3 (web) handover

The panel now displays the optional fields C3 added to the backend (`server/src/panel/C3-report.md`). It uses the same components and styles. No contract, config schema or server runtime file changed.

## Page checklist

| Page | State |
| --- | --- |
| 消息 · 气泡 | Image, voice, video and file bubbles show `media.state`, size and duration. The backend sends `"N B"` and `"N s"`; the panel shows them as KB/MB and m:ss, and shows any other format unchanged. The media state `unknown` is labelled 状态未知. Quote, forward (title and lines), the @我 tag, recall and thread/sender names come straight from the projection. A recall shows the sender's group card or name when `recalledBy` is the sender's id; otherwise it shows the id |
| 消息 · 详情 | Media opens through `Message.media.url`, both from the bubble in the 内容 tab and from the 媒体链接 row. When `url` is absent, the link from the retained OneBot payload is used instead. List bubbles stay a single button, with no link nested inside |
| 消息 · 会话列表 | The subtitle is `Chat.lastMessage` as “sender：text”. Media placeholders (`[image]` etc.) are shown in Chinese. When there is no last message, or its text is empty (a recall, or the body is not recorded), the subtitle falls back to thread kind · OneBot number |
| 发送记录 | The thread and content columns, the banner and the Sheet show `Send.thread` and `Send.summary`. Media placeholders in the summary are shown in Chinese. A cancel refusal shows the upstream `PanelError.message` inline (“上游拒绝取消：…”), with the code as secondary mono text, and also in the toast. All toasts now prefer `message` over `wording` (`errorText`) |
| 会话与 ID | The 成员, 我的角色 and 消息 · 24h columns render when present. The role column no longer defaults to “member” when `myRole` is absent: it shows “—” |
| 会话与 ID · 同步 | After `POST /api/chats/sync`, the page polls `GET /api/chats/sync/:id` every 1.5 s. It shows one loading toast that updates to “联系人：… · 群：…” (operation state label, plus the code when there is one), then becomes success or error. The button stays disabled with a spinner while the sync runs, and the list reloads when it finishes |

## Harness (`server/test/support/panel-dev/start.ts`)

The fixtures add:

- `media.kind`, with sizes and durations in the backend's raw format
- a video and a forward message
- a recall whose operator is a raw id
- a voice message without `kind`, which tests the url fallback to the retained payload
- `mediaLink`
- native `group`, `members` and `operation` fakes: owner/member roles and 37/5 members
- sync operations that run for 2–3 polls; the stdin scenario `sync-fail` makes the next group sync fail with `rate_limited`
- send intent payloads with text or image, so summaries are real
- a cancel refusal that carries `upstreamMessage`

Retained payload URLs use the harness port.

## Verification (headless Chromium against the real `startPanel`, synthetic data only)

- 消息: group 示例群 1 shows the image (可用 · 180 KB), file (示例.pdf · 1.2 MB · 已过期), quote, forward lines, “群名片 B”撤回了一条消息, and four @我 tags. The image and file details link to the minted `/media/…` url. The voice detail (no `kind`) links to the retained payload url. Video shows “视频 · 1:15 · 5.0 MB · 状态未知”.
- 会话列表: 示例好友 A → “示例机器人：这是本账号发出的示例消息”. 示例群 1, whose latest message is a recall, falls back to “普通群聊 · <num>”.
- 发送记录: rows show “示例群 1 / 示例发送内容（k-multi） [图片] · 拆成 2 条”. Cancelling the inflight send gives the inline line “上游拒绝取消：这条发送已经交给微信处理，不能再取消。 send_not_cancellable” and the same toast.
- 会话与 ID: 示例群 1 shows 37 · 群主 · 35; 示例群 2 shows 5 · 成员. 同步 shows the toast “运行中 / 运行中”, then “联系人与群已同步 · 成功 / 成功”. After `sync-fail` it shows “同步未完成 · 联系人：成功 · 群：失败（rate_limited）”.
- 390 px 消息: no page-level horizontal scroll.

## Deviations

- 发送记录 Sheet footer gained `sm:flex-wrap`. C2's `sm:basis-full` refusal line never wrapped, so it was squeezed between the buttons.
- The size/duration formatting and the Chinese media placeholders are display-only mappings of the backend's raw strings. Unknown formats are shown unchanged.
