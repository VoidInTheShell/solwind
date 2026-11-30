# solwind

agent-wechat → OneBot v11 网关，提供管理面板与媒体代理。组合运行入口为 `cd server && node src/index.ts`。

Docker managed/headless 部署、首次初始化与数据备份见 [部署指南](docs/deploy.md)，运行时验证边界见 [INT-1 报告](server/test/INT1-report.md)。Hermes、AstrBot、MaiBot 插件源码与安装方法见 [后端适配器](adapters/README.md)。

## 前端 MVP（web/）

- 技术栈：React 19 + Vite 7 + Tailwind 4 + shadcn/ui（Radix）+ lucide + sonner，TypeScript。
- 预览服务：systemd 用户服务 `solwind-web`，`vite preview` 托管正式构建产物 `web/dist`，监听 `SOLWIND_WEB_HOST:SOLWIND_WEB_PORT`（默认 `127.0.0.1:5180`）。改代码后在 `web/` 下执行 `npx vite build`，刷新即可（无需重启服务）。
  - `systemctl --user status|restart|stop solwind-web`
  - `journalctl --user -u solwind-web -f`
- 类型目录：`src/lib/catalog.ts`（对应《Agent WeChat 类型目录》编号）。
- 设置分类树：`src/lib/settings-tree.ts`（全局设置的两级分类 + 端点编辑器小节；`uncoveredKeys()` 自检每个配置项都有归属）。
- 配置 schema：`src/lib/config-schema.ts`（由配置项盘点生成，146 项配置 + 42 项可观测指标），表单按 schema 自动生成。
- 示例数据：`src/lib/mock.ts`。

## 分支与版本

日常推送到 `dev`（默认分支），每次推送自动测试、构建并发布开发预发布 `v<基线>-dev.<N>`；稳定后用 `scripts/release.sh <预发布tag> [版本]` 快进 `main` 并发正式版。详见 [docs/release.md](docs/release.md)。
