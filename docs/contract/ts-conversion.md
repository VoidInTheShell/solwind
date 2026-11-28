# TypeScript 转换计划与并行边界

本任务只冻结契约，不改原型行为。基线是当前 `dev` 上的 `server/`、冻结的 `web/` 和《Agent WeChat OneBot 适配器设计》（2026-11-28）；上游固定 `agent-wechat v3.2.1`（`80704492`）。原生字段以该 tag 的 `interfaces/http/routes.txt`、`openapi.json` 为准，`asyncapi.json` 是通话 socket，不是账号 SSE 的载荷定义。未公开声明的载荷只读取已核实的最小字段，再 GET 资源；未知字段、kind、枚举不作为错误。

## 已定执行方式

- Node **24.22.x 直接执行 TS**，原生 type stripping，不打包、不生成 JS。相对导入写 `.ts`，纯类型引用用 `import type` / `export type`。
- `tsconfig.json` 使用 `module/moduleResolution: NodeNext`、`strict`、`noEmit`、`erasableSyntaxOnly`、`verbatimModuleSyntax`、`allowImportingTsExtensions`。不用 enum、namespace、参数属性、装饰器或依赖运行时转换的 TS 语法。不使用 `paths` 别名代替运行时模块解析。
- 本任务只检查 `src/contract/**/*.ts`；P0-4 才扩至全部源码和测试，并添加锁定到 Node 24 的 `@types/node`、`@types/ws`。不用 `any` 批量消音，不先把 `strict` 关掉。
- P0-4 将测试改为 `node --test test/*.test.ts`（若拆入子目录，显式列出各目录的 glob）。混合过渡期 `node --test test/*.test.js test/*.test.ts`，确保两个后缀至少各有一个文件，避免不匹配 glob。原测试整体保留，测试依旧只访问临时假 HTTP/SSE/WS 后端。

已执行证明：`cd server && node ../docs/contract/prove-type-stripping.mjs`，Node **v24.22.3** 输出 `value=42`、`tests 1`、`pass 1`、`fail 0`。脚本在临时目录生成 `value.ts`（interface + 带注解的导出值）和 `proof.test.ts`（`.ts` 值导入、`import type`、`node:test` 断言）；实际调用 `node --test <temporary>/proof.test.ts`，结束删除临时文件。无需 loader、编译输出或实验开关。示例核心为：

```ts
// value.ts
export interface Value { n: number }
export const value: Value = { n: 42 };
// proof.test.ts
import { value } from './value.ts';
import type { Value } from './value.ts';
const typed: Value = value;
// node:test asserts typed.n === 42
```

## 最终目录和写入所有权

| 目录 | 所有者 | 内容 |
| --- | --- | --- |
| `server/src/native/` | A | 上游 HTTP、SSE 边界、分页、资源读取、幂等状态核对；不复制上游状态库 |
| `server/src/store/` | A | SQLite、ID 分配、迁移、每端点队列、发送意图、投递/端点日志账本 |
| `server/src/inbound/` | A | 事件收取、资源预取、事务提交后 ACK、语音 updated 处理 |
| `server/src/transport/` | A | 四类端点、心跳、连接、独立消费各自 outbox |
| `server/src/policy/` | A | 已冻结的端点入站/出站策略求值；B 的 dispatcher 也调用它 |
| `server/src/message/` | B | 事件/段转换、CQ、UTF-16 @、reply、拆条、角色/名片回退 |
| `server/src/actions/` | B | OneBot dispatcher 与 actions，发送串行计划、1504 只读核对 |
| `server/src/media/` | B | 令牌、下载/缓存/转码、`/media/` handler；C 在面板 listener 挂载它 |
| `server/src/panel/` | C | 冻结 UI 的 REST/SSE、会话、登录、调试、投影与配置读写 |
| `server/src/config/` | 协调器 | schema 边界加载、默认值、热生效、旧配置迁移 |
| `server/src/runtime/` | 协调器 | 组合根、进程监管、私有文件工具、生命周期 |
| `server/src/contract/`、`docs/contract/` | **协调器独占** | 本任务交付；后续 worker 提变更请求，不自行改共享文件 |
| `clients/python/` | D | 下述共享 Python 包；不依赖 Node 源码 |

