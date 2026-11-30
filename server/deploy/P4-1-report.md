# P4-1 deployment evidence

Implemented managed (default) and headless images, native-artifact compilation/export, Compose alternatives, production-dependency container tests, release/manual bundled checks and Chinese deployment instructions. Deployment files remain under server/; all build contexts are the repository root. No server/src, shared contract or web source was edited.

## Executed

- Node v24.22.3: server npm ci && npm run typecheck && npm run check && npm test passed.
- Config parity: 146/146 keys; tree 146; observables 42/42; mismatches = 0.
- Syntax and whitespace checks passed; tests 183, pass 183, fail/cancelled/skipped 0.
- node scripts/runtime-smoke.js passed: deployment entry, offline headless provisioning, panel HTML/session, healthcheck, graceful restart against fake CLI.
- web npm ci && npx tsc --noEmit && npx vite build passed. Existing high npm advisory and Vite >500 kB chunk warning remain; dependency manifests unchanged.
- actionlint v1.7.7 passed for all workflow files (shellcheck integration disabled; shell syntax separately checked with bash -n).
- Compose YAML parsed with PyYAML; this is not docker compose config validation.
- git diff --check and deploy JS node --check passed.
- Restricted sandbox tests initially failed (loopback/SQLite locks; esbuild EPERM); final checks passed with approved sandbox escape.
- One early smoke attempt ran before web/dist existed and failed HTML 404; after the web build, final smoke passed.

## Not executed / acceptance remaining

No Docker daemon commands were run. Dockerfile frontend resolution, native Rust build/linking, FFmpeg compilation and encoder output, production-deps container suite, Docker/Compose configuration validation, UID/volume initialization, read-only root behavior, real bundled daemon startup/shutdown and CI cache behavior remain unverified until the coordinator pushes and CI runs. No real login/send or external WeChat connection was attempted.

Existing ci.yml excludes documentation-only pushes. The reusable container workflow additionally triggers on dev pushes touching Markdown/docs, covering that gap without changing prerelease/version triggers; mixed code/docs pushes may run the cached container check twice.

Strict panel Host/Origin handling means published ports must match the internal listener; Compose uses PANEL_PORT for both. Arbitrary public-domain/TLS exposure is not supplied by this task: composed runtime does not currently pass publicOrigin to the panel. This is documented rather than modifying out-of-scope runtime source.

The container entry is a deployment wrapper: bootstrap env initializes the existing ConfigStore once, then imports src/index.ts in the same process. Offline headless setup uses ConfigStore.patchGlobal and a file-mounted token; no parallel config schema was introduced. The old npm test:manager-container alias remains as a compatibility wrapper invoking the renamed bundled script because package.json is outside the allowed edits; no image/service uses manager naming.

## Publishing proposal

After CI acceptance and explicit authorization, publish tagged managed/headless images to GHCR (with version/digest references), retaining native and FFmpeg source/license notices. No publishing, registry login, pushes or merges have been enabled/performed.

## Commits

- 11fab47 feat(deploy): package managed and headless solwind containers
- CI and documentation commit follows this evidence file.
