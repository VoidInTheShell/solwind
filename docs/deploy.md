# solwind 部署

solwind 是一个 Node.js 进程：同一端口提供管理面板与媒体代理，通过公开 HTTP/SSE API 接入 agent-wechat。managed 镜像同时包含并监管 wx；headless 镜像（标签带 `-headless` 后缀）连接已有 daemon，不包含 wx。配置、SQLite、凭据和 managed 原生资料均保存在私有 `/data` 中。原型数据库、配置和管理密码不迁移。

## 预构建镜像与一键部署（推荐）

CI 自动发布多架构容器镜像至 GHCR：`ghcr.io/voidintheshell/solwind`（支持 `linux/amd64` 与 `linux/arm64`）。

- **平台验收说明**：`linux/amd64` 已经过 CI 自动化冒烟与实机真实微信账号部署验证；`linux/arm64` 在 CI 原生 ARM64 runner 上构建并通过 `--network none` 冒烟测试，尚未在真实 ARM64 主机上做实号验收。
- **镜像标签**：
  - 正式版 `vX.Y.Z`：managed 为 `X.Y.Z`、`X.Y`、`latest`；headless 为 `X.Y.Z-headless`、`X.Y-headless`、`latest-headless`。
  - 开发版（`dev` 分支推送）：managed 为 `dev`、`<版本>-dev.<N>`；headless 为 `dev-headless`、`<版本>-dev.<N>-headless`。

### 一键安装与升级脚本（`deploy/install.sh`）

前置条件：Linux（`amd64` / `arm64`）、Docker Engine 与 Docker Compose v2（`>= 2.17`）。

```bash
curl -fsSL https://github.com/VoidInTheShell/solwind/releases/latest/download/install.sh | bash
# 传递参数示例：
curl -fsSL https://github.com/VoidInTheShell/solwind/releases/latest/download/install.sh | bash -s -- --dir /opt/solwind --port 5090
```

常用参数：

- `--dir <path>`：部署目录（root 默认 `/opt/solwind`，普通用户默认 `~/solwind`）。
- `--version <ver>`：安装或升级到指定版本（默认取脚本所属发布版本或 `latest`，允许 `dev` 或 `<基线>-dev.<N>`）。
- `--port <port>`：管理面板与媒体代理端口（默认 `5088`）。
- `--headless`：部署 headless 变体，收集外部 agent-wechat URL、账号 ID 与令牌，并复用容器内 `node deploy/configure-headless.js` 离线写入配置（非交互模式可配 `--upstream-url`、`--upstream-account`、`--upstream-token-file` 或 `--upstream-token`）。
- `--public`：将面板绑定到 `0.0.0.0`（默认 `127.0.0.1`）；若未显式指定 `--public-url`，会自动检测本机主 IPv4 并在首次启动前通过 `node deploy/configure-public-url.js` 写入 `media.proxy.publicBaseUrl`（否则 Docker 端口映射下访问宿主机 IP 会触发 `403 host_rejected`）。面板本身为明文 HTTP，公网暴露前必须置于 TLS 反向代理之后。
- `--public-url <url>`：在首次启动前写入 `media.proxy.publicBaseUrl`（升级时不改动）；位于 TLS 反向代理之后时须指定 `https://` 地址（如 `--public-url https://solwind.example.com`），可与默认 `127.0.0.1` 绑定配合使用，无需开放 `0.0.0.0`。
- `--install-docker`：缺少 Docker 时显式授权运行 `https://get.docker.com` 安装（默认不自动安装，仅打印官方安装说明并退出）。
- `--uninstall`：停止并移除容器，保留数据卷 `solwind-data` 与 `.env`。
- `--purge`：停止容器并永久删除数据卷与部署文件（须交互输入 `purge` 确认或加 `--yes`）。
- `--yes` / `-y`：非交互模式。