共享文件还包括 `server/src/index.ts`、`server/package*.json`、`server/tsconfig.json`、配置与 SQLite schema、全局测试工具/集成测试、`server/scripts/`、Dockerfile、`.github/workflows/`。P0-4 是协调器安排的一次完整机械转换任务，暂获以上文件写权；其他线只能改自己目录与对应测试。`web/` 保持冻结：C 仅在自己的任务获得授权后接数据，不调整视觉。当前 P0-1 的写入范围仍严格限于任务列出的六类路径。

### 原型逐文件迁移表（21 个）

机械转换先保留每个模块的导出和行为，再由所属线替换实现；“最终移除”不等于 P0-4 可提前删除仍被测试或入口引用的模块。

| `server/src/` 原文件 | 转换落点 / 最终结果 |
| --- | --- |
| `actions.js` | `actions/dispatcher.ts`；B 再拆 `actions/` 与 `message/cq.ts` |
| `bundled-native.js` | `runtime/bundled-native.ts` |
| `config.js` | `config/environment.ts`；保留原环境兼容入口 |
| `gateway.js` | `runtime/gateway.ts`；A/B 就绪后抽出 `inbound/`，协调器接线 |
| `index.js` | `index.ts`，仅组合启动 |
| `manager-auth.js` | `panel/auth.ts`，保留现有 cookie、CSRF、密码安全语义 |
| `manager-client.js` | `runtime/client.ts`，托管 daemon 生命周期 |
| `manager-image.js` | `panel/avatar.ts` |
| `manager-inbox.js` | `panel/legacy-inbox.ts`；C 新消息投影上线后移除 |
| `manager-login.js` | `panel/login.ts`，复用登录/二维码轮次语义 |
| `manager-native.js` | `native/manager-client.ts`；A 统一原生边界后移除重复客户端，C 消费 NativePort |
| `manager-preferences.js` | `config/legacy-preferences.ts`；C 改为浏览器偏好后移除旧 API |
| `manager-settings.js` | `config/legacy-settings.ts`；新配置生效模型上线后移除 |
| `manager-storage.js` | `runtime/private-files.ts`；保留私有权限与原子写入工具 |
| `manager.js` | `panel/legacy-server.ts`；C 替换为 `panel/server.ts` 后移除旧路由/静态页服务 |
| `message-category.js` | `message/category.ts` |
| `native.js` | `native/client.ts` |
| `network-group.js` | `transport/group.ts` |
| `settings.js` | `config/legacy.ts`；待新配置迁移验证后移除旧结构适配 |
| `store.js` | `store/sqlite.ts` |
| `transports.js` | `transport/endpoints.ts` |

实际根目录为 **21 个 JS 文件**，上表全部覆盖；任务背景的行数/测试数仅作基线线索。`server/webui/`（不在 `src/*.js` 内）最终移除：新的 `web/dist` 代替它。C 就绪前保留旧管理界面与打包入口，P0-4 不把删除 UI 混入机械转换。

## P0-4 的机械步骤与门槛

1. 固定基线：记录 revision、`npm run check`、159 个测试及 web typecheck/build；读取未提交工作，保留正确改动。只做重命名/类型化，不实现 hash、队列或媒体行为。
2. 叶子先转：`message-category`、`manager-image`、`manager-storage`、`manager-preferences`、`config`。按依赖继续 `settings`、`store`、`native`；再 `manager-auth`、`manager-native`、`manager-settings`；再 `manager-login`、`manager-inbox`、`manager-client` 和 `bundled-native`。
3. 业务后转：`actions` → `transports` → `network-group` → `gateway` → `manager` → `index`。JS 调用方可直接 import `.ts`。每个模块移动时，同一提交更新所有源码/测试/脚本引用，类型与运行检查都通过才继续；不留下 `.js` 转发壳掩盖旧路径。
4. 保留原语义类型与新 contract 类型的区别：P0-4 不强制让旧自增 store / 全局 outbox 伪装成新 StorePort。隔离旧形状于迁移模块，A/B/C 后续分别实现新 port；协调器接线。native 的 unknown JSON 在边界收窄一次，内部使用类型。
5. 将测试 `.js` 转为 `.ts`，保持全部原用例；更新 `scripts/check.js` 为递归扫描 `.ts/.js` 的语法/空白检查，并调用 typecheck。更新 start/manager 等命令与 Docker/脚本中的入口扩展名。不要把 TypeScript 文件命名为 `.js`。
6. 最终检查两条 AGENTS 命令全绿、隔离无网容器 smoke 全绿，审查 packaging 中所有 `.js` 假设。每个步骤都能独立提交；未完成阶段不宣称全量转换已完成。

