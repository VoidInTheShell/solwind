# solwind

agent-wechat → OneBot v11 gateway (`server/`) plus its admin panel (`web/`). Public repository.

## Layout

- `server/` — gateway, Node.js 24 ESM, built-in SQLite, `ws`. Being converted from JS to TypeScript (Node's native type stripping). Also read `server/AGENTS.md`.
- `web/` — admin panel, React 19 + Vite + Tailwind 4 + shadcn/ui. The visual design is frozen: wire real data, do not restyle. Interaction and visual rules: `docs/interaction-visual-spec.md`.
- `docs/` — repo docs (`release.md` = branches, versions, CI).
- `scripts/` — `version.mjs`, `release.sh`.

## Commands

```bash
cd server && npm ci && npm run check && npm test
cd web && npm ci && npx tsc --noEmit && npx vite build
```

Node 24.22.x. Every change must keep both command lines green.

## Rules

- Branch from `dev`; never commit to `main`, never force-push. Commit on your own branch with clear messages; the coordinator merges.
- Edit only the files your task allows. Shared contracts (store schema, config schema, panel API, `server/src/contract/`) change only through the coordinator.
- Never commit secrets, tokens, real WeChat IDs, message content, LAN addresses or local filesystem paths. Fixtures use synthetic IDs such as `wxid_fixture_*`.
- Tests use fake upstream/downstream servers only. Never contact a real agent-wechat daemon, never log in, never send a real message.
- The sibling checkout of agent-wechat is read-only reference material: read it with `git -C <path> show v3.2.1:<file>`, never check out or modify it.
- Preserve native IDs as strings; `serverId` can exceed the JS safe integer range.

## Design style: no over-defensiveness

- Validate at trust boundaries (HTTP input, upstream responses, config load) once; inside the system trust typed values instead of re-checking them at every layer.
- Don't add guard conditions, states or refusals the design doesn't call for. Each extra precondition is a new way to fail; prefer degrading gracefully (log, skip one item, use a fallback such as nickname for an empty group card) over halting.
- Unknown upstream fields, event kinds and enum values are ignored or passed through, not treated as errors. Only the failures the design names (e.g. `event_cursor_expired`, uncertain send → `1504`) stop work.
- Timeouts, limits and retries come from config with the design's defaults; don't invent stricter hard-coded ones.
- If you think a stricter check is needed, say so in your report instead of adding it.

## Taking over a worktree

If `git status` shows uncommitted work when you start, a previous worker stopped mid-task (e.g. quota). Review it, keep what's correct, and continue from there rather than starting over.
