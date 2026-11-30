# D3 migration verification

Executed on 2026-11-30. All gateway interactions used synthetic in-process peers;
no real daemon, login, account, recipient or deployment was contacted.

## Sources and dependency pins

Read-only `git archive` snapshots from each framework's `solwind` branch supplied
the adapters. Hermes's external `tests/plugins/platforms/wechat_onebot/test_adapter.py`
and AstrBot's external `tests/test_wechat_onebot.py` were moved inside their plugins.
MaiBot's GPL-3.0-or-later LICENSE and MaiBot-SnowLuma-Adapter attribution remain intact.

CI checks out the public upstream repositories at the exact pre-adapter commits
listed in [README.md](README.md). Local runs used archives of those same commits,
installed editable in temporary framework directories with fresh external venvs.
No framework checkout was modified. The test script intentionally stages the plugin
into the disposable framework directory so imports exercise normal framework APIs.

Every standalone client requirement uses the full public SolWind commit
`eeded97b10b6c9cc954a360d191510635c5bfcee`. Its Git dependency was successfully
downloaded and installed before replacing it with the current local client for CI tests.
The full pin is declared in requirements, Hermes plugin.yaml and MaiBot pyproject.toml.

## Executed checks

| Check | Result |
| --- | --- |
| `adapters/test-adapter.sh hermes …` with Python 3.14.10 | 17 passed |
| `adapters/test-adapter.sh astrbot …` with Python 3.12.3 | 20 passed |
| `adapters/test-adapter.sh maibot …` with Python 3.12.3 | 14 passed |
| `cd server && npm ci && npm run typecheck && npm run check && npm test` | 183 passed, 0 failed |
| `cd web && npm ci && npx tsc --noEmit && npx vite build` | passed; existing bundle-size warning |
| ZIP generation in an external temporary directory | AstrBot main.py / metadata.yaml and MaiBot plugin.py / LICENSE at archive root |
| Workflow YAML parsing, shell syntax, `git diff --check` | passed |
| README checks | no errors; commit hashes flagged as possible secrets are intentional public source pins |

The three adapter runs used uv 0.13.10 and the checked-in CI runner, including
framework dependencies, standalone plugin requirements and local clients/python.
The initial Hermes install outside its project directory hit its known Pillow
constraint conflict. Running inside that directory applies upstream tool.uv overrides
and passed without changing upstream declarations or inventing dependency overrides.
AstrBot emitted upstream audioop/jieba deprecation/syntax warnings.

AstrBot regressions cover empty/absent cached capability advertisements, outgoing
media, native mentions and replies, explicit gateway 1404 rejection of one send,
and successful subsequent sends over the same connection. Existing transport,
idempotency, 1504 and native identity cases continue to pass.

## Workflow and distribution changes

`adapters.yml` has one reusable job per framework and path triggers for adapters,
the Python client and adapter workflows. `adapter-test.yml` installs the exact public
framework source and invokes the same local test script. Stable `release.yml` waits
for all adapter jobs, builds the two ZIP assets and attaches them alongside the
existing gateway archive. Server/web jobs, ci.yml and version/release scripts are unchanged.

Hermes installs from the SolWind Git subdirectory and updates by its manifest key;
AstrBot takes a release ZIP URL/upload or copied plugin directory; MaiBot takes a
copied plugin directory or a ZIP extracted into plugins/wechat_adapter. See the
Chinese [installation guide](README.md) and per-plugin README files.

## Limits and design deviations

No contract or design deviations. No files in server/, web/, clients/python/ or the
shared contract were edited. The imported Hermes VERIFICATION.md and MaiBot
DELIVERY.md describe earlier fork work; this report records the SolWind migration.
Remote GitHub Actions, release publication and real framework installation through
their interactive installers were not executed. Archive structure and local framework
tests are verified; recipient delivery and deployment acceptance remain separate work.

Implementation commits: `6c240ab` (migration, documentation, shared test/package
scripts) and `c0914c2` (adapter CI, release assets, regression fixture correction).
