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

- 每次推送 `dev` 都会：
  1. 跑 `server/` 的 `npm run typecheck`、`npm run check` 与 `npm test`，跑 `web/` 的 `tsc --noEmit` 与 `vite build`，跑单架构容器 `test` 冒烟，打成 `solwind-<版本>.tar.gz`。
  2. 测试全部通过后，调用 `.github/workflows/container-publish.yml` 在原生 `ubuntu-24.04`（`linux/amd64`）与 `ubuntu-24.04-arm`（`linux/arm64`）runner 上分别通过 `test` 和 `bundled-test`（`--network none`）冒烟，按 digest 推送并合并多架构清单到 `ghcr.io/voidintheshell/solwind`：
     - managed：`dev`、`<版本>`（即 `<基线>-dev.<N>`）
     - headless：`dev-headless`、`<版本>-headless`
  3. 发布 GitHub 预发布 `v<版本>`，附带 `solwind-<版本>.tar.gz`、`.sha256`、`install.sh`（已写入当前版本号）、`compose.yaml` 与 `SHA256SUMS`。
- 一次推送多个提交只出一个版本；上一轮还在跑时又推送，会取消旧的那轮，只为最新 HEAD 出版本。
- 只改 `*.md` 或 `docs/` 的推送不触发构建。
- 指向 `dev` 或 `main` 的 PR 只测试和构建，不发布预发布或镜像。
- 清理策略：预发布与 GHCR 上仅带 `*-dev.*` 标签的镜像版本均保留最近 **20** 个（managed 与 headless 各自计 20 个），更早的自动删除；清理逻辑永远不触碰正式版标签、`latest`、当前 `dev` 或无标签子清单。

## 发正式版（`.github/workflows/release.yml`）

发布前将 `VERSION`、Hermes `plugin.yaml`、AstrBot `metadata.yaml`、MaiBot `_manifest.json` 和 `pyproject.toml` 的插件版本同步到目标正式版，并运行 `python3 adapters/check-versions.py vX.Y.Z`。`release.yml` 会拒绝 tag 与上述版本不一致的发布；覆盖版本参数时也必须先提交这些元数据，再选择包含它们的预发布构建。

在 `dev` 的某个预发布确认稳定后：

```bash
scripts/release.sh v0.1.0-dev.12        # 以该构建发 0.1.0
scripts/release.sh latest 0.2.0         # 最新预发布，指定版本号
```

脚本检查该预发布存在、`main` 能快进到它、版本号大于上一个正式版，确认后：快进 `main` → 打带注释的 tag `vX.Y.Z` → 推送。tag 推送触发 `.github/workflows/release.yml`，在该提交上重新执行测试、适配器校验以及双架构容器冒烟与 GHCR 发布，随后发布标记为 `latest` 的 GitHub Release。

- **GHCR 正式镜像标签**（`ghcr.io/voidintheshell/solwind`，`linux/amd64` + `linux/arm64`，含 SLSA provenance 与 SBOM 证明）：
  - managed：`X.Y.Z`、`X.Y`、`latest`
  - headless：`X.Y.Z-headless`、`X.Y-headless`、`latest-headless`
  - OCI 标签：`org.opencontainers.image.licenses=MIT`，`org.opencontainers.image.description` 注明随镜像附带独立进程 GPLv3 FFmpeg（源码与许可在 `/opt/ffmpeg/share/doc`）及 managed 标签内附 MIT `agent-wechat` `wx`（声明在 `/usr/share/doc/agent-wechat-native`）。
- **Release 资产**：
  - `solwind-X.Y.Z.tar.gz`、`solwind-X.Y.Z.tar.gz.sha256`
  - `solwind-adapter-astrbot-X.Y.Z.zip`、`solwind-adapter-maibot-X.Y.Z.zip`
  - `install.sh`（已写入当前版本号 `SCRIPT_RELEASE_VERSION`）、`compose.yaml`
  - `SHA256SUMS`（覆盖上述全部资产）
- **Release notes**：自动列出 `git rev-parse vX.Y.Z^{commit}` 的 40 位提交 SHA、一键部署命令、managed/headless 镜像引用与多架构清单 digest、各适配器镜像仓库安装命令（保留 ZIP 资产与 Hermes 子目录固定 SHA 命令作为备选）以及变更列表。不要把 annotated tag 对象 SHA 当作发布提交；安装细则见 [后端插件指南](../adapters/README.md)。