### build.yml 与发布包（P0-4 执行，本任务不改）

- server job 在 `npm ci` 后增加 `npm run typecheck`，其后保留 `check` 与 `test`。锁定 Node 24.22.x（当前 workflow 是 24.22.3），web job 不变。
- tarball 直接保留 `server/src/**/*.ts` 和 `schema.sql`，无 JS emit/dist-server。当前 `cp -r server/src` 已递归包含它们；额外复制 `server/tsconfig.json`，以及 typecheck 使用的 `docs/contract/check-config-parity.mjs` 与 `web/src/lib/config-schema.ts`（或发布包显式不提供开发 typecheck，仅源码仓库提供，不能留下坏命令）。这里决定复制这两份开发检查文件，保持同一相对路径；运行只需 `npm ci --omit=dev`。
- `server/scripts/` 的运行入口导入 `.ts`；旧 `webui` build 命令等 C 替换后删除。打包现有 `web/dist` 到 `web/dist`，panel 统一提供页面和 `/media/`。
- 在组装包上安装 production dependencies 并 `node --check server/src/index.ts`，无网络容器 smoke 运行真实 TS 入口和假上游。不要把 `typescript` 移进 production dependencies；运行不需要 tsc。

## A/B/C 接口和事务边界

`native.ts` 是 A 提供的 NativePort；`store.ts` 是 A 提供的 StorePort；B 提供 EventConverter 和 ActionDispatcher；C 调用 dispatcher，不能另写一套 debug actions。组合根、接口修改和数据库迁移由协调器审核。

入站：A SSE 收到 envelope → B prepare 预取资源/媒体（事务外）→ 单 SQLite 同步事务内分配映射、B convert、按每端点策略记录所有 outbox 和 delivery、推进 persisted cursor → commit → A ACK → 各端点独立消费。没有媒体就按配置超时降级，未知 kind 跳过但推进 cursor。`message.updated` 只刷新媒体/详情，不二次推送。无消费端且队列满时停止 ACK，不能让一个 socket 写成功就删掉其他端点的行。

出站：端点身份/策略 → B 校验和拆条 → A store 先持久化 part intent → A native 请求，键为 `<caller key>#<0-based index>`，按顺序发送。`1504` 停止后续 part；只读查状态，不更换键自动重发。上游媒体任务（大文件可运行约 15 分钟）按任务状态完成，不被普通 sendTimeout 截成未知。

`wechat` 固定标识平台，默认 `get_version_info.app_name=SolWind`；兼容身份仅改变端点自报名称，不改变原生身份/权限。空群名片回退 nickname，未知角色记 member + role_known=false。数字 ID 只接受已映射项，群白/黑名单保存原生字符串。

### 配置形状与默认值

`config.ts` 的平铺键、值类型和派生树与当前 frontend schema 一一对应，实际 **148 键 + 42 个指标**（任务文字写 146；这里不删去多出的键）。执行 `npm run typecheck` 同时运行 `check-config-parity.mjs`，校验集合、双向遗漏、重复、标量/list/enum 值类型和树叶路径。没有导入 frontend 运行时代码。

设计中的 `message_format` / `report_self_message` / heartbeat / `unsupported_segment` 对应实际 `messageFormat` / `reportSelfMessage` / `heartbeatIntervalMs` / `policy.unsupportedSegment`；不保留第二套别名。端点列表摘要沿用 mock 的 `format/reportSelf/heartbeatMs`，编辑 GET 返回 schema 平铺值，避免从摘要反拼配置而丢字段。

默认媒体 token=3600 秒且可复用、ready 等待=30000ms、登录超时=300 秒（10–900）、消息映射=30 天、outbox=10000 条和 256 MiB、停用=skip、identity=solwind。其他默认值以 schema 为准，尚有冲突项见 README；不把 schema 中可选但违背设计的模式静默启用。自动 publicBaseUrl 保存自动模式并回显派生值，偏好只留浏览器，秘密值 GET 不返回明文。

## SQLite 与原型迁移

