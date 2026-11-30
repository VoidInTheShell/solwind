# R2 发布加固验证（2026-11-30）

仅使用合成身份和进程内假 WS/HTTP 网关；本次没有登录微信、连接真实 daemon 或发送真实消息。

| 框架 / 来源 | 结果 |
| --- | --- |
| Hermes v0.22.5，公开本地 tag 剥离提交 `bf0203a794a07aac3ff764972ab9087baa4e4f4e` 导出 | 22 passed |
| Hermes v0.23.5，GitHub 官方 tag 源码归档 | 22 passed |
| AstrBot 4.29.3，既有固定框架快照 | 21 passed，1 条上游 audioop 弃用警告 |
| MaiBot 1.3.18，既有固定框架快照 | 15 passed |

Hermes 两版均实际运行 `plugins validate <plugin> --json`（ok=true，无 warnings）与
`plugins doctor <plugin> --ci`（import / registration passed，4 tools）。
测试使用已有 Python 3.14 Hermes、Python 3.12 AstrBot/MaiBot 依赖环境，框架代码从各自源码目录导入；
没有为每个 tag 重新解析完整依赖。CI 仍会为矩阵每项新建 venv、安装对应框架和依赖，再测试、validate、doctor。
Hermes 当前远端 main 未在本地重取/测试，CI 定时运行且允许失败；已有较新快照的额外测试为 22 passed，不代表当前 main。
未从任务输入确认 MaiBot/AstrBot 的线上提交，CI 保持原固定提交，未将本地快照等同线上部署。

新增测试覆盖正向/反向 `connect(is_reconnect=True/False)`、新旧 `register_tool` 签名的默认平台作用域，
并保留真实假网关媒体下载与文件内容断言。v0.22.5 初次运行复现了三个媒体测试失败：
旧 MessageEvent 没有 `media_filenames`；改为仅在框架提供该可选元数据时追加，媒体 URL/类型保持正常，原失败样本重跑通过。
这是本次发现的必要兼容修正，没有改变冻结契约或设计行为。

服务端完整 `npm ci && npm run typecheck && npm run check && npm test`：254 passed、0 failed、0 skipped。
前端 `npm ci && npx tsc --noEmit && npx vite build`：通过，保留既有 >500 kB chunk 提示；未修改 server/web。
首次受限沙箱运行无法绑定本地 socket/写框架锁文件，web esbuild 执行遇 EPERM；获得沙箱外执行权限后上述完整检查通过。

`actionlint` 检查三个变动 workflow、`bash -n adapters/test-adapter.sh`、`git diff --check` 均通过。
版本检查接受 `v0.1.0`，拒绝错误的 `v9.9.9`；四份元数据均等于 VERSION=0.1.0。
两个 Release ZIP 已实际生成（插件内容位于根目录），只作为本地制品，不提交。
README 检查：0 错误、3 警告，分别是 clone 后的 `cd solwind` 和两处显式假令牌占位符；保留原章节，新增“确认接入成功”。

任务输入给定 MaiBot/Hermes 于 2026-11-30 实号 E2E 可用；本文的本地验证不重新证明该结论。
未执行真实安装/升级、GitHub Actions 或发布；未声明 AstrBot 实号验收。无契约/设计偏离。