环境变量覆盖（测试或自定义编排）：`SOLWIND_IMAGE`（指定本地或自定义镜像，跳过 `docker compose pull`）、`SOLWIND_NETWORK`（共享网络名，默认 `solwind`）、`COMPOSE_PROJECT_NAME`。

脚本会下载目标版本的 `compose.yaml` 并按 `SHA256SUMS` 校验，以 `0600` 权限生成 `.env`；不会覆盖已有 `.env` 或数据目录，重复运行即执行升级（仅更新 `SOLWIND_VERSION` 并执行 `pull && up -d`，打印旧版本 → 新版本）。

## 用 Compose 手动部署（预构建镜像）

可从 GitHub Release 下载 `compose.yaml` 与 `SHA256SUMS`（或直接使用仓库内 [deploy/compose.yaml](../deploy/compose.yaml)）：

```sh
mkdir -p ~/solwind && cd ~/solwind
curl -fsSLO https://github.com/VoidInTheShell/solwind/releases/latest/download/compose.yaml
curl -fsSLO https://github.com/VoidInTheShell/solwind/releases/latest/download/SHA256SUMS
grep ' compose\.yaml$' SHA256SUMS | sha256sum -c -
curl -fsSLo .env https://raw.githubusercontent.com/VoidInTheShell/solwind/main/deploy/.env.example   # 带注释说明，按需修改
chmod 600 .env
docker compose pull && docker compose up -d
docker compose ps
# 首次 bootstrap token 只在私有文件中，不写日志
docker compose exec solwind cat /data/panel/manager/bootstrap-token
```

打开 `http://127.0.0.1:5088`，以 bootstrap token 设置至少 12 位的新面板密码，再在面板完成微信扫码登录和 OneBot 端点配置。

### 共享网络与远端端口发布

`deploy/compose.yaml`（及 `server/compose.yaml`）默认创建名为 `solwind` 的 bridge 网络（可通过 `SOLWIND_NETWORK` 调整）：

- **同机后端容器（推荐）**：MaiBot / Hermes / AstrBot 容器只需在各自的 Compose 文件中以 `external: true` 加入 `solwind` 网络，即可直接访问 `ws://solwind:<端点端口>` 和 `http://solwind:5088/media/`，无需把 OneBot 端口暴露到宿主机。
- **跨主机或宿主机直连后端**：参考 [deploy/compose.override.example.yaml](../deploy/compose.override.example.yaml)，复制为 `compose.override.yaml` 并按需发布 OneBot 端点端口（务必配置随机访问令牌并结合防火墙/VPN/TLS）。
- 完整多容器叠加示例另见 [compose.backends.yaml](../server/deploy/examples/compose.backends.yaml)。

## 网络、反代与安全加固

数据卷初建时由镜像初始化为 UID/GID `1000`、`0700`；使用 bind mount 时须提前设置同样的所有权和权限。不要对同一个数据目录同时启动两个实例。

默认只发布主机 `127.0.0.1`。远程访问可用 SSH 本地转发保持相同端口（`ssh -N -L 5088:127.0.0.1:5088 <user>@<server>`）。要在局域网直接访问：在 `.env` 写 `PANEL_PUBLISH_ADDR=0.0.0.0`，并在面板「设置 › 安全与访问」的 `manager.allowedHosts`（允许访问面板的域名或地址）填入 `http://<主机局域网地址>:5088` 或 `<主机局域网地址>:5088`（保存后热生效）——面板只接受与监听地址、`manager.allowedHosts` 或显式设置的 `media.proxy.publicBaseUrl` 一致的 Host，经 Docker 端口映射时容器看不到主机地址。首次登录前也可停容器后用 ConfigStore 离线写入该键（一键脚本 `--public` / `--public-url` 写入的 `media.proxy.publicBaseUrl` 仍继续生效）。首次部署可用 `PANEL_PORT=5090` 改端口，容器内外保持一致；`PANEL_PUBLISH_ADDR` 控制主机发布地址。

