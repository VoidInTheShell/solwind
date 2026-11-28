# SolWind 并行开发契约

本目录冻结 P0-4/A/B/C/D 共同使用的接口，**不表示功能已实现**。设计基线为 2026-11-28，原生 API 固定 `agent-wechat v3.2.1`（`80704492`），源码均只读核对，未读取网络或 SnowLuma 源码。

| 文件 | 范围 |
| --- | --- |
| [转换计划](ts-conversion.md) | Node 原生 TS、21 个旧模块的最终位置、所有权、转换顺序、打包、迁移、Python 包 |
| [native.ts](../../server/src/contract/native.ts) | 75 个上游 OpenAPI schema 的所需闭包、账号/能力最小子集、12 类事件、send/upload/media 和 NativePort |
| [onebot.ts](../../server/src/contract/onebot.ts) | v11 事件/段/所有设计 action 的参数与结果、wechat 扩展、1504/wording |
| [config.ts](../../server/src/contract/config.ts) | 148 个真实配置键、类型树、42 个指标、每端点策略（任务说明写146，以实际文件为准） |
| [store.ts](../../server/src/contract/store.ts)、[schema.sql](../../server/src/contract/schema.sql) | ID/消息映射、游标、独立队列、发送意图、投递与面板账本、事务/转换/分发 port |
| [panel-api.ts](../../server/src/contract/panel-api.ts) | 所有页面所需 REST，cookie/CSRF，会话/daemon、日志/活动 SSE，调试与媒体路由 |
| [index.ts](../../server/src/contract/index.ts) | Native/OneBot/Config/Store/Panel 类型命名空间导出，避免同名 DTO 冲突 |
| [配置检查](check-config-parity.mjs)、[Node 证明](prove-type-stripping.mjs) | 离线键/类型双向核对和实际 `.ts` 测试执行 |

面板路由覆盖：overview 总览；client 登录/二维码/断连/重连/监管；endpoints 列表/编辑/开关/日志；chats 搜索/转发/同步/映射导入导出；system 全局配置/生效/版本；messages 会话消息/OneBot 详情；sends 查询/只读复核/人工标记；logs 分页与 SSE；debug actions/invoke/upload/stream。`PATCH /api/endpoints/:id` 的 enabled 值即开关，无重复 toggle 接口。全局/端点 GET 使用脱敏的 schema 键值；偏好与调试历史保存在浏览器，不新增 preferences 后端 API。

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

## 协调器决定（2026-11-28）

上面开放问题中由协调器定稿的部分如下，各线按此实现；其余仍按原列表处理。

1. **数字号算法（问题 1）**：`hash_salt` 默认为空字符串，初始化不生成随机盐，保证库丢失后能重建出同一个数；字段保留，导入导出照常携带。
   - 用户/群：`h = sha1(utf8(salt + prefix + native))`，`prefix` 为 `u` / `g`；取 `h` 前 4 字节按大端读成 uint32 `v`；候选 `num = 10^9 + (v mod (2^31 − 1 − 10^9))`。
   - 消息：键为 `m + accountId + "\u0000" + messageId`，同样取 `v`，候选 `num = 1 + (v mod (2^31 − 2))`。
   - 撞号时 `+1` 线性探测，越过上界回到下界；结果落库为准，正常路径只查库。
2. **消息映射保留（问题 2）**：新行默认 30 天（1–365 可配）；旧行若迁移，按迁移时间起算 30 天。
3. **原型数据迁移（问题 3）**：默认不迁移，solwind 用新库启动；是否需要导入原型的数字号由用户确认后再定（待签收）。
4. **schema 与设计冲突的选项（问题 4）**：这些选项都是配置盘点时有意保留的可选项，默认值已符合设计，不删除；唯一改动是 `endpoints[].policy.rateLimit.onExceed` 默认值改为 `queue`（设计：超限排队而不是丢弃）。`targetScope=any` 因未映射的数字无法解析，实际等同 `mapped_only`，不另做拦截。
5. **问题 5、6** 由 A2 / B2 实现前读上游源码核实，结论报协调器后补进本文件；**问题 7** 由 B1 与 D1 共同定 wire 细节；**问题 8** 由 D 线在各插件仓库核实；**问题 9** 按边界规范化处理，不新增拒绝条件。
