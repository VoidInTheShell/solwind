# solwind 部署

solwind 是一个 Node.js 进程：同一端口提供管理面板与媒体代理，通过公开 HTTP/SSE API 接入 agent-wechat。managed 镜像同时包含并监管 wx；headless 镜像连接已有 daemon，不包含 wx。配置、SQLite、凭据和 managed 原生资料均保存在私有 /data 中。原型数据库、配置和管理密码不迁移。

## 构建

以下命令均在仓库根目录执行，需要 Docker Engine、Buildx 和支持 additional_contexts 的 Compose（2.17+）。默认构建平台跟随 Docker 主机，CI 验证 Linux amd64；其他架构尚未验收。

```sh
# 下载 agent-wechat v3.2.1 官方发布的 wx（sha256 已固定在 Dockerfile.native），
# 连同固定源码提交 807044926db3… 中的许可声明导出，供 managed 的命名构建上下文使用
bash server/scripts/build-native.sh
docker build -f server/Dockerfile --build-context native-bundle=.native-artifact -t solwind:local .
# 可选：把原生制品单独保存成镜像（不作为可运行服务）
docker build -f server/Dockerfile.native -t solwind:native-artifact .
# headless 无需原生制品
docker build -f server/Dockerfile --target headless -t solwind:headless .
```

两个镜像都带 web/dist 和 FFmpeg（含 ffprobe）。FFmpeg 7.1.3 从官方源码编译，启用 libmp3lame、libopus、libopencore-amrnb、libx264 与 gpl/version3；构建时检查 ffprobe 存在、编码器 pcm_s16le、libmp3lame、libopus、libopencore_amrnb、libx264、aac 可用。语音转码用前四个；agent-wechat 发送视频时调用 ffprobe 和 libx264/aac 转码（缺了会报 media_encoder_unavailable）。启用 libx264 后这个 ffmpeg 程序按 GPLv3 分发，它作为独立进程运行，不与 solwind 链接；源码压缩包和 GPLv3 文本随镜像保存在 /opt/ffmpeg/share/doc，原生许可在 /usr/share/doc/agent-wechat-native。

## managed：默认单容器

首次构建 managed 镜像前，先执行上面的 `bash server/scripts/build-native.sh` 生成 `.native-artifact/`。可选环境变量模板见 [server/.env.example](../server/.env.example)（复制为 `server/.env` 后按需修改）。

```sh
docker compose -f server/compose.yaml up -d --build
docker compose -f server/compose.yaml ps
# 首次 bootstrap token 只在私有文件中，不写日志
docker compose -f server/compose.yaml exec solwind cat /data/panel/manager/bootstrap-token
```

打开 http://127.0.0.1:5088，以 bootstrap token 设置新的面板密码，再在面板完成微信登录和 OneBot 端点配置。将 SolWind 与机器人后端放在同一 Docker 网络中协同运行的叠加示例见 [compose.backends.yaml](../server/deploy/examples/compose.backends.yaml)。数据卷初建时由镜像初始化为 UID/GID 1000、0700；使用 bind mount 时须提前设置同样的所有权和权限。不要对同一个数据目录同时启动两个实例。

默认只发布主机 127.0.0.1。远程访问可用 SSH 本地转发保持相同端口。要在局域网直接访问：在 `server/.env` 写 `PANEL_PUBLISH_ADDR=0.0.0.0`，并把 `media.proxy.publicBaseUrl` 设为 `http://<主机局域网地址>:5088/media/`——面板只接受与监听地址或该公共地址一致的 Host，经 Docker 端口映射时容器看不到主机地址。首次登录前可停容器后用 ConfigStore 离线写入该键。首次部署可用 PANEL_PORT=5090 改端口，容器内外保持一致；PANEL_PUBLISH_ADDR 控制主机发布地址。域名/TLS 入口通过设置 `media.proxy.publicBaseUrl` 声明可信公共地址，例如 `https://solwind.example.com/media/`，保存后重启 solwind。组合运行时从该 URL 提取 origin 传给面板，允许该域名的 Host 和精确 Origin，并为 HTTPS 开启 Secure cookie。反向代理保留原始 Host，转发 `/api/`、`/media/` 和静态页面到同一面板端口；SSE 路由关闭响应缓冲。不要依赖 X-Forwarded-* 改变信任范围。该键留空时仍按本地监听地址自动生成媒体 URL；媒体 URL 与面板入口共用 origin。