域名/TLS 入口可在「设置 › 安全与访问」的 `manager.allowedHosts` 中填入完整的 `https://` 地址（例如 `https://solwind.example.com`，热生效，无需重启），与后端拉取媒体使用的 `media.proxy.publicBaseUrl` 相互独立；若后端与浏览器走同一公网入口，继续通过 `install.sh --public-url https://solwind.example.com` 或 `media.proxy.publicBaseUrl` 声明也同样有效且热生效。通过受信任的 `https://` 来源登录时面板自动开启 `Secure` cookie。反向代理须保留原始 Host，转发 `/api/`、`/media/` 和静态页面到同一面板端口；SSE 路由关闭响应缓冲。不要依赖 `X-Forwarded-*` 改变信任范围。`media.proxy.publicBaseUrl` 留空时仍按本地监听地址自动生成媒体 URL。

容器只保留 `SOLWIND_DATA_DIR`、`SOLWIND_BIND`、`SOLWIND_PORT` 三个 bootstrap 环境变量；监听值仅在新配置创建时写入 ConfigStore，已有配置由面板管理。修改已有监听端口时，同时修改面板保存值和 Compose 的 `PANEL_PORT`，并重启。业务配置不使用 `ONEBOT_*`、`WECHAT_*` 或旧 manager 环境变量。

容器以非 root 用户（UID `1000`）运行，根文件系统只读，移除全部 capabilities（`cap_drop: [ALL]`）并启用 `no-new-privileges`，只有 `/data` 与临时 `/tmp` 可写；SIGTERM 触发组合运行时与子进程关闭。健康检查只调用无需鉴权的 `GET /api/session`，表示面板存活，不表示微信已登录、上游可用或消息已送达。OneBot 入站端口按端点配置另行发布；默认仅发布面板/媒体端口。

## headless：连接已有 daemon

headless 连接外部已部署的 `agent-wechat` daemon，镜像不包含 `wx`。先从已有 daemon 管理者取得 API URL、账号 ID 和最小必要权限的 token；容器的 `127.0.0.1` 指向容器自身，URL 必须在容器网络可达，且 `ConfigStore` 对非 loopback 地址强制要求 `https://`（仅本机回环允许明文 `http://`）。不要把外部 daemon 的凭据放进环境变量或提交进仓库。

使用一键脚本部署 headless：

```bash
curl -fsSL https://github.com/VoidInTheShell/solwind/releases/latest/download/install.sh | bash -s -- --headless
```

脚本会交互收集外部 daemon URL、账号 ID 与令牌（或通过 `--upstream-url`、`--upstream-account`、`--upstream-token-file` 传入），自动生成 `compose.override.yaml` 挂载 `/run/secrets/upstream-token`，并调用容器内 `node deploy/configure-headless.js` 校验写入 `config.json`。

手动使用源码 Compose（`server/compose.headless.yaml`）时，将 token 写入本机私有文件（容器 UID `1000` 可读，`0600`），路径设为 `UPSTREAM_TOKEN_PATH`：

```sh
export UPSTREAM_TOKEN_PATH=/secure/upstream-token
docker compose -f server/compose.headless.yaml build
# 仅离线写配置，不联系 daemon；替换 URL 与账号 ID（非 loopback 须用 https://，示例 ID 为合成值）
docker compose -f server/compose.headless.yaml run --rm --no-deps solwind \
  node deploy/configure-headless.js https://daemon:6174 wxid_fixture_account
docker compose -f server/compose.headless.yaml up -d
docker compose -f server/compose.headless.yaml exec solwind cat /data/panel/manager/bootstrap-token
```

离线初始化器使用同一 ConfigStore 校验并保存 `upstream.mode` / `url` / `accountId` / `tokenFile`。后续在面板管理配置；不要让 headless 面板切换 managed 模式，因为镜像中没有 `wx`。切换变体前必须停止旧实例并核实数据目录绑定身份。

## 备份、搬迁与升级

