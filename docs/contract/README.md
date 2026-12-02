# SolWind 并行开发契约

本目录冻结 P0-4/A/B/C/D 共同使用的接口，**不表示功能已实现**。设计基线为 2026-11-28，原生 API 固定 `agent-wechat v3.2.1`（`80704492`），源码均只读核对，未读取网络或 SnowLuma 源码。

| 文件 | 范围 |
| --- | --- |
| [转换计划](ts-conversion.md) | Node 原生 TS、21 个旧模块的最终位置、所有权、转换顺序、打包、迁移、Python 包 |
| [native.ts](../../server/src/contract/native.ts) | 75 个上游 OpenAPI schema 的所需闭包、账号/能力最小子集、12 类事件、send/upload/media 和 NativePort |
| [onebot.ts](../../server/src/contract/onebot.ts) | v11 事件/段/所有设计 action 的参数与结果、wechat 扩展、1504/wording |
| [config.ts](../../server/src/contract/config.ts) | 111 个真实配置键（全局 54、端点 51、偏好 6）、类型树、42 个指标、每端点策略 |
| [store.ts](../../server/src/contract/store.ts)、[schema.sql](../../server/src/contract/schema.sql) | ID/消息映射、游标、独立队列、发送意图、投递与面板账本、事务/转换/分发 port |
| [panel-api.ts](../../server/src/contract/panel-api.ts) | 所有页面所需 REST，cookie/CSRF，会话/daemon、日志/活动 SSE，调试与媒体路由 |
| [index.ts](../../server/src/contract/index.ts) | Native/OneBot/Config/Store/Panel 类型命名空间导出，避免同名 DTO 冲突 |
| [配置检查](check-config-parity.mjs)、[Node 证明](prove-type-stripping.mjs) | 离线键/类型双向核对和实际 `.ts` 测试执行 |

面板路由覆盖：overview 总览；client 登录/二维码/断连/重连/监管；endpoints 列表/编辑/开关/日志；chats 搜索/转发/同步；system 全局配置/生效/版本；messages 会话消息/OneBot 详情；sends 查询/只读复核/人工标记；logs 分页与 SSE；debug actions/invoke/upload/stream。`PATCH /api/endpoints/:id` 的 enabled 值即开关，无重复 toggle 接口。全局/端点 GET 使用脱敏的 schema 键值；偏好与调试历史保存在浏览器，不新增 preferences 后端 API。

mock 的展示 DTO 尽量保持；必须变化的有 daemon 不可用时 account=unknown/pipeline=paused，headless 省略进程字段，真实群过滤用原生 ID，以及不可用 upstream storage 卡片省略。契约内注释逐项说明；C 接入时补齐 catalog 标签。上游返回未知状态时边界按已知领域降级显示，不导致网关停止。调试 stream 只在有页面时监听，保留最近300条、慢客户端报 dropped；send.updated/job.updated 经同一活动流及 send-status 通知展示进度，不提供 invoke-stream。

不在范围内：运行时代码转换和新功能实现、真实登录/发送、P4 发布部署、通话/v12/多账号、表情发送、未映射的上游管理能力、未发布 storage API。本文定义新面板 API，不保证旧 manager API 路径兼容；复用其鉴权与私有存储保障。协调器独占共享契约/schema/配置，工作线不得就地改它们。

尚不能从设计唯一确定的问题（实现这些分支前由协调器确认，勿以类型许可替代产品决定）：

