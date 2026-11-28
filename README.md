# solwind

agent-wechat → OneBot v11 网关（新一代，区别于 agent-wechat-onebot 原型）。当前只有管理前端 MVP，数据为合成示例。

## 前端 MVP（web/）

- 技术栈：React 19 + Vite 7 + Tailwind 4 + shadcn/ui（Radix）+ lucide + sonner，TypeScript。
- 预览服务：systemd 用户服务 `solwind-web`，`vite preview` 托管正式构建产物 `web/dist`，监听 `SOLWIND_WEB_HOST:SOLWIND_WEB_PORT`（默认 `127.0.0.1:5180`）。改代码后在 `web/` 下执行 `npx vite build`，刷新即可（无需重启服务）。
  - `systemctl --user status|restart|stop solwind-web`
  - `journalctl --user -u solwind-web -f`
- 类型目录：`src/lib/catalog.ts`（对应《Agent WeChat 类型目录》编号）。
- 设置分类树：`src/lib/settings-tree.ts`（全局设置的两级分类 + 端点编辑器小节；`uncoveredKeys()` 自检每个配置项都有归属）。
- 配置 schema：`src/lib/config-schema.ts`（由配置项盘点生成，146 项配置 + 42 项可观测指标），表单按 schema 自动生成。
- 示例数据：`src/lib/mock.ts`。
