# C6 report: first-run onboarding, login states, QR refresh, account card trend

## Commits (on `VoidInTheShell/c6-onboarding`, `dev` merged: already up to date)

- `3ba6b0f` feat(panel): map every upstream login state to a panel step, push login progress live
- `034ea9d` test(panel): C6 login-step mapping, onboarding flow, message stats, login-since persistence
- `3f1dfc9` test(panel-dev): scenarios for every login step, slow QR, syncing, hourly trend
- `1b9b745` feat(web): first-run onboarding, clear login states, QR refresh, account card trend

## What changed

### Backend
- **`contract/panel-api.ts`**: `LoginStep` = `starting | awaiting_scan | awaiting_approval | authenticating | syncing | expired`. `LoginAttempt.reason?` is set when the step is expired: upstream `result.reason`, else `result.code`, else the terminal state. `Metrics.hourly: MessageBucket[]` holds the last 24 buckets. `Account.since` now means the start of this login (`""` when not logged in).
- **`panel/client.ts`**: maps each upstream state once (see the table in the brief); `awaiting_scan` with `qrAvailable:false` maps to `starting`. An unknown future state keeps the previous step. A `succeeded` attempt calls `runtime.refresh()` and stays at `syncing` while `runtime.syncing()` is true, then clears. While an attempt is active, `PanelClient` re-reads it every 1 s. The runtime also calls `poke()` on upstream `operation.updated` / `account.*` events. On any visible change it pushes `login`, `session` and `account` on the state stream. **This fixes a second cause of "couldn't tell the scan worked"**: before this, nothing pushed `login` events in the composed runtime, so the page only learned the step after a mutation or a reload.
- **`runtime/solwind.ts`**: `login_since` metadata is set when the account is first seen authenticated and online, kept across restarts, and cleared when the account is not authenticated. The `refresh`/`syncing` hooks read `contactSyncReady` from the account resource.
- **`schema.sql` / `store.ts` / `contract-store.ts`**: new table `message_stats(bucket_hour, inbound, outbound)`. `message.committed` is counted by direction inside the `acceptEvent` transaction, keyed by event `createdAt`. A replay of the same cursor is not counted twice. Rows older than `idMapping.messageRetentionDays` are not counted and are removed by `purgeExpired`. `messageStats(hours)` returns zero-filled buckets. `AccountStatsStorePort` covers `messageStats`, `loginSince` and `setLoginSince`. If the database already exists without the table, the store creates it on open using the DDL from `schema.sql`.

### Frontend
- **Onboarding**: the login page card now has `StepIndicator` and a shared `AuthCard`. A successful bootstrap sets an onboarding flag in `sessionStorage`. `App` then renders `pages/onboarding.tsx` instead of the shell:
  - **Step 2** uses the same `LoginQR`. It shows a spinner while the daemon starts or the state is unknown, restart when the daemon has stopped, and reconnect when the account is disconnected.
  - **Step 3** shows 微信登录成功 with the account and "进入管理面板，添加端点" / "先去总览".
  - If WeChat is already online, the flow goes straight to step 3. "稍后再登录，先进入管理面板" skips the flow. Later re-logins stay in the panel.
- **`LoginQR`** covers all six steps as tabled. Expired fades the QR, and the whole QR is a `<button aria-label="刷新二维码">` with a `RotateCw` icon. While fetching it shows `Loader2`, plus "正在获取二维码…" after 1.5 s. The reason line comes from `expiredReason()`. Titles and hints are shared through `loginTitle` / `LoginHint` by the overview card, the client page `LoginCard` and onboarding. `catalog.ts` gains the new operation states.
- **微信账号 card**:
  - "已登录 3 小时 12 分" (live, every 30 s; the full time is in `title`) replaces "在线自 <process start>". The same change is on the client page.
  - The right column holds `components/message-trend.tsx`: 24 stacked bars (收到 = `primary`, 发出 = `muted-foreground/55`), a 2 px gap and rounded data ends, a max gridline, start/middle/现在 labels, and a legend with totals. Each bar has a `<title>` and a hover readout in the header, and an sr-only table backs it. When there is no data it shows "近 24 小时没有消息。".
  - During `syncing` the card keeps showing the login area.

## Evidence
- `cd server && npm ci && npm run typecheck && npm run check && npm test`:
  - Config parity 146/146, mismatches = 0
  - Syntax and whitespace checks passed
  - tests 197, pass 197, fail 0