为什么在本地推 `main`：Actions 自带的 token 不能移动包含工作流文件改动的分支，用本机 `gh`/`git` 凭据就没有这个限制，也不需要在仓库里存 PAT。

## 适配器独立仓库镜像（`.github/workflows/adapter-mirror.yml`）

三个适配器只在 `VoidInTheShell/solwind` 维护源码，每次正式版发布完成（`release.yml` 的 `publish` 作业成功）后，`mirror-adapters` 作业会调用 `.github/workflows/adapter-mirror.yml` 执行 `adapters/mirror.sh vX.Y.Z`，将每个适配器目录同步到各自的公开仓库。镜像失败不会撤回已发布的 SolWind Release，重跑或手动补推即可。

| 适配器目录 | 独立镜像仓库 | Actions Deploy Key Secret |
| --- | --- | --- |
| `adapters/maibot/wechat_adapter` | `VoidInTheShell/solwind-adapter-maibot` | `MIRROR_KEY_MAIBOT` |
| `adapters/astrbot/astrbot_plugin_wechat_onebot` | `VoidInTheShell/solwind-adapter-astrbot` | `MIRROR_KEY_ASTRBOT` |
| `adapters/hermes/wechat_onebot` | `VoidInTheShell/solwind-adapter-hermes` | `MIRROR_KEY_HERMES` |

- **同步机制**：对每个目录执行 `git subtree split --prefix=<dir> <tag-commit>` 保留完整目录历史，以**仅快进（fast-forward only，绝不强推）**方式推送到镜像仓库的 `main`，再在该 split 提交上创建带注释的 tag `vX.Y.Z`（消息格式 `SolWind adapter <version> (solwind <tag>, <full monorepo sha>)`）并推送。
- **镜像侧 Release**：Deploy Key 只有 Git 写权限、不能调用 GitHub API，因此每个适配器目录内都随源码包含一份相同的 `.github/workflows/release.yml`（同步到镜像仓库根目录）。当 `v*` tag 推送到镜像仓库时，由镜像仓库自身使用 `GITHUB_TOKEN` 创建 GitHub Release：MaiBot 与 AstrBot 用 `git archive`（排除 `.github`）打包并附带 `solwind-adapter-<name>-<version>.zip`，Hermes 创建不带附件的 Release。
- **重跑或补推历史版本**（幂等：若镜像仓库已有指向同一 split 提交的 tag 则跳过）：

```bash
gh workflow run adapter-mirror.yml -f tag=vX.Y.Z
```

- **镜像分叉处理**：镜像仓库为只读发布目标，禁止人工向镜像仓库提交代码，CI 也不会强推。若因误操作导致镜像 `main` 分叉或同名 tag 指向其他提交，脚本会直接报错退出；需由仓库维护者人工核对镜像仓库差异，用维护者凭据恢复/回退镜像 `main` 或删除错误 tag 后，再执行 `gh workflow run adapter-mirror.yml -f tag=vX.Y.Z` 重新同步。

## GHCR 包可见性（首次推送一次性操作）

GitHub Container Registry 对个人账户下新创建的容器包**默认设为 private**，即使源仓库是 public 也是如此；未改为 public 前，外部用户拉取镜像会收到 `unauthorized` / `denied`。

- 仓库首次推送 `ghcr.io/voidintheshell/solwind` 后，仓库所有者需完成一次手动设置：
  1. 打开 `https://github.com/users/VoidInTheShell/packages/container/solwind/settings`
  2. 进入 **Danger Zone** → **Change visibility** → 选择 **Public** 并确认。
  3. 确认 **Manage Actions access** 已关联本仓库（首次由 `GITHUB_TOKEN` 推送且带 `org.opencontainers.image.source` 标签会自动关联）。
- CI 不会通过非官方 API 修改可见性；每次推送后若检测到包可见性不是 `public`，会在工作流 Job Summary 中打印警告提醒。

## 源码包内容

```
solwind-<版本>/
  VERSION   COMMIT
  server/   src/ scripts/ package.json package-lock.json tsconfig.json LICENSE
  web/dist/
  web/src/lib/config-schema.ts
  docs/contract/check-config-parity.mjs
```

## 合并规则

每个开发任务（worker 分支）用 `git merge --squash` 合入 `dev`，只留一个提交，提交说明概括这个任务交付了什么；协调器的零碎修正攒成一个提交再推送。这样正式版发布说明里一行对应一个任务。
