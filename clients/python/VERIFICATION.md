# D1 verification

Takeover preserved commits `e8da062` and `418f7c0`, reviewed the uncommitted client
and fake tests, and merged current dev in `65940a8`. Implementation completion
is in `e974bc5`; the final follow-up records API/evidence and reconnect changes.
Only `clients/python/` was authored; shared-file changes are inherited from the
requested dev merge.

Executed on Python 3.12 with the package-local, ignored `.venv`:

- `python -m pytest -q --tb=short`: **25 passed in 1.53s**.
- `python -m build --no-isolation`: successfully built
  `wechat_onebot_client-0.1.0.tar.gz` and
  `wechat_onebot_client-0.1.0-py3-none-any.whl`.
- Installed the wheel with `pip install --no-deps --force-reinstall`; importing
  `WechatOneBotClient` resolved from venv site-packages.
- Node **v24.22.3**, server `npm ci && npm run typecheck && npm run check && npm test`:
  **209 tests, 209 pass, 0 fail**; syntax/whitespace passed; config parity
  **146/146 keys, 42/42 observables, 0 mismatches**.
- Web `npm ci && npx tsc --noEmit && npx vite build`: passed, **1816 modules**.
  npm reported an existing high-severity dependency advisory and Vite a large
  bundle warning; no web files or dependency locks were changed.

Socket tests required sandbox escalation to bind local fake listeners. They
only used loopback; no external gateway, daemon, login or message was contacted.
Python 3.11 runtime and minimum dependency versions were not separately run.
Isolated container smoke was not run: this task changes an independent Python
package and no container/runtime wiring. Real gateway acceptance was not run.

Additional regression coverage addresses event-handler action calls, ordered
lifecycle dispatch, JSON object/scalar echoes, clean-disconnect reconnect delay,
stable keys after identity-cache changes, and polling deadlines including a
slow status request. Existing tests cover both WS directions, token/path checks,
platform rejection, heartbeat reconnect, uncertain sends, transient/internal
errors, media expiry/readiness and native identities larger than JS safe integers.

See [API.md](API.md) for public APIs and the complete extension assumptions.