- `cd web && npm ci && npx tsc --noEmit && npx vite build`: clean, built.
- New tests in `server/test/panel-c6.test.ts`:
  - The full state mapping table, including reasons, unknown states and `qrAvailable:false`.
  - `message_stats`: direction, hour buckets, replay, retention skip/purge, reopen, and `runtimeMetrics().hourly`.
  - End to end on the fake upstream: uninitialized → bootstrap → `first_run` → login → pushed `awaiting_approval` → `authenticating` → `syncing` (session online) → cleared. Then `since` is recorded, survives a runtime restart, and clears on logout.
  - The fake gained `control.patchAccount`.
- **Harness click-through**: `panel-dev` runs on built `web/dist`, driven by a local headless Chromium over CDP with 23 text assertions. Screenshots were reviewed. The run covered:
  - Step 1 (light/dark).
  - Each login step in the onboarding card: scan, starting, approval (light/dark), authenticating, expired (light/dark), failed.
  - Slow refresh spinner, then a new QR; the refresh control is focusable.
  - Syncing (light/dark) and step 3 (light/dark).
  - The overview chart in light, dark with hover, mobile width, and empty.
  - Client page online, signed-out in-panel re-login (compact + client page), and saved-device → step 3.
  - New harness scenarios: `login-starting | scan | approve | login-ok | synced | expire | login-fail | slow-qr | trend-empty`.

## Deviations / notes for the coordinator
1. **Outbound is counted at intake, not on send settle.** Both inbound and outbound are counted from `message.committed` by direction. Messages solwind sends come back as `message.committed` (origin `local_send`), so counting on settle as well would count them twice. This also includes messages sent from the phone, which a "message trend" should show.
2. **Retention** reuses `idMapping.messageRetentionDays` (default 30) instead of a new config key or a hard-coded 30.
3. **`contactSyncReady`** is read as a passed-through field. `NativeAccount` in `contract/native.ts` (read-only for me) does not declare it, although v3.2.1 `runtime.rs` returns it. Suggest adding `contactSyncReady?: boolean` there. Only `contactSyncReady === false` means syncing; a missing field means not syncing.
4. **Login re-read cadence** of 1 s while an attempt is active is a fixed default (`PanelOptions.loginPollMs`). It is a short-lived poll, and upstream operation events trigger it immediately.
5. **Not changed, but noticed**: when the account is not authenticated but its `ownUsername` is known, the runtime maps the session to `{kind:'disconnected'}`. It never produces `signed_out`, so a real logout shows "已断开 / 重新连接" rather than the reason and a QR. Onboarding handles `disconnected` with a reconnect button. Worth its own task.
6. `schema_version` stays `1`. The new table is created on open for databases that predate it.

## Proposed addition for `docs/interaction-visual-spec.md`

**§5 数据展示 → 新增“### 图表”**
- 只用内联 SVG，不引入图表库；颜色只用令牌：主序列 `primary`，第二序列 `muted-foreground`（约 55% 不透明），不借用状态色。
- 柱状图：细柱、柱间和堆叠段之间留 2px 表面色间隙，数据端 2px 圆角，底边贴基线；网格和坐标轴用 `border`，只标最大值和首 / 中 / 尾三个刻度，字号 8px 等宽数字。
- 两个以上序列必须有图例（色块 + 名称 + 合计，文字用文本色）；每根柱有 `<title>`，悬停时其他柱淡化，并在图表标题行显示该时段数值；附一个 `sr-only` 数据表。
- 没有数据（全为 0 或缺失）时，在同样高度内居中显示“近 24 小时没有消息。”这类一句话空状态，不画空坐标轴。

**§6 账号与 daemon → 补充“首次引导与扫码登录”**
- 首次启动用登录页的 400px 卡片做三步引导：设置管理密码 → 登录微信 → 完成，卡片内有小步骤条（完成打勾、当前用强调色）。微信已登录时跳过第 2 步；可“稍后再登录”直接进面板。之后的重新登录在面板内完成。
- 扫码区按登录步骤显示：获取中（占位框 + 旋转 `Loader2`“正在获取二维码…”）、等待扫码（二维码 + 倒计时）、已扫码（二维码淡化，浮层手机图标 + 脉冲点“已扫码 / 请在手机上确认”）、正在登录（浮层旋转 `Loader2`）、登录成功同步中（绿色勾 + 小转圈“正在同步联系人和群…”）、已失效（二维码淡化 + 一行原因）。
- 刷新：失效时整个二维码就是刷新按钮（`aria-label="刷新二维码"`，中间是刷新图标），获取时图标换成旋转 `Loader2`，超过 1.5 秒再加“正在获取二维码…”。不用单独的“刷新”按钮，不用全屏遮罩或骨架屏。
- 在线账号显示本次登录时长“已登录 X 小时 Y 分”，悬停显示登录时刻；不显示进程启动时间。