`schema.sql` 是新库 DDL，**不是对旧库直接执行的迁移脚本**。metadata 维持账号/daemon 绑定、hash_salt 和 schema_version；cursor 单独记录 persisted/acked。`id_map` 只放 user/group，`(kind,native)` 和 `num` 各唯一；`message_map` 独立存 `(account_id,native)`、数字号、server_id、thread_id、保留期。理由是设计分别给 peer/message 两个数字空间，原型也已经重复使用数字；不能合成一个全对象 num UNIQUE 后悄悄改旧号。新的 peer 候选在 [10^9, 2^31−1)，消息在 [1, 2^31−1)，碰撞线性探测；具体盐参与方式尚需协调器确认，不在本任务编造。

迁移必须在离线备份和原型独占锁下事务完成，保留回退备份：

| 原表 | 迁移 |
| --- | --- |
| `metadata` | 原样保留 binding 和其他元数据；旧 cursor 转入命名 consumer 的 cursor 行。生成一次 salt，不重算任何旧数字 |
| `peers` | id→num、native_id→native、保留 kind；旧号即使低于新范围或高于 int32 也不强制重编号。无旧 first_seen，记录迁移时间并注明来源 |
| `messages` | id→num、native_id→native，account_id 取已绑定账号；server_id/thread_id 暂 null，后续读资源补齐。旧映射无创建时间，不猜其已过期；expires_at=null 等待明确迁移保留策略 |
| `outbox` | 冻结当时配置的端点集合，对原 event/cursor 扇出独立行，不重转正文、不改变 cursor。如何处理已部分投递的全局队列无法从原库恢复，必须报告并人工确认迁移清单；不冒充已投递 |
| `sends` | 保留原 key/hash/payload/state/native_send_id/message_id/error_code；旧发送不追加 `#0` 再请求，也不自动重试。无端点信息的记录用保留迁移身份隔离，legacy key 解析/查询兼容由 A 提供；时间未知保留 null |
| `event_post_attempts` | 原 endpoint_id/event_id/payload_hash/state 原样保留并映射到迁移事件账本；unknown 已认领状态绝不能再次 POST。完成 fan-out ID 对照表后再切换消费者 |

`endpoint_registry` 保留删除标记，改名不改队列身份。`endpoint_log` 与 `deliveries` 支持每端点日志和消息投递状态；`conversation_settings` 保存每会话转发设置/最后入站时间；`send_reviews` 是人工观察，不覆盖上游事实。`panel_messages` 是可丢弃、受 messageLog 配置约束的显示投影，不是原生消息真相。运行日志和端点日志只写脱敏摘要，不写正文/token；消息页面读取资源或经授权配置的消息投影。

只清理达到配置保留期的终结记录；未完结 outbox、未知发送、未核对 POST 不能被周期清理抹掉。用户/群映射永不删，消息 map 的新行按30天配置保留，过期查询/引用/撤回返回消息不存在。导入先比对 binding、盐、两方向数字冲突，列出冲突；有冲突先不提交、不改旧号。导出包含盐，只能由已认证面板获取。

## D 线的位置与依赖

采用 **`clients/python/`**，包名 `wechat_onebot_client`，`pyproject.toml` + `src/wechat_onebot_client/` + 假 WS/HTTP 测试。与网关发布同仓便于协议版本同步，Python 包独立打版本/构建 wheel；不复制到三个插件里。插件各自在其原仓库，用锁定的包版本依赖（尚未发包时使用固定 commit 的源码依赖或本地产出的 wheel），开发可 editable install。

共享包负责 WS 连接/心跳/鉴权、平台校验、原生 ID、稳定幂等键、1504 状态核对、段与媒体读取、能力发现；插件只实现各框架胶水。长期身份用原生 wxid/群 ID，数字只用于 action；`platform=wechat`，Hermes 插件名避免 `weixin`（已有另一协议）。MaiBot 插件许可、Hermes 多实例、AstrBot QQ 插件适用性由 D 在各 repo 核实，本任务不读取第三方非商业源码。

## 验证范围

P0-1 只做本地、离线安装、类型/键检查、原测试、web 构建、临时 Node 类型擦除证明、内存 SQLite DDL检查。真实 daemon、微信登录和发送均未执行；类型存在不代表 P1–P3 已实现。容器检查结果与具体命令见 README 的证据记录。