1. 哈希盐如何参与原文给出的 `sha1(prefix + native)`，消息复合键的规范编码、截断/取模规则、探测回绕；否则不同实现无法重建同一号。metadata 和导出已留盐，旧数字一律保留。
2. 消息保留先写“默认不清理待定”，后文/schema 定30天：新行按后者30天（1–365），旧行无年龄不能猜测过期。迁移后旧行期限、未完结引用的保留规则需确认。
3. 原型全局 outbox 已部分投递给哪些端点不可重建，旧 sends 没有 endpoint/时间；迁移目标清单、历史 caller-key 查询和 upstream-key 跨端点命名需 A/协调器定稿，不改键重发。
4. schema 包含与设计冲突或正文未授权的值：targetScope=any、quickOperation=true、outbox drop/过期、rateLimit reject、singleUse=true/图片file=name、readPolicy 和恢复 newest 开关；设计要求已映射目标、无快速操作、满停ACK、排队、可复用链接。这些项保留键/枚举以满足冻结表单，**没有授权开启冲突能力**，C 需说明/禁用后续项；是否移除或修订 schema 由协调器决定。限速20/60/120、burst5只是 schema 起始值，设计要求实测风控后定。
5. SSE 的非 live origin 完整语义、group.updated 是否有足以发标准成员 notice 的直接证据、好友申请采用何种事件/轮询。已核实 contact.updated 有 contactId，message.recalled 的 messageId 可缺失，不能编造成员 diff 或数字消息号。
6. 历史 action 的数字 message_seq 与上游不透明分页 cursor 的桥接、get_msg/quote 仅有 serverId 时如何定位、消息过期具体 wording、媒体令牌过期/未就绪错误码，设计未定细节。
7. 扩展 capability/send-status/resolve-id 的完整 wire 内容设计只列名字：本任务给出最小可用候选，实施前协调器与 D 确认；P3 request.friend 的 flag 版本关联与无证据 operator_id 的标准 notice 处理同理。
8. Hermes 双实例与三插件依赖/分发版本、MaiBot 原适配器许可；`wechat_sticker` 是否支持；设计文档 registry/飞书同步。前端 catalog 还列 `wechat_contact_card`、`wechat_channels`、`wechat_group_announcement`，正文设计未定义其 wire shape，本任务未以 mock 冒充支持。D/协调器核实后再扩范围。
9. v3.2.1 OpenAPI 将 send 的 localMessageId 列为 required，但对应 Rust serializer 在 None 时省略，clientId 的 schema 也允许null；生成类型保留 OpenAPI，A 必须在边界规范化/补充兼容，不新增拒绝条件。其他 untyped 资源和未声明事件字段以已核实最小子集表示。

本地验证与剩余限制见 [verification.md](verification.md)。

## 签收决定（2026-11-30）

开放问题 1–4 和契约审阅中发现的不一致已与用户对齐，各线按此实现；上面列表中的 1–4 以本节为准。

1. **数字号算法**：数字号**不保密，按设计可从原生 ID 算出**，便于管理；`hash_salt` 默认空字符串，初始化后只读。设计里“号码不可反推”的要求取消。
   - 用户/群：`h = sha1(utf8(salt + prefix + native))`，`prefix` 为 `u` / `g`；取 `h` 前 4 字节按大端读成 uint32 `v`；候选 `num = 10^9 + (v mod (2^31 − 1 − 10^9))`。
   - 消息：键为 `m + accountId + "\u0000" + messageId`，同样取 `v`，候选 `num = 1 + (v mod (2^31 − 2))`。
   - 撞号时 `+1` 线性探测，越过上界回到下界；结果落库为准，正常路径只查库。数字号 → 原生 ID 由映射表反查。
2. **消息映射保留**：30 天（1–365 可配）。
   - **不做映射导出导入**：盐为空后号码可重算，换机器直接拷贝数据目录（SQLite 文件），保留撞号探测结果和 30 天内的消息编号。删除 `exportIds/previewImport/importIds`、`/api/ids/*` 路由和设置里的“导出与导入映射”。
3. **不迁移**：原型的数据库、配置和管理密码都不迁移，solwind 全新启动；迁移相关字段改为 NOT NULL，旧配置适配层（`config/legacy*.ts`）在接入新配置加载时删除。
4. **发送超时**：到 `sendTimeoutMs` 仍无结果的发送一律返回 `status: "failed", retcode: 1504`，`message` 用平实文字说明当前状态，`data` 为 `SendPendingData`：
   - `state: "inflight"`：上游已受理仍在处理（如 >25 MB 文件、原画视频在服务端重试），记录保持处理中并继续跟随上游任务状态；后端用 `wechat_get_send_status` 查询，不要重发。
   - `state: "needs_review"`：结果确实未知，进入只读核对。
   - 不使用 OneBot 的 `async` / retcode 1。`1503` 只表示账号未就绪/繁忙，`1500` 表示内部错误。
