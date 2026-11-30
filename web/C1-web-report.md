# C1 (web) handover

Wired the frozen panel to the real panel backend (`server/src/panel/server.ts`, contract `server/src/contract/panel-api.ts`). Messages, sends and media settings remain on `src/lib/mock.ts` for C2.

## New modules

- `src/lib/types.ts` — `export type *` from the contract; DTO names come straight from `panel-api.ts` (web `tsconfig` gains `allowImportingTsExtensions`, type-only, nothing bundled from `server/`).
- `src/lib/api.ts` — fetch with same-origin cookie, `X-CSRF-Token` on mutations, JSON errors → `ApiError` (`PanelError` fields), 401 → login page; panel-session store (`useAuth`), `login`/`bootstrap`/`logout`, `useQuery` (per-card loading/error/reload).
- `src/lib/sse.ts` — EventSource wrapper: named events, reconnect with backoff, session re-check (401 → login, no reconnect), every (re)connect's `ready` replaces local state.
- `src/lib/session.ts` — replaces the mock scenario store: `/api/state/stream` ready snapshot + `session/daemon/account/login/endpoint/send/metrics` events; client actions (`connect/disconnect/logout/restart/skip-to-latest`, login start/refresh/cancel).
- `src/lib/leave.ts` — unsaved-changes guard: native `beforeunload` + native `confirm` on in-panel hash navigation.
- `src/pages/login.tsx` — 400 px login card; bootstrap form (token + new password) when `initialized=false`.
- `server/test/support/panel-dev/start.ts` — dev-only harness: real `startPanel` + `ConfigStore` on in-memory fakes, scenario commands on stdin. `web/vite.config.ts` proxies `/api`,`/media` when `SOLWIND_PANEL_URL` is set (rewrites `Origin` to the backend's).

## Page checklist

| Page | State |
| --- | --- |
| Login / bootstrap | wired (`/api/session*`); route preserved, return after login |
| Top bar / nav / banners | wired (live state); panel logout button wired; ScenarioMenu and ExampleNote removed |
| 总览 | wired (overview + state stream). Gaps: upstream storage card hidden (no `storage` on 3.2.1) |
| 微信客户端 | wired: QR from `qrUrl` (auto-started on first run / sign-out), refresh, cancel, connect, disconnect, logout (two-step), daemon restart, skip-to-latest (two-step, shown on `cursor_expired`) |
| OneBot 端点 | wired: list (live), create, edit (PATCH dirty keys only, secrets kept when blank), enable toggle, delete (two-step), per-endpoint log sheet (server filters, first 100) |
| 设置 | wired: GET/PATCH `/api/config` + POST apply, restart/applyErrors shown, `automatic` publicBaseUrl, preferences kept in localStorage, “导出与导入映射” removed, id-mapping text updated, 0-meaning chips for upload maxBytes / maxPayloadBytes, queue note = maxMB only |
| 会话与 ID | wired with server paging/sort/search (`DataTable` gained an optional `remote` mode); forward override; sync |
| 运行日志 | wired: logs SSE with `after` resume, history back-filled by page, pause/+N, dropped count |
| 调试 | wired: catalog, invoke (panel / as endpoint), upload, activity SSE (dedupe by id), API browser |
| 消息 / 发送记录 | still mock (C2) |

## Gaps and deviations

- Backend gaps shown as unknown/empty, not faked: chat `in24h` (0 → “—”), group members/`myRole` (“—”), no sync-status route (toast only), no group-member list (debug `member_id` / composer `@` take a typed OneBot number instead of a picker), no `sendStages` from invoke (tracker not shown).
- Endpoint create/PATCH responses carry a runtime-less `Endpoint` (state `error`, zero stats); the UI merges only config fields and keeps runtime fields from the state stream. Suggest the backend use `endpointRuntime` in those responses (server.ts lines 190/196).
- Login QR: removed the “自动刷新 n/3 次” counter and the “登录设备名” line (no data for either); countdown uses `expiresAt` (“—” when null). Session `null` with daemon ready is shown as “账号状态未知”.
- Chats type filter lost its per-kind counts (server paging gives only the filtered total).
- Logs `after` is a strict time comparison; lines sharing the exact boundary timestamp could be skipped on reconnect.
- Changing `manager.password` from settings PATCHes the config (backend revokes all sessions) and returns to the login page.