容器只保留 SOLWIND_DATA_DIR、SOLWIND_BIND、SOLWIND_PORT 三个 bootstrap 环境变量；监听值仅在新配置创建时写入 ConfigStore，已有配置由面板管理。修改已有监听端口时，同时修改面板保存值和 Compose 的 PANEL_PORT，并重启。业务配置不使用 ONEBOT_*、WECHAT_* 或旧 manager 环境变量。

容器以非 root 用户运行，根文件系统只读，只有 /data 与临时 /tmp 可写；SIGTERM 触发组合运行时与子进程关闭。健康检查只调用无需鉴权的 GET /api/session，表示面板存活，不表示微信已登录、上游可用或消息已送达。OneBot 入站端口按端点配置另行发布；默认仅发布面板/媒体端口。

## headless：连接已有 daemon

headless 使用单独的 Compose 文件，不与 managed 文件叠加。先从已有 daemon 管理者取得 API URL、账号 ID 和最小必要权限的 token；容器的 127.0.0.1 指向容器自身，URL 必须在容器网络可达，且 `ConfigStore` 对非 loopback 地址强制要求 `https://`（仅本机回环允许明文 `http://`）。不要把外部 daemon 的凭据放进环境变量或提交进仓库。

将 token 写入本机私有文件（容器 UID 1000 可读，0600），将其路径设置为 `UPSTREAM_TOKEN_PATH`（可在 `server/.env` 中配置，模板见 [server/.env.example](../server/.env.example)）。Compose 将它只读挂载至 /run/secrets/upstream-token；普通 Compose 文件 secrets 的实际权限取决于宿主文件，不能依赖 uid/mode 重映射。

```sh
export UPSTREAM_TOKEN_PATH=/secure/upstream-token
docker compose -f server/compose.headless.yaml build
# 仅离线写配置，不联系 daemon；替换 URL 与账号 ID（非 loopback 须用 https://，示例 ID 为合成值）
docker compose -f server/compose.headless.yaml run --rm --no-deps solwind \
  node deploy/configure-headless.js https://daemon:6174 wxid_fixture_account
docker compose -f server/compose.headless.yaml up -d
docker compose -f server/compose.headless.yaml exec solwind cat /data/panel/manager/bootstrap-token
```

离线初始化器使用同一 ConfigStore 校验并保存 upstream.mode/url/accountId/tokenFile。后续在面板管理配置；不要让 headless 面板切换 managed 模式，因为镜像中没有 wx。managed 与 headless 默认使用同一 Compose 项目卷名，切换前必须停止旧实例并核实数据目录绑定身份。

## 备份、搬迁与升级

先停止容器，再完整拷贝数据目录；SQLite 数据库、WAL/SHM（若存在）、config.json、密钥、panel 认证文件和 native 子目录必须一起保留。不要只复制数据库主文件，不提供 ID 导出导入。备份包含账号会话与凭据，按私有数据保管。

```sh
docker compose -f server/compose.yaml stop
# 停止后从现有容器复制完整目录
docker compose -f server/compose.yaml cp solwind:/data ./solwind-backup
```

搬家时将整个备份恢复到目标数据卷或 bind mount，并保持 UID/GID 1000 与目录 0700。升级前保留停机备份，检出目标版本并重新执行原生与 solwind 镜像构建，再 docker compose up -d --build；使用同一卷恢复配置与会话。不执行 down -v。回退需同时恢复旧镜像与相应版本备份，避免旧版本读取新版本数据。

## 自动检查与验收边界

```sh
bash server/scripts/container-smoke.sh
bash server/scripts/bundled-container-smoke.sh
```

第一项在生产依赖镜像内跑单元测试和 fake CLI 启停/重启 smoke；第二项下载并按固定 sha256 校验官方 v3.2.1 `wx` 二进制，在 `--network none` 中检查 managed 启停与状态，不登录、不发送。测试根文件系统只读，临时测试数据写 /tmp。

CI 的 build 工作流包含普通容器检查；native container 仅手动 workflow_dispatch 或正式 release 调用，均启用 BuildKit 分层缓存。目前没有 GHCR 登录/推送步骤；可在另行授权后为正式 tag 发布 solwind 的 managed/headless 镜像。

已验证（2026-11-30，GitHub Actions）：普通容器检查（镜像构建、FFmpeg 编码器检查、生产依赖镜像内单元测试与 fake CLI 启停）和 native container（下载校验 agent-wechat v3.2.1 官方 `wx`、`--network none` 下真实 daemon 启停冒烟）均通过。尚未验证：Compose 真机启动与实号登录、收发（P4-2 实号验收）。
