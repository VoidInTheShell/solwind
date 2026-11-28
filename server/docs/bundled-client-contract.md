# Bundled native client management contract

Status: implemented and fake-native tested for opt-in `startManager({bundledNative:true})`; the standalone mode and its existing management API remain compatible. This mode is a same-image client, not an externally configured gateway wizard: the authenticated operator never supplies a native URL, native token, account ID or profile path. The coordinator owns starting/supervising the native process and supplying private deployment overrides; this worker does not start native binaries, generate a live QR, operate a browser or send messages.

## Supervisor integration

The native supervisor provisions `WECHAT_URL`, `WECHAT_TOKEN_FILE` and canonical `WECHAT_ACCOUNT_ID=default`, passes them in `env`, and invokes `startManager({bundledNative:true,...})`. Native requests remain server-side and use the exact existing native HTTP contracts. The token file is private and never exposed by any read route. A missing token or unavailable native process is a safe `unavailable` summary, not a UI configuration requirement. Invalid deployment overrides or an unreadable explicitly configured token file fail startup closed; provisioning those files is supervisor-owned, not a browser setup form.

Managed configuration reports `managed:true` and lists locked native fields. The native section, including URL/account/token/login policy and timeout values, is deployment-owned; writes changing it are rejected even when a caller tampers with hidden controls. The compatibility config DTO remains redacted so legacy nonmanaged clients do not break. Frontend managed mode must not render native connection/account/profile/advanced-login forms or claim standalone setup is required.

## Routes and authenticated first-run interaction

All routes retain the independent administrator cookie, exact Host/Origin checks, no-store responses and authenticated-write CSRF requirements.

### GET `/api/client`

Read-only summary (never creates an account or starts/retries a login mutation):

```js
{
  managed: true,
  state: 'unavailable' | 'setup' | 'login_required' | 'starting' |
         'awaiting_scan' | 'awaiting_approval' | 'authenticating' |
         'online' | 'expired' | 'rejected' | 'cancelled' | 'failed' |
         'unknown_acceptance' | 'unsupported',
  account: null | {id,alias,ownUsername,authenticated,connection},
  login: null | existingLoginSnapshot,
  code: null | safeCode,
  canStart: boolean
}
```

`existingLoginSnapshot` is the established `/api/login` DTO, not raw native result. Unknown acceptance, native failures, terminal expiry/rejection/cancel and phone approval are honest states. `online` requires fresh authenticated+online account identity, never just successful HTTP/operation acceptance. Missing account on a fresh registry gives `setup`; unavailable native/auth authority gives a safe remedy code without secret/location disclosure.

Nonmanaged deployments return `{managed:false}` from this route. Public `GET /api/session` includes `managed` so the frontend knows which flow to present without any secret. Authenticated status/config also include `managed`.

### POST `/api/client/login`

Input is exactly `{}`; independent admin session + `X-CSRF-Token` + exact Origin required. This is the intentional first-run UI action, and may be dispatched once by the authenticated frontend on entering managed setup. It:

1. Probes native identity and GETs the exact canonical account `default`.
2. If missing, persists a fixed-ID creation receipt before a single `POST /v1/accounts` with `{id:'default',alias:'default'}`. A lost/ambiguous create response is reconciled only by GET of `default`; repeated requests must not create another account or invent another ID.
3. Reads/reconciles the persisted active login intent. Existing active or unknown-acceptance intent is returned, not re-POSTed. Awaiting approval/authenticating never issues another challenge. A fresh account with no intent creates one persisted server-generated request ID and submits the established exact native login body once.
4. A fresh online account returns `online` without mutation. A terminal prior attempt is shown rather than silently replaced; use `POST /api/client/refresh {}` for a deliberate managed replacement. No GET poll ever starts another attempt. Native restart/identity mismatch is fenced.

Returns the same `/api/client` shape. An unaccepted fixed-ID account setup, native permission failure or unknown acceptance remains visible; frontend must not loop POSTs on polling/reload to manufacture success. Native QR PNG uses the existing authenticated `/api/login/qr?attemptId=...&generation=...` route, with generation fencing and bounded validated PNG.

### POST `/api/client/refresh`

