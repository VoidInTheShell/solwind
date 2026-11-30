# B2 delivery evidence

Implemented next to the prototype; runtime/index wiring remains coordinator-owned.

| Area | Result |
| --- | --- |
| Friend/stranger, group/member list/info | Done: pagination, tombstone filtering, ordinary friend filtering, membership filtering, card fallback and role evidence |
| Group member_count | Omitted: v3.2.1 pagination emits no total; do not count cached items and present that as authoritative total |
| Inbound image/sticker, voice, video, file | Done: proxy links, file_id without URL by default, before-push transfer/wait, per-item placeholder on failure/timeout |
| Share, location, wechat_forward | Done: structured link/location and summary-only forward |
| Updated voice | Done: no second event, each URL open reads the current upstream asset and content |
| Proxy | Done: panel hook, reusable authenticated encrypted tokens, GET/HEAD, single byte range and suffix range, 416, expiry |
| Voice | mp3/wav/ogg/amr/raw paths implemented; injectable transcoder tested, missing binary contained; real codec execution NOT RUN (ffmpeg absent locally) |
| Outbound media/share | Done: separate parts, HTTP(S)/base64/file sources, whitelist realpath, DNS pinning and redirect checks, upstream/config size limits, uploads before sends |
| Large media job | Done: job polling and persisted job ID, 1504 inflight, read-only status reconciliation, no duplicate sends |
| Recall | Done: endpoint recall policy, own outgoing messages only, upstream operation result checked |
| Media/file URL actions | Done: fresh links each call, get_record includes base64, file URL actions only require file_id |
| History | Done with exclusive mapped-message anchor described below |
| Capability actions | Done: native mediaKinds and limits; expanded action/segment catalog |

History bridge: message_seq is a gateway mapped message_id in the requested thread, **not** an upstream sequence or encoded cursor. Omitted/zero starts at newest. A nonzero anchor is excluded; results continue in upstream newest-to-oldest order across opaque pages. Each request opens a new snapshot and scans until the anchor, so it needs no private persistent cursor schema and survives gateway restart while mappings remain. Invalid/wrong-thread/expired mappings fail unknown_id; a missing upstream anchor fails history_anchor_unavailable. Results contain standard message_id; callers pass the last result's message_id as the next message_seq. This trades potentially long scans for stable IDs and avoids reusing expiring cursors.

Source verification used only `git show v3.2.1` in the read-only upstream reference: wechat-core pagination.rs retains ordered views for 30 minutes and seals cursor fields; paginate_values emits items/nextCursor/asOfEventCursor/viewExpiresAt, no total. wechat-profile reader.rs orders messages by create_time DESC,local_id DESC. wechat-core media.rs uses asset state available, voice normal for decoded WAV and encoded for original bytes, and result.messageIds for media send receipts. Only published NativePort methods are used.

Coordinator wiring: instantiate one MediaService with NativePort and the loaded GatewayConfig.media; set proxy.publicBaseUrl to the effective externally reachable panel origin when empty. Share that instance with OneBotDispatcher options.media, the inbound TextEventConverter fourth argument, and startPanel options.mediaRoute as `(req,res) => media.route(req,res)`. No separate listener or native token is needed. Default empty base in standalone module tests gives a relative /media URL. Runtime rewiring is deliberately not performed by B2.

Transcoding runtime: provide ffmpeg via media.voice.ffmpegPath or PATH, with pcm_s16le, libmp3lame, libopus and libopencore_amrnb encoders. AMR-NB requires 8 kHz mono; many distribution ffmpeg packages omit its encoder, so install a build including it to enable AMR. The existing native-runtime/manager Docker targets already install distribution ffmpeg; headless runtime does not. Codec availability must be checked in the final chosen image. Raw returns upstream encoded original bytes (not WAV) and is discouraged. Missing encoders/binary fail that voice with a placeholder or failed get_record; no gateway crash.

Limits/deviations: no changes to shared contracts, native/store/pipeline/runtime or web source. NativePort.content returns complete bytes without HTTP metadata/ranges, so proxy Range slices buffered bytes; there is no streaming native Range port. Uploads are buffered too. Tokens use a per-process encryption key, so issued URLs become invalid on restart; swmedia file_id remains resolvable, while refreshing an old image URL after restart requires get_msg. No separate media cache is introduced. Original video quality has no field in the frozen VideoSegment, so B2 follows the upstream default and follows any returned job; explicit original-video selection needs a coordinator contract decision. Download errors use provisional PanelError codes media_token_expired (410) and media_not_ready (503); this resolves the previously open wire detail without changing the shared contract. The signed-off reusable-link behavior overrides singleUse; image file stays a link as required by the design. Per-endpoint voice format is applied to pushed record links, get_msg, history and get_record.

Verification: Node 24.22.3; server npm ci, typecheck, check and full npm test executed outside the sandbox because sandboxed Node subprocess tests fail at process startup. Config parity 146/146, observables 42/42, zero mismatches. Full suite: 272 tests, 272 passed, 0 failed/cancelled/skipped; focused B1+B2: 30/30. Web npm ci, tsc --noEmit and vite build passed, with the existing large-chunk warning and npm reporting one high severity dependency advisory; no dependency changes were made. Container smoke was attempted but could not connect to the local Docker socket (permission denied), so container acceptance is NOT PASSED. No real daemon, login or message was used.

Commits: 8f3ee02 (media service/source/transcoder), 6d2ec3a (actions/converter/planner/panel hook/tests); this report is committed separately. Branch remains worker-owned; no push or merge.
