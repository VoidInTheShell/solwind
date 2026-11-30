# 实号双端 E2E 驱动

用于 P4-2：A 是网关被测账号，B 是人工侧账号，两端均为已登录的独立 SolWind。A/B 是好友且同在一个专用测试群。驱动只连接两端公开 OneBot 正向 WS Universal 端点，不需要面板密码，也不访问 agent-wechat。**真实执行会发送消息并撤回自己的文本锚点**，只对配置的测试目标运行；自动化测试全部使用假服务。

Node 24.22.x，在 `server/` 执行：

```sh
npm ci
node scripts/e2e-real/run.ts --config /tmp/e2e.local.json --dry-run
node scripts/e2e-real/run.ts --config /tmp/e2e.local.json --output /tmp/solwind-e2e-result
# 只跑指定类型（如人工项）：
node scripts/e2e-real/run.ts --config /tmp/e2e.manual.json --only location,wechat_forward,sticker,sticker-pack
```

也可以通过 `SOLWIND_E2E_CONFIG` 传完整 JSON。配置路径任意；仓库忽略 `e2e.local*.json`，示例也不提交。自行在仓库外创建 `e2e.local.example.json`，内容如下（全部为合成占位值）：

```json
{
  "A": { "url": "ws://localhost:18081/", "token": "fixture-token-A", "group": 1000000003, "peer": 1000000002, "canMentionAll": false },
  "B": { "url": "ws://localhost:18082/", "token": "fixture-token-B", "group": 1000000003, "peer": 1000000001, "canMentionAll": false },
  "delayMs": 3000,
  "timeoutMs": 120000,
  "manual": false
}
```

`group` / `peer` 是**各实例映射的数字号**，不要求跨实例相同；从该实例 OneBot 群/好友列表取得。两端账号必须不同；启动先核对好友列表、群列表及原生 ID，确认 peer 就是另一个账号、group 是同一测试群才发送。缺失目标直接拒绝。WS URL 不嵌入 token，使用 Authorization Bearer。端点配置 array 消息格式、允许上述测试目标、私聊事件、媒体、查询、发送和撤回；使用 `/` Universal 路径，不用 `/api` 或 `/event`。请让同群其他机器人暂停回复，保持测试会话静默。

`delayMs` 控制所有自动消息发送间隔，默认 3 秒。`timeoutMs` 控制 WS、事件等待与媒体下载；按实际转码延迟调整。`canMentionAll=true` 是操作员已经核实该账号在测试群有此能力的声明（公开 capability/group-info 没有该字段，驱动不会通过角色猜测）；未声明则标 manual。私聊 @ / 全体 @ 标 manual 并说明不适用。

矩阵为 A→B / B→A，各含群聊和私聊：文本、@、全体 @、引用、图片、表情、语音、视频、文件、分享卡片、位置、合并转发和表情包。表情发送未映射到公共 OneBot，所以表情、表情包、位置、合并转发为人工发送项：`manual=true` 后按提示先回车，再用发送方手机向配置目标发一条指定内容，驱动验证接收端事件；关闭时记 manual，不计通过。表情/表情包预期 image，合并转发预期 wechat_forward。手动消息必须在提示之后发送。

驱动本地生成 1 像素 PNG、1 秒 WAV 和文本文件，安装 ffmpeg 时生成 1 秒 MP4；无 ffmpeg 时视频记 manual。夹具存在临时目录，出站使用 base64，不需要路径白名单。媒体用独立文本 marker 屏障，然后单独发送媒体，以适配微信拆条；按接收方、发送者、目标和时间窗串行关联。时间戳允许 2 秒钟偏差，接收时间另行限制，不把历史缓存当新消息。此关联不能区分同一账号在同一时间窗额外手动发送的同类媒体，因此必须保持会话静默。

每项检查段、关键字段、wechat 扩展、get_msg 一致性及映射双向解析；媒体必须能通过 `/media/` URL 下载，检查非空和 MIME 类别。语音检查转码 URL，逐项查询 get_record 默认/mp3/wav/ogg/amr/raw 与 base64（编码器不支持也如实记 fail）；文件检查 file_id、get_file 及对应群/私聊 URL。额外检查能力、好友/群列表、成员列表与详情、发送状态、历史和 delete_msg 对端 recall，再查询已撤回消息。延迟覆盖发送、接收与查询断言，非纯网络延迟；各子查询独立输出。1504 只验证 inflight/needs_review 契约并查询状态，不重发；该 1504 子项可通过，原发送用例仍失败，直到后续人工核对/重新独立运行。驱动不主动制造 1504。

报告默认写到系统临时目录，输出路径必须位于仓库外；生成 `report.json` / `report.md`，含 pass/fail/manual、延迟和失败概要，不保存事件正文、账号/消息原生 ID、token 或媒体链接。含 fail 退出码 1；manual 不表示实号验收通过。请另行在手机核对图片、声音、视频的可见/可播放质量，脚本不能代替用户体验验收。

离线检查：

```sh
npx tsc --noEmit -p scripts/e2e-real/tsconfig.json
node --test test/e2e-real.test.ts
npm run typecheck
npm run check
npm test
```

本脚本不修改网关与共享契约。不支持的返回、权限错误、媒体未就绪、已撤回内容策略均保留失败结果，不能据报告自动宣称网关缺陷；须结合已部署版本与契约复现核实。
