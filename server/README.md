# solwind server

solwind 的组合运行时将 agent-wechat 接入 OneBot v11，并提供同端口管理面板与媒体代理。入口为 `node src/index.ts`，数据目录通过 `SOLWIND_DATA_DIR` 指定；配置由 ConfigStore 与面板管理。

- [Docker managed/headless 部署、首次初始化、备份与升级](../docs/deploy.md)
- [INT-1 组合运行时验证记录](test/INT1-report.md)
- [冻结契约与签收决定](../docs/contract/README.md)

开发检查（Node 24.22.x）：

```sh
npm ci && npm run typecheck && npm run check && npm test
node scripts/runtime-smoke.js
```

容器检查从仓库根目录运行 `bash server/scripts/container-smoke.sh`；真实 daemon 隔离打包检查运行 `bash server/scripts/bundled-container-smoke.sh`。旧 manager 脚本和环境变量部署方式已移除。
