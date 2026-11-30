# 分支、版本与发布

日常开发都推 `dev`；`main` 只在发正式版时前移，永远等于最近一次正式版。

## 分支

| 分支 | 用途 | 谁来改 |
| --- | --- | --- |
| `dev` | 默认分支，集成线。worker 的 worktree 从这里拉，验收后合回这里再推送 | 协调者合并后 `git push` |
| `main` | 正式版线，只做快进 | 只由 `scripts/release.sh` 移动 |
| worker 分支 | Orca worktree 的工作分支，不推到远端 | worker |

不要直接往 `main` 提交或推送；不要对 `dev` 强推（版本号依赖提交计数单调递增）。

## 版本号

- `VERSION` 文件写下一个正式版的目标号（当前 `0.1.0`）。要跳到 `0.2.0` 就改这个文件。
- 正式版之后不用手动改：若最新正式 tag ≥ `VERSION`，基线自动取最新正式版的补丁号 +1。
- 开发版：`<基线>-dev.<N>`，N 是自上一个正式 tag 以来 `dev` 的提交数，例如 `0.1.0-dev.12`。
- 本地查看：`node scripts/version.mjs`（开发版）、`--base`（基线）、`--latest`（最新正式版）。

## 自动构建（`.github/workflows/ci.yml`）

- 每次推送 `dev` 都会：跑 `server/` 的 `npm run check` 与 `npm test`，跑 `web/` 的 `tsc --noEmit` 与 `vite build`，打成 `solwind-<版本>.tar.gz`，发布为 GitHub 预发布 `v<版本>`。
- 一次推送多个提交只出一个版本；上一轮还在跑时又推送，会取消旧的那轮，只为最新 HEAD 出版本。
- 只改 `*.md` 或 `docs/` 的推送不触发构建。
- 指向 `dev` 或 `main` 的 PR 只测试和构建，不发布。
- 预发布只保留最近 20 个，更早的连同 tag 自动删除。

## 发正式版

发布前将 `VERSION`、Hermes `plugin.yaml`、AstrBot `metadata.yaml`、MaiBot `_manifest.json` 和 `pyproject.toml` 的插件版本同步到目标正式版，并运行 `python3 adapters/check-versions.py vX.Y.Z`。`release.yml` 会拒绝 tag 与上述版本不一致的发布；覆盖版本参数时也必须先提交这些元数据，再选择包含它们的预发布构建。

Release notes 自动列出 `git rev-parse vX.Y.Z^{commit}` 的 40 位提交 SHA，以及 Hermes 固定 SHA 安装与 `install --force` 升级命令；不要把 annotated tag 对象 SHA 当作发布提交。Hermes 子目录安装不使用 `plugins update`、tree URL 或 `@tag`，配置与工具集作用域见 [后端插件指南](../adapters/README.md)。

在 `dev` 的某个预发布确认稳定后：

```bash
scripts/release.sh v0.1.0-dev.12        # 以该构建发 0.1.0
scripts/release.sh latest 0.2.0         # 最新预发布，指定版本号
```

脚本检查该预发布存在、`main` 能快进到它、版本号大于上一个正式版，确认后：快进 `main` → 打带注释的 tag `vX.Y.Z` → 推送。tag 推送触发 `.github/workflows/release.yml`，在该提交上重新测试、以正式版本号打包，发布标记为 latest 的 GitHub Release，附变更列表和 sha256。

为什么在本地推 `main`：Actions 自带的 token 不能移动包含工作流文件改动的分支，用本机 `gh`/`git` 凭据就没有这个限制，也不需要在仓库里存 PAT。

## 包内容

```
solwind-<版本>/
  VERSION   COMMIT
  server/   src/ scripts/ package.json package-lock.json LICENSE
  web/dist/
```

Docker 镜像（GHCR）由 P4-1 加入同一流水线；`server/` 改成 TS 后（P0-1）由该任务同步更新 `build.yml` 的打包步骤。

## 合并规则

每个开发任务（worker 分支）用 `git merge --squash` 合入 `dev`，只留一个提交，提交说明概括这个任务交付了什么；协调器的零碎修正攒成一个提交再推送。这样正式版发布说明里一行对应一个任务。