5. **默认限制跟随上游**：`media.upload.maxBytes` 默认 0 = 跟随 agent-wechat 报告的各类型上限；`endpoints[].maxPayloadBytes` 默认 0 = 上传上限 ×1.4 + 64 KiB；`endpoints[].maxConnections` 默认 32（1–256）。这些项都在面板设置页可配。
6. **schema 中与设计冲突的选项**保留为可选项、默认不开启；`rateLimit.onExceed` 默认 `queue`；限速 20/60/120 条/分、burst 5 为暂定值，P1 实测风控后再定。`targetScope=any` 实际等同 `mapped_only`，不另做拦截。
7. **端点队列（outbox）**：每个端点只保留一个磁盘占用上限 `endpoints[].outbox.maxMB`（默认 1024 MB），不限条数、不按时间过期（删除 `maxPending`、`maxAgeSeconds`，配置键 148 → 146）。占满时默认丢最旧（`onFull=drop_oldest`），总览告警并计数；任何情况下都不停止 ACK 上游，一个后端离线不影响其他端点。
8. **审阅修正**：
   - 发给上游的幂等键为 `<endpoint_id>:<caller key>#n`，不同端点用同一 key 不会冲突。
   - NativePort 补 `threads`、`syncContacts/syncGroups`、`cancelSend/cancelJob/retryJob`、`contactRequests`。
   - 面板 API 增加 `POST /api/client/skip-to-latest`（游标过期后的恢复入口）和 `POST /api/sends/:id/cancel`；删除 logout、删除端点请求体里的 `confirm: true`，确认只在前端两步完成。
   - `get_record` 的 `out_format` 可省略，默认用 `media.voice.transcodeFormat`。
   - 面板 DTO 与配置键的命名差异（http-server ↔ httpServer、API ↔ Api、denylist ↔ blocklist）在面板边界显式映射，见 `panel-api.ts`。
9. **问题 5（A2 核实，2026-11-30）**：
   - `message.committed` 的 `origin` 除 `live` 外还有 `catchup`（断线期间积压，可能是新消息）和 `local_send`（本机发出）；三者都照常转换，不按 origin 丢弃。
   - `group.updated` 只带刷新提示，没有成员增减明细，不据此生成入群/退群 notice。
   - 好友申请有事件 `friend_request.updated`（已加入 `NativeEventDataMap`），不需要轮询；P3 在 intake 的已知事件表和转换器里接入。
   **问题 6** 由 B2 实现前核实，结论报协调器后补进本文件；**问题 7** 由 B1 与 D1 共同定 wire 细节；**问题 8** 由 D 线在各插件仓库核实；**问题 9** 按边界规范化处理，不新增拒绝条件。

## 配置清理与修订

- 删除 30 个未实现或已否决的配置键以及 10 个固定内部常量键（`idMapping.{scheme,range,salt}`、`reliability.{uncertainSendRetcode,onCursorExpired,resumeFromNewestAction,upstreamAckAfter}`、`manager.loginThrottle`、`media.proxy.singleUse`、`media.image.fileField`），新增 4 个配置键（`media.sticker.mode`、`endpoints[].policy.inbound.forwardRecalls`、`endpoints[].policy.inbound.forwardFriendRequests`、`endpoints[].policy.rateLimit.minIntervalMs`），配置键总数更新为 **111 项**（全局 54、端点 51、界面偏好 6）；旧 `config.json` 中残留的已删键在加载时忽略。
- 8 项部署路径与 4 项只读状态保留在 schema/store 中但不在面板设置表单渲染（面板设置表单共展示 99 项）。
- 固定行为（1504 待确认返回码、可重复读取的媒体链接、图片 `file` 固定为链接、确定性哈希 ID 映射、游标过期停入站、全部队列落盘后确认、5 次/15 分钟登录限流）以代码常量保留并在 README 与本文档中说明。
- `endpoints[].policy.outbound.targetScope` 移除冗余的 `any` 选项，加载旧配置时自动迁移为 `mapped_only`。
- 接通 `endpoints[].policy.inbound.messageTypes`（按端点独立过滤）、`manager.allowedHosts`（热生效并与 `media.proxy.publicBaseUrl` 解耦，后者也改为热生效），以及移除 `endpoints[].url` 的非 loopback TLS 强制限制（`upstream.url` 保持不变）。