Input is exactly `{}` with the same administrator + CSRF + Origin checks. This is an explicit user retry/replacement action, never a GET-poll/autostart action. The server generates and persists the replacement request ID before cancellation or login POST, so the UI must not reuse `login.intent.requestId` or invent account/profile/login-policy input. It reuses the exact existing cancellation/refresh composite; terminal operations without a QR generation use an internal bounded sentinel, and proven nonaccepted attempts without an operation can receive a new intentional attempt. An already-issued managed replacement is returned while still active rather than immediately replaced by a repeated click/request. Approval/authenticating/starting/resuming attempts are not replaced, unknown acceptance is read/reconciled only, and an online account is not relogged. This route returns the `/api/client` summary, including honest failure/unknown states. For unknown acceptance the UI action must say “Check status” and call GET `/api/client`; no managed same-key POST recovery is exposed.

Legacy standalone `/api/login/start` is disabled in managed mode, and `/api/accounts` creation is disabled. Managed `/api/native/test` accepts only `{}`; native URL/token overrides are rejected. Existing QR/cancel routes and explicit legacy refresh remain compatibility APIs, but managed UI should use `/api/client/refresh` so replacement keys stay server-owned. Managed `status.setup.phase` is `administrator` before setup, then `wechat-login` until identity-fenced fresh online, then `onebot` or `ready`; never a native/account configuration wizard.

## Frontend managed UX

After administrator authentication, GET `/api/client`; when `setup` or `login_required` with `canStart:true`, issue one authenticated CSRF POST `{}` and display the returned PNG as soon as `awaiting_scan` arrives. Continue GET polling only, and use `POST /api/client/refresh {}` only for an explicit terminal/retry/replacement action. The ordinary successful user flow is administrator authentication followed by scanning/approving on the phone: no backend URL/token/account selection. `awaiting_approval` is phone confirmation, not a refresh opportunity. Keep expiry/rejection/cancel/native failure/unknown acceptance controls explicit and preserve reload/restart continuity. Existing cancel and manual refresh APIs remain valid; no real-phone scan is asserted by a fake fixture.

## Safety and verification

`manager/login.json` stores both the fixed-default creation receipt (`managedAccount`) and server-generated replacement marker (`managedRefresh`) under the existing private atomic single-writer storage. Creation is fenced before native POST; a missing observed/deleted default is not recreated. Native server identity and observed `ownUsername` are pinned, with no automatic rebinding after a token/authority/server/account identity change. All managed account mutations and QR reads use this fence, not just the new UI route. Independent administrator authentication has its own serialized mutation lock, so background native startup/probing does not block the first password login; concurrent bootstrap/password/session mutations remain serialized together.

Single-writer private settings and operation receipts remain authoritative; no automatic DB rebinding, account/profile import, message mutation/replay or native credential export is added. The coordinator may exercise an explicitly authorized live QR in its final runtime; this worker uses synthetic loopback HTTP fixtures only. Focused tests cover empty setup, fixed account creation, reload/read-first resume, ambiguous acceptance, approval nonreplacement, terminal states, online confirmation, immutable managed configuration and secret redaction.

### Verification and handoff evidence

- Final `node --test test/manager-client.test.js test/manager.test.js test/manager-lifecycle.test.js`: **27 passed**, including **14 bundled-client scenarios** (private canonical setup, no GET side effects, QR/restart continuity, approval/starting/authenticating protection, ambiguous create before/after commit, unknown login, managed setting tampering/redaction/CSRF, legacy nonmanaged compatibility, explicit refresh with/without QR generation, proven nonacceptance retry, double-click/reload reuse, uncertain cancellation recovery, server/account identity and deleted-account fencing).
- Final `npm run check`: passed syntax and whitespace checks.
- Earlier full `npm test` before the final empty-body refresh addition: **134 passed**. The coordinator requested focused-only reruns while local native compilation/integration was concurrent, so the final post-refresh full-suite and container/browser/runtime gates remain coordinator-owned. An earlier full-run timeout was reported, corrected/rechecked rather than claimed passing; do not substitute the earlier 134 count for final integration coverage.
- No Docker/image tags, scripts, frontend or neighboring source were edited by this worker. No browser session, native binary launch, real QR generation, live login or message send was performed. Fake PNGs are deliberately nonfunctional synthetic grids; none establishes phone/LAN/fresh-account compatibility.

Changed files in this dispatch: `src/manager.js`, `src/manager-settings.js`, `src/manager-login.js`, new `src/manager-client.js`, `test/manager-fake-native.js`, new `test/manager-client.test.js`, and this document. The coordinator owns same-image process supervision/provisioning, CLI/container packaging, final production browser evidence and any explicitly authorized real QR/phone validation; K3 owns managed UI and maps virtual client navigation onto the existing `account` preference key without changing the preferences schema.
