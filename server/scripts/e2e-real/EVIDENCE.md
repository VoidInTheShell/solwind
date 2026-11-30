# E1 交付验证（2026-11-30）

运行环境 Node v24.22.3；未连接真实 SolWind/agent-wechat，未登录、未发送实号消息。

服务端命令（在 server 中）：

```sh
npm ci
npx tsc --noEmit -p scripts/e2e-real/tsconfig.json
npm run typecheck
npm run check
npm test
node scripts/e2e-real/run.ts --config scripts/e2e-real/e2e.local.example.json --dry-run
```

结果：独立脚本 strict 类型检查通过；Config parity 146/146、observables 42/42、mismatches=0；Syntax and whitespace checks passed；最终 tests=238、pass=238、fail=0，其中新增驱动测试 9 项。假服务测试需要在允许本地监听的环境执行，初次沙箱运行因 listen EPERM 失败，授权环境重跑通过。

保留的中间失败：一次全量为 237/238，既有 `panel-c5.test.ts` 头像缓存测试期望 max-age=60、实际 no-store；未修改相关代码，随后独立该文件 4/4 通过，再全量 238/238 通过。失败原因未定，不将重跑通过表述为修复。

Web 未修改，额外执行 `npm ci && npx tsc --noEmit && npx vite build` 通过（1823 modules transformed）；安装报告 1 个 high vulnerability，构建报告现有大 chunk 警告，未更改依赖。初次沙箱安装 esbuild EPERM，授权环境完整重跑通过。

`npm run test:container` 已尝试，Docker socket 权限拒绝，未完成构建或容器内测试。ffmpeg 在本机不可用，视频生成路径待有 ffmpeg 的环境验证；视频用例会如实标 manual。

占位配置 dry-run 输出：

```text
DRY RUN: no connections, downloads, fixture writes or sends
Preflight: login, friend/group lists, resolve_id, capabilities, group members/info
A→B group text
A→B group at
A→B group at-all
A→B group reply
A→B group image
A→B group sticker
A→B group record
A→B group video
A→B group file
A→B group share
A→B group location
A→B group wechat_forward
A→B group sticker-pack
A→B private text
A→B private at
A→B private at-all
A→B private reply
A→B private image
A→B private sticker
A→B private record
A→B private video
A→B private file
A→B private share
A→B private location
A→B private wechat_forward
A→B private sticker-pack
B→A group text
B→A group at
B→A group at-all
B→A group reply
B→A group image
B→A group sticker
B→A group record
B→A group video
B→A group file
B→A group share
B→A group location
B→A group wechat_forward
B→A group sticker-pack
B→A private text
B→A private at
B→A private at-all
B→A private reply
B→A private image
B→A private sticker
B→A private record
B→A private video
B→A private file
B→A private share
B→A private location
B→A private wechat_forward
B→A private sticker-pack
Each direction/scope: get_msg, media downloads/getters, send status, history, delete/recall/get_msg; 1504: status query only, never resend.
```

共享契约、网关与 Web 均未编辑。适用范围说明：公共 OneBot 没有表情发送，表情/表情包使用人工手机步骤；没有 canMentionAll 查询字段，操作员在本地配置确认能力才尝试全体 @，不通过角色猜测；私聊 @ 不适用并标 manual。媒体无法携带文本 marker，同步先发送独立 marker，再按目标/发送者/时间窗匹配媒体，需要测试聊天静默。报告记录这些限制，人工项不计验收通过。

提交：`1d97352 feat: add destination-scoped real-account OneBot E2E driver`；后续 test/docs 提交见本分支 git log（本文件随该提交交付）。未 push / merge。