先停止容器，再完整拷贝数据目录；SQLite 数据库、WAL/SHM（若存在）、`config.json`、密钥、`panel` 认证文件和 `native` 子目录必须一起保留。不要只复制数据库主文件，不提供 ID 导出导入。备份包含账号会话与凭据，按私有数据保管。

```sh
# 在部署目录执行（源码部署请追加 -f server/compose.yaml）
docker compose stop
docker compose cp solwind:/data ./solwind-backup
```

搬家时将整个备份恢复到目标数据卷或 bind mount，并保持 UID/GID `1000` 与目录 `0700`。

升级前保留停机备份：

- 预构建镜像部署：重新执行一键脚本（或修改 `.env` 中的 `SOLWIND_VERSION` 后执行 `docker compose pull && docker compose up -d`）；同一数据卷自动沿用配置与会话，不要执行 `docker compose down -v`。
- 源码构建部署：检出目标版本，重新执行 `bash server/scripts/build-native.sh` 与 `docker compose -f server/compose.yaml up -d --build`。

回退需同时恢复旧镜像与相应版本备份，避免旧版本读取新版本数据。

## 从源码构建

如需在本地从仓库源码构建镜像（均在仓库根目录执行，需要 Docker Engine、Buildx 与 Compose 2.17+）：

```sh
# 下载 agent-wechat v3.2.1 官方发布的 wx（sha256 已固定在 Dockerfile.native），
# 连同固定源码提交 807044926db3… 中的许可声明导出，供 managed 的命名构建上下文使用
bash server/scripts/build-native.sh
cp server/.env.example server/.env   # 可选，按需调整端口、网络名与发布地址
docker compose -f server/compose.yaml up -d --build
docker compose -f server/compose.yaml exec solwind cat /data/panel/manager/bootstrap-token
```

单独构建镜像（不含 Compose）：

```sh
docker build -f server/Dockerfile --build-context native-bundle=.native-artifact -t solwind:local .
# 可选：把原生制品单独保存成镜像（不作为可运行服务）
docker build -f server/Dockerfile.native -t solwind:native-artifact .
# headless 无需原生制品
docker build -f server/Dockerfile --target headless -t solwind:headless .
```

两个镜像都带 `web/dist` 和 FFmpeg（含 `ffprobe`）。FFmpeg 7.1.3 从官方源码编译，启用 `libmp3lame`、`libopus`、`libopencore-amrnb`、`libx264` 与 `gpl`/`version3`；构建时检查 `ffprobe` 存在、编码器 `pcm_s16le`、`libmp3lame`、`libopus`、`libopencore_amrnb`、`libx264`、`aac` 可用。语音转码用前四个；agent-wechat 发送视频时调用 `ffprobe` 和 `libx264`/`aac` 转码（缺了会报 `media_encoder_unavailable`）。启用 `libx264` 后该 FFmpeg 二进制按 GPLv3 分发，作为独立进程运行，不与 solwind 链接；源码压缩包和 GPLv3 文本随镜像保存在 `/opt/ffmpeg/share/doc`，原生许可在 `/usr/share/doc/agent-wechat-native`。

## 自动检查与验收边界

```sh
bash server/scripts/container-smoke.sh
bash server/scripts/bundled-container-smoke.sh
```

第一项在生产依赖镜像内跑单元测试和 fake CLI 启停/重启 smoke；第二项下载并按固定 sha256 校验官方 v3.2.1 `wx` 二进制，在 `--network none` 中检查 managed 启停与状态，不登录、不发送。测试根文件系统只读，临时测试数据写 `/tmp`。

CI（`.github/workflows/container-publish.yml`）在 `ubuntu-24.04`（`linux/amd64`）与 `ubuntu-24.04-arm`（`linux/arm64`）原生 runner 上分别执行上述两项 `--network none` 冒烟测试后，按 digest 推送并合并多架构清单（启用 SLSA provenance 与 SBOM 证明）。首次推送到 GHCR 时包可见性默认为 private，需仓库所有者手动改为 Public（见 [release.md](release.md)）。
