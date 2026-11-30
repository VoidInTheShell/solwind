# P0-1 本地验证记录

环境：Node **v24.22.3**，TypeScript **5.9.3**。全部安装使用本机 npm 缓存（`--offline --no-audit --no-fund`），未读取网络。只使用合成账号与假上游，无真实登录/发送。

## 必需门槛

```text
cd server
npm ci --offline --no-audit --no-fund
added 2 packages
npm run typecheck
> tsc --noEmit && node ../docs/contract/check-config-parity.mjs
Config parity: 146/146 keys; tree 146; observables 42/42; mismatches = 0
npm run check
Syntax and whitespace checks passed.
npm test
ℹ tests 159
ℹ pass 159
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

首次完整宿主机测试159/159；一次后续复跑158/159，唯一失败为未修改的 `simultaneous stale-lock recoverers never both acquire ownership`：expected `['owned','store_locked']`，actual `['store_locked','store_locked']`。未修改测试或实现；该用例单独复跑1/1通过，随后**完整 npm test 再次159/159**（约7.3秒）。这是观察到的间歇失败，原因未确定，不能据此声称原并发锁实现完全无问题。

```text
cd server
node ../docs/contract/prove-type-stripping.mjs
Node v24.22.3: native type stripping + .ts imports + node --test
value=42
✔ native type stripping
ℹ tests 1
ℹ pass 1
ℹ fail 0
```

前端：`cd web && npm ci --offline --no-audit --no-fund && npx --no-install tsc --noEmit && npx --no-install vite build` 全部通过；Vite 输出1816 modules transformed、built。只有现有 bundle 大小提示和 npm 安装脚本策略提示。没有修改 frontend 文件或 lockfile。

## 合约附加核对

- 用 TS AST 将 native.ts 中75个 schema 逐项与 tag 的 OpenAPI 比对：字段集合、required、null、const/enum、数组和引用目标均相同，mismatches=0。手写账号/能力与事件 subset 另对照固定 tag 源码；schema 和实际 serializer 的已知差异记在 README。
- SQLite 内存库执行 `schema.sql`：13 tables，`PRAGMA foreign_key_check`=0。未操作原型数据库，迁移没有执行。
- 六个 `.ts` contract 模块转译检查只有空 `export {};` 标记，无运行时代码。`tsconfig` 严格检查通过。源码 JS、测试、workflow 均未修改；`git diff --check` 通过。

## 隔离容器

缓存没有 `:local` / `:test` 镜像，但存在 `agent-wechat-onebot:manager`，其中 Node **v24.22.1**。使用该缓存镜像，`--pull=never --network none --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 128 --memory 512m`、`/tmp` tmpfs，将当前 `server/` 只读挂载到 `/app`，显式覆盖 entrypoint 为 `sh`，不启动 image 的真实 daemon。已核对宿主机与容器中 native.js、contract/index.ts、package.json 的 SHA256 相同。

容器内最终命令：

```sh
node --version
npm run check
node --test --test-concurrency=2 test/*.test.js
node scripts/runtime-smoke.js
```

结果：语法检查通过；tests159 / pass159 / fail0；`CLI container smoke passed: HTTP send, SSE → OneBot WebSocket, graceful shutdown; synthetic account only.`。原型并发默认值在128 PID限制下曾出现 pthread_create 失败；确认归属后只停止本任务 smoke 容器，降低到2并发重跑通过。没有停止生产容器。

未执行：`npm run test:container` 的 Docker rebuild 路径（会需要下载未缓存 base/dependencies，违背本任务离线约束）、真实 bundled-daemon smoke、微信账号验收、实际 schema 数据迁移、workflow/package 发布。本次通过的是**当前源代码只读挂载的隔离 runtime smoke**，不是重新构建镜像或生产验收。
