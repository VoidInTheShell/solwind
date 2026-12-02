<div align="center">

# SolWind

将 agent-wechat 桥接为 OneBot v11 的微信网关，内置管理面板与媒体代理。

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](server/LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524.22.1-339933?logo=nodedotjs&logoColor=white)](server/package.json)
[![Docker Compose](https://img.shields.io/badge/Docker_Compose-supported-2496ED?logo=docker&logoColor=white)](deploy/compose.yaml)
[![OneBot](https://img.shields.io/badge/OneBot-v11-555555)](docs/contract/README.md)

[快速开始](#快速开始) · [架构一览](#架构一览) · [接入后端](#接入后端) · [配置](#配置) · [常见问题](#常见问题) · [开发指南](#开发指南)

</div>

**目录**：[简介](#简介) · [功能](#功能) · [架构一览](#架构一览) · [快速开始](#快速开始) · [接入后端](#接入后端) · [配置](#配置) · [升级与备份](#升级与备份) · [常见问题](#常见问题) · [开发指南](#开发指南) · [版本与发布](#版本与发布) · [许可证](#许可证)

## 简介

[agent-wechat](https://github.com/thisnick/agent-wechat) 把个人微信变成了可编程的 HTTP/SSE 接口，而 MaiBot、Hermes、AstrBot 等机器人框架对接的是 OneBot 协议。SolWind 是两者之间的网关：它以独立的 Node.js 进程连接 agent-wechat（固定基线 `v3.2.1`），把一个微信账号的消息、媒体与操作翻译成 OneBot v11，让现有机器人框架像接 QQ 一样接入微信。管理面板（React WebUI）与媒体代理共用同一端口。

<p align="center">
  <img src="docs/images/panel-overview.png" alt="SolWind 管理面板「总览」：微信账号、微信客户端、入站管线到 OneBot 端点的整条链路，以及登录时长、消息趋势和待处理事项" width="900">
</p>

<p align="center"><sub>管理面板「总览」：一屏看清从微信到各个机器人后端的整条链路（截图使用演示数据）</sub></p>

<p align="center">
  <img src="docs/images/panel-messages.png" alt="SolWind 管理面板「消息」页：群聊里按聊天界面展示 @我的文本、名片、定位、表情、语音、视频、图片、视频号、文件、链接卡片、引用回复、合并转发、系统提示、群公告、撤回、不支持的消息，以及机器人和面板发出的消息" width="520">
</p>

<p align="center"><sub>管理面板「消息」页：按聊天界面展示各类消息，并标出每条消息投递给了哪个端点、由哪个端点或面板发出（截图使用演示数据）</sub></p>

### 特色

- **单容器开箱即用**：默认镜像内置并监管 `wx`，附带含视频与语音编码器的 FFmpeg；打开面板扫码即可登录，文本、图片、语音、视频、文件都能收发。
- **不丢消息，不重复发送**：入站事件按游标写入 SQLite，每个 OneBot 端点有自己的磁盘队列与确认，后端断线或网关重启后从断点继续投递；发送结果不确定时返回 `1504` 并只读核对，绝不自动重发。
- **原生 ID 与数字号并存**：OneBot 要求的数字号由原生 ID 按公开算法算出、可反查，换机器直接拷贝数据目录即可沿用；每条事件同时带原生 `wxid` / `@chatroom`，专用适配器据此把微信作为独立平台，不与 QQ 会话混在一起。
- **多个后端互不干扰**：一个账号可同时接多个后端，每个端点单独设置群白名单或黑名单、私聊白名单、会话类型、只响应 @、限速和动作权限（撤回、群管理、好友申请默认关闭）。
- **看得见的管理面板**：总览展示本次登录时长和消息趋势；消息页按聊天界面呈现收发记录，标出每条发送来自哪个端点，撤回的消息保留并标记；另有会话与 ID、发送记录、运行日志和调试工具。配置在面板修改，常用项置前、高级项组内折叠，大多即时生效。
- **三大框架专用适配器**：MaiBot、Hermes、AstrBot 插件在本仓库维护，内置客户端并随版本发布；MaiBot 与 Hermes 已在真实微信账号上验证收发。

### 运行方式

两种模式按部署需要二选一：

- **managed（默认）**：单容器内置并监管 `agent-wechat` 的 `wx` 进程，自动签发内部令牌，在面板直接扫码登录微信。
- **headless**：镜像不包含 `wx`（标签带 `-headless` 后缀），连接你已部署好的外部 `agent-wechat` daemon，适合已有 daemon 的环境。

> [!IMPORTANT]
> 明确边界：单进程绑定单个微信账号（不支持同进程多账号）；仅实现 OneBot v11（不做 v12）；不提供通话、表情包发送、合并转发发送和机器人回复逻辑。

## 功能

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 文本、@、引用、撤回与历史查询 | 已实现 | 支持私聊与群聊，自动拆条发送并附带原生 `wechat` 扩展字段 |
| 图片、语音、视频、文件与分享卡片 | 已实现 | 同端口 `/media/` 令牌代理；语音支持 FFmpeg 转码（默认 `mp3`） |
| 群管理与好友申请 | 已实现 | 改群名、踢人、退群、改自己群名片、同意好友申请；默认关闭，需显式授权 |
| 四种 OneBot v11 传输与独立队列 | 已实现 | `wsServer`、`wsClient`、`httpServer`、`httpPost`；每端点独立 SQLite outbox |
| Web 管理面板与调试台 | 已实现 | 总览、扫码引导、消息与发送记录、端点与过滤策略、运行日志、调试工具 |
| MaiBot / Hermes / AstrBot 适配器 | 已实现 | 仓库内维护独立插件与共用 Python 客户端，按原生 `wxid` 隔离平台 |
| 预构建容器镜像（GHCR）与一键部署 | 已验证 | Linux `amd64` 经 CI 冒烟与实机部署验证；`arm64` 仅在 CI 原生 runner 构建与冒烟测试 |
| 通话、OneBot v12、多账号同进程 | 不支持 | 超出网关边界，调用微信无对应能力的 OneBot action 返回 `1404` |

## 架构一览

```mermaid
flowchart LR
  wx(["微信服务器"])
  subgraph host["SolWind 运行环境（managed 默认同容器）"]
    daemon["agent-wechat daemon<br/>wx serve · 127.0.0.1:6174"]
    subgraph gw["SolWind 网关（server/）"]
      intake["入站管线<br/>intake / converter"]
      outbox[("SQLite 存储<br/>ID 映射 / 游标 / outbox")]
      actions["动作分发<br/>actions / policy"]
      panel["管理面板与媒体代理<br/>web/dist · /api · /media"]
    end
  end
  browser(["管理员浏览器"])
  adapters(["OneBot 后端<br/>MaiBot / Hermes / AstrBot"])

  wx <--> daemon
  daemon -->|SSE 事件流| intake
  intake --- outbox
  outbox -->|每端点独立队列| adapters
  adapters -->|OneBot 动作请求| actions
  actions -->|HTTP /v1 发送与查询| daemon
  actions --- outbox
  adapters -.->|令牌链接拉取媒体| panel
  panel <-->|同端口管理与媒体| daemon
  browser <-->|HTTP / SSE · 5088| panel
```

数据流向：微信消息经 `agent-wechat` 的 SSE 事件流进入 `intake`，完成数字 ID 映射并按端点策略写入各自的 SQLite `outbox` 后才向上游 ACK；各端点将事件推送给已连接的后端，后端通过动作分发层发送消息或查询资料。入站媒体通过同端口 `/media/` 令牌链接按需或预下载交付，浏览器通过同一端口访问管理面板。

| 组件 | 职责 | 技术栈 | 代码位置 |
| --- | --- | --- | --- |
| 网关运行时 | 上游客户端、入站管线、动作分发、策略限速、媒体代理、面板 API | Node.js 24 ESM + TypeScript + 内置 SQLite + `ws` | `server/src/` |
| 管理面板 | 首次初始化引导、微信登录、端点管理、消息/发送/日志/调试界面 | React 19 + Vite 7 + Tailwind 4 + shadcn/ui | `web/src/` |
| 部署脚本与模板 | 一键安装/升级脚本、预构建镜像 Compose 与覆盖示例 | Bash + Docker Compose v2 | `deploy/` |
| Python 客户端与适配器 | 正反 WS 客户端及 MaiBot、Hermes、AstrBot 专用插件 | Python ≥ 3.11 + `websockets` + `httpx` | `clients/python/`、`adapters/` |

## 快速开始

推荐直接使用 GHCR 预构建镜像（`ghcr.io/voidintheshell/solwind`）部署，无需在本机克隆仓库或编译 FFmpeg。平台支持：`linux/amd64` 已通过 CI 冒烟与实机部署验证；`linux/arm64` 仅在 CI 原生 runner 上完成构建与 `--network none` 冒烟测试。

前置条件：Linux（`amd64` / `arm64`）、Docker Engine 与 Docker Compose v2（`>= 2.17`）。

### 1. 一键部署（推荐）

执行安装脚本（默认安装 `managed` 单容器，面板仅绑定 `127.0.0.1:5088`）：

```bash
curl -fsSL https://github.com/VoidInTheShell/solwind/releases/latest/download/install.sh | bash
```

传参自定义目录、版本、端口或模式（在 `bash -s --` 后追加选项）：

```bash
curl -fsSL https://github.com/VoidInTheShell/solwind/releases/latest/download/install.sh | bash -s -- --port 5090
```

脚本会依次完成：检查系统架构与 Docker / Compose v2（缺少时仅提示官方安装文档并退出，显式加 `--install-docker` 才运行 `get.docker.com`）→ 下载所选版本的 `compose.yaml` 并按 `SHA256SUMS` 校验 → 以 `0600` 权限生成 `.env`（不会覆盖已有 `.env` 或数据卷，重复运行即升级）→ 创建名为 `solwind` 的共享 Docker 网络 → 拉取镜像、启动容器并等待健康检查通过，最后输出面板地址与首次初始化令牌。

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `--dir <路径>` | root 为 `/opt/solwind`，否则 `~/solwind` | 部署目录，存放 `compose.yaml` 与 `.env` |
| `--version <版本>` | 脚本所属版本或 `latest` | 指定正式版（如 `0.1.0`）、`latest` 或 `dev` |
| `--port <端口>` | `5088` | 管理面板与媒体代理共用端口 |
| `--headless` | 关闭（默认 `managed`） | 使用 `-headless` 镜像并交互收集外部 daemon 地址与令牌 |
| `--public` | 关闭（默认 `127.0.0.1`） | 绑定到 `0.0.0.0` 并自动检测本机 IPv4 写入 `media.proxy.publicBaseUrl`（明文 HTTP，公网暴露前须加 TLS 反向代理） |
| `--public-url <URL>` | 配合 `--public` 时自动检测 | 首次启动前写入 `media.proxy.publicBaseUrl`；位于 TLS 反向代理之后时须填 `https://` 地址（如 `https://solwind.example.com`），可单独使用而保持 `127.0.0.1` 绑定 |
| `--install-docker` | 关闭 | 缺少 Docker 时自动运行官方 `get.docker.com` 安装脚本 |
| `--uninstall` | — | 停止并移除容器，保留数据卷 `solwind-data` 与 `.env` |
| `--purge` | — | 停止容器并永久删除数据卷与配置（需确认或加 `--yes`） |
| `--yes` / `-y` | 关闭 | 非交互模式，跳过确认提示 |

### 2. 完成首次引导

脚本启动成功时会打印一次性初始化令牌（仅写入容器内私有文件 `/data/panel/manager/bootstrap-token`，不写入日志）。

> [!WARNING]
> 初始化令牌在设置完管理密码后会自动删除；默认仅监听 `127.0.0.1`，远程主机请使用 SSH 端口转发（`ssh -N -L 5088:127.0.0.1:5088 <user>@<server>`），不要将明文 HTTP 面板直接暴露到公网，也不要将同一数据目录同时挂载给多个实例。

在浏览器打开 `http://127.0.0.1:5088`，按页面三步引导完成初始化：

1. **设置管理密码**：填入初始化令牌，设置至少 12 位字符的管理密码。
2. **扫码登录微信**：使用手机微信扫描页面二维码并在手机上确认；首次登录需等待联系人和群同步完成。
3. **进入管理面板**：总览页显示微信账号「在线」且出现昵称与 `self_id`，即表示网关就绪。

### 3. 用 Compose 手动部署（预构建镜像）

如果不使用一键脚本，可从 [Releases](https://github.com/VoidInTheShell/solwind/releases) 下载 `compose.yaml` 与 `SHA256SUMS`（或使用仓库内的 [deploy/compose.yaml](deploy/compose.yaml)），校验后写入 `.env` 启动：

```bash
mkdir -p ~/solwind && cd ~/solwind
curl -fsSLO https://github.com/VoidInTheShell/solwind/releases/latest/download/compose.yaml
curl -fsSLO https://github.com/VoidInTheShell/solwind/releases/latest/download/SHA256SUMS
grep ' compose\.yaml$' SHA256SUMS | sha256sum -c -
curl -fsSLo .env https://raw.githubusercontent.com/VoidInTheShell/solwind/HEAD/deploy/.env.example   # 带注释说明，按需修改
chmod 600 .env
docker compose pull && docker compose up -d
docker compose exec solwind cat /data/panel/manager/bootstrap-token
```

headless 模式、反向代理与从源码构建见 [部署指南](docs/deploy.md) 与下方 [从源码构建](#从源码构建)。

下一步：[接入后端](#接入后端) · [配置](#配置)

## 接入后端

### 1. 在面板创建 OneBot 端点

进入管理面板的「OneBot 端点」页面，为每个机器人后端创建一个独立端点（互不抢消息，各自维护投递队列与权限）：

| 端点类型 | 方向 | 适用场景与约束 |
| --- | --- | --- |
| `wsServer` | SolWind 监听，后端连入 | 推荐用于同机或同 Docker 网络部署；监听 `0.0.0.0` 时必须设置访问令牌 |
| `wsClient` | SolWind 主动连接后端 | 反向 WS；本机、局域网与共享 Docker 网络可直接使用 `ws://`，公网地址建议使用 `wss://` |
| `httpServer` | SolWind 监听 HTTP API | 仅提供 HTTP 动作调用（可按需勾选同时启用 WebSocket） |
| `httpPost` | SolWind 向后端 POST 上报 | Webhook 上报，支持 HMAC `X-Signature` 与 Bearer 令牌；本机与内网可用 `http://`，公网地址建议使用 `https://` |

创建端点时建议同时完成基础配置：用 `openssl rand -hex 32` 生成独立访问令牌；先将 `endpoints[].policy.inbound.groupMode` 设为 `allowlist` 仅放行测试群（`example@chatroom`）；开启私聊时配置 `privateAllowlist`（空名单表示允许所有私聊，不是拒绝所有）；撤回、群管理与好友申请默认关闭，按需开启。

### 2. 加入 `solwind` 网络并安装适配器

`compose.yaml` 默认创建名为 `solwind` 的共享 Docker 网络。同机运行的后端容器只需在自己的 Compose 文件中以 `external: true` 加入 `solwind` 网络，即可直接通过 `ws://solwind:<端口>` 连接 `wsServer` 端点，并通过 `http://solwind:5088/media/` 拉取媒体，无需把 OneBot 端口暴露到宿主机。跨主机或宿主机直连的后端，可参考 [deploy/compose.override.example.yaml](deploy/compose.override.example.yaml) 在 `compose.override.yaml` 中发布端点端口。

本仓库的专用适配器都内置客户端，按原生 `wxid` / `@chatroom` 保存会话与权限。每次发布正式版时，三个适配器会自动镜像到各自独立的仓库，且镜像仓库的 `main` 分支始终指向最新正式版（`dev` 提交不会同步到镜像）。以下以 `ws://solwind:3001` 为例（替换为面板实际端口与令牌）：

**MaiBot**：在部署实际挂载的 `plugins/` 目录下克隆独立镜像仓库（也可从 [Releases](https://github.com/VoidInTheShell/solwind/releases) 下载 `solwind-adapter-maibot-<ver>.zip` 解压到 `plugins/wechat_adapter/`，保留 `_vendor/`）：

```sh
cd <MaiBot部署目录>/plugins
git clone --branch v<ver> https://github.com/VoidInTheShell/solwind-adapter-maibot
```

在该插件目录写入 `config.toml` 并重启 MaiBot：

```toml
[plugin]
enabled = true
config_version = "1.0.0"
[client]
url = "ws://solwind:3001"
access_token = "REPLACE_WITH_ENDPOINT_TOKEN"
connection_id = "wechat-primary"
```

详见 [MaiBot 说明](adapters/maibot/wechat_adapter/README.md)。

**Hermes（>=0.22.5）**：从独立镜像仓库安装（保留 `.git`，后续可直接 `plugins update` 跟随正式版升级）：

```sh
hermes plugins install VoidInTheShell/solwind-adapter-hermes --enable --yes-deps
# 升级到最新正式版
hermes plugins update wechat-onebot-platform
```

备选：从主仓库子目录固定 40 位提交 SHA 安装（从 Release notes 取 SHA，不支持 `plugins update`）：

```sh
hermes plugins install VoidInTheShell/solwind#adapters/hermes/wechat_onebot --ref <commit-sha> --yes-deps --enable
```

在所属 Hermes profile 的 `config.yaml` 添加：

```yaml
platforms:
  wechat_onebot:
    enabled: true
    extra:
      mode: forward
      url: ws://solwind:3001
      require_mention: true
      allowed_groups: ["fixture@chatroom"]
```

在同一 profile 的 `.env` 写入 `WECHAT_ONEBOT_ACCESS_TOKEN=REPLACE_WITH_ENDPOINT_TOKEN` 与 `WECHAT_ONEBOT_ALLOWED_USERS=wxid_fixture_operator`，然后执行 `hermes gateway restart`。不要再单独执行 `hermes plugins enable`；详见 [SETUP](adapters/hermes/wechat_onebot/SETUP.md)。

**AstrBot**：在 AstrBot 插件管理中直接填写独立镜像仓库地址 `https://github.com/VoidInTheShell/solwind-adapter-astrbot` 安装（备选：从 [Releases](https://github.com/VoidInTheShell/solwind/releases) 下载 `solwind-adapter-astrbot-<ver>.zip` 上传安装），重启后新建 `wechat_onebot` 平台实例：

```json
{"id":"wechat-main","type":"wechat_onebot","enable":true,"mode":"forward","url":"ws://solwind:3001","token":"REPLACE_WITH_ENDPOINT_TOKEN"}
```

保存并重启 AstrBot，保持实例 `id` 稳定。详见 [AstrBot 说明](adapters/astrbot/astrbot_plugin_wechat_onebot/ENABLE.md)。

### 3. 确认接入成功

面板「OneBot 端点」显示后端已连接，后端完成 `get_version_info` 与能力发现且日志无鉴权或平台不匹配错误，即链路就绪。用白名单私聊或在允许的群 @ 机器人，面板出现事件与发送记录且手机收到回复即确认成功。MaiBot 与 Hermes 的实号后端 E2E 已于 2026-11-30 验证；AstrBot 目前仅声明假网关自动测试通过。完整适配器文档见 [adapters/README.md](adapters/README.md)，多容器叠加示例见 [compose.backends.yaml](server/deploy/examples/compose.backends.yaml)。

## 配置

### 配置来源

- **运行期配置（权威来源）**：保存在 `<dataDir>/config.json`（共 111 项配置键：全局 54、端点 51、界面偏好 6；其中 12 项部署路径与只读状态不在设置表单中展示），在面板「设置」和「OneBot 端点」修改，多数热生效；监听地址、端口与上游模式改动需要重启。
- **环境变量（仅部署编排与首次引导）**：不再读取旧原型的 `ONEBOT_*`、`WECHAT_*` 或 `MANAGER_*` 变量。

### 环境变量

| 变量名 | 默认值 | 适用范围 | 说明 |
| --- | --- | --- | --- |
| `SOLWIND_VERSION` | `latest` | 预构建 Compose | GHCR 镜像版本标签（如 `0.1.0`、`0.1`、`latest`、`dev`） |
| `SOLWIND_IMAGE_SUFFIX` | 空（headless 为 `-headless`） | 预构建 Compose | 镜像变体后缀，managed 留空，headless 设为 `-headless` |
| `SOLWIND_IMAGE` | 空 | 预构建 Compose / 脚本 | 覆盖完整镜像引用（用于本地测试镜像，设置后脚本跳过 `pull`） |
| `SOLWIND_NETWORK` | `solwind` | Compose | 共享 Docker 网络名，同机后端以 `external: true` 加入 |
| `PANEL_PUBLISH_ADDR` | `127.0.0.1` | Compose | 宿主机面板发布地址；局域网直连或反代外置时可改为 `0.0.0.0` |
| `PANEL_PORT` | `5088` | Compose | 面板与媒体代理端口，容器内外保持一致；仅首次建库时写入配置 |
| `SOLWIND_TAG` | `local` / `headless` | 源码构建 Compose | 源码构建镜像标签（`server/compose.yaml`） |
| `UPSTREAM_TOKEN_PATH` | 无（headless 必填） | headless | 宿主机外部 daemon 令牌文件路径（`0600`，容器 UID 1000 可读） |
| `SOLWIND_DATA_DIR` / `SOLWIND_BIND` / `SOLWIND_PORT` | `/data` / `0.0.0.0` / `5088` | 首次初始化 / 源码 | 数据目录与首次生成 `config.json` 的监听参数 |

完整模板见 [deploy/.env.example](deploy/.env.example)（一键部署 / 预构建镜像）、[server/.env.example](server/.env.example)（从源码构建）与 [deploy/compose.override.example.yaml](deploy/compose.override.example.yaml)。

### 常用运行期配置项

| 配置键 | 默认值 | 生效方式 | 说明 |
| --- | --- | --- | --- |
| `manager.allowedHosts` | 空 | 热生效 | 允许访问管理面板的局域网 IP、域名或完整反代地址（如 `192.0.2.10:5088`、`https://solwind.example.com`），保存后立即生效 |
| `media.proxy.publicBaseUrl` | 自动推导 | 热生效 | 后端访问媒体的公共前缀（如 `http://solwind:5088/media/`）；显式填写时其 origin 同样被面板信任并热生效 |
| `media.proxy.tokenTtlSeconds` | `3600` | 热生效 | 媒体令牌链接有效期（秒），期内可重复读取 |
| `media.voice.transcodeFormat` | `mp3` | 热生效 | 入站语音转码格式（`mp3` / `wav` / `ogg` / `amr` / `raw`） |
| `media.download.when` | `before_push` | 热生效 | `before_push` 推送前等待下载完成；`on_request` 按需拉取 |
| `idMapping.messageRetentionDays` | `30` | 热生效 | 消息数字 ID 映射保留天数（1–365）；用户与群映射永久保留 |
| `endpoints[].outbox.maxMB` | `1024` | 热生效 | 单端点离线队列磁盘上限（MB），满时默认丢弃最旧事件而不阻塞其他端点 |

### 固定内置行为

以下行为为网关固定策略，不再作为设置项暴露：

- **发送结果待确认返回码固定为 `1504`**：发送超过等待时间仍未收到确认时，不自动重发，而是返回 `1504` 并保持处理中或进入「发送记录」人工核对，机器人可通过 `wechat_get_send_status` 查询最终状态。
- **媒体下载链接在有效期内可重复读取**：不采用一次性失效链接，避免机器人检查文件头或重试拉取失败；图片消息段的 `file` 字段固定与下载链接一致。
- **数字 ID 确定性哈希并持久化**：用户与群号固定映射至 `[1000000000, 2147483647)`，撞号顺延并落库；迁移实例时直接拷贝整个 `/data` 目录即可完整保留编号。
- **游标断档保护与落盘确认**：上游事件游标过期时固定暂停入站，须在面板「微信客户端」页点击「跳到最新」人工确认恢复；每条入站消息固定在写入全部目标端点离线队列后再向上游确认。
- **面板防暴力破解**：连续输错管理密码 5 次后固定锁定 15 分钟。

反向代理、局域网直连、headless 离线初始化与安全加固细则见 [部署指南](docs/deploy.md)。

## 升级与备份

### 升级

先停机备份数据卷，再选择以下任一方式升级（均复用原 `solwind-data` 数据卷，不丢失配置与微信会话）：

- **重跑一键脚本**（不覆盖已有 `.env` 里的端口/绑定设置，仅更新版本并拉取重启）：
  ```bash
  curl -fsSL https://github.com/VoidInTheShell/solwind/releases/latest/download/install.sh | bash
  ```
- **手动 Compose 升级**：在部署目录执行 `docker compose pull && docker compose up -d`。如需锁定特定版本，在 `.env` 中固定 `SOLWIND_VERSION=0.1.0`（或传 `--version 0.1.0`）。

### 备份

所有持久状态集中在数据目录 `/data`（命名卷 `solwind-data`）：`/data/solwind.sqlite`（含 `-wal`/`-shm`）、`/data/config.json`、`/data/media-token-key`、`/data/db-id`、`/data/panel/` 与 `/data/native/`。不提供单独的 ID 导出导入；备份或搬迁时**先停容器，再完整拷贝整个 `/data` 目录**：

```bash
cd ~/solwind
docker compose stop
docker compose cp solwind:/data ./solwind-backup
```

> [!CAUTION]
> 备份目录包含微信登录会话与密钥，请按私有敏感数据保管。升级时不要执行 `docker compose down -v` 或 `install.sh --purge`；恢复到新环境须保持归属 UID/GID `1000` 与权限 `0700`，详见 [部署指南](docs/deploy.md)。

## 常见问题

<details>
<summary>面板提示微信客户端不可用（daemon_unavailable 或已停止）</summary>

**原因**：managed 模式下内置 `wx` 尚未就绪、启动失败或数据目录权限不对；headless 模式下外部 daemon 不可达、URL 协议不合规或令牌文件无权限。

**处理**：
- 查看日志（面板「运行日志」或部署目录内执行 `docker compose logs solwind`）。
- managed 模式确认数据目录归属 UID/GID `1000`、权限 `0700`，且未对同一目录启动两个实例；可在面板「微信客户端」点击重启。
- headless 模式确认 `UPSTREAM_TOKEN_PATH` 文件对容器 UID `1000` 可读，且 `upstream.url` 在容器网络可达（非本机地址须为 `https://`）。

</details>

<details>
<summary>首次扫码登录后长时间停留在“正在同步联系人和群”</summary>

**原因**：手机确认登录后，`agent-wechat` 需拉取联系人与群列表；好友和群较多时可能持续数分钟，期间面板会等待 `contactSyncReady` 就绪。

**处理**：保持容器运行并等待同步完成，不要反复重启或重复扫码；可在「运行日志」或「微信客户端」查看状态。

</details>

<details>
<summary>后端无法下载图片、语音或文件（媒体链接不可达）</summary>

**原因**：`media.proxy.publicBaseUrl` 留空时按监听地址推导链接；跨容器或跨主机场景下 `127.0.0.1` 在后端侧不可达。

**处理**：在面板「设置 › 消息与媒体」将 `media.proxy.publicBaseUrl` 设为后端可达地址（同 `solwind` 网络填 `http://solwind:5088/media/`，反代填 `https://solwind.example.com/media/`），保存后立即生效。

</details>

<details>
<summary>局域网或反向代理访问管理面板返回 403 host_rejected</summary>

**原因**：管理面板校验 `Host` 与 `Origin`，默认仅允许监听地址与 `localhost` / `127.0.0.1`。

**处理**：在 `.env` 设置 `PANEL_PUBLISH_ADDR=0.0.0.0`（本机反代可保持 `127.0.0.1`），在面板「设置 › 安全与访问」的“允许访问面板的域名或地址”（`manager.allowedHosts`）中填入实际访问的地址（如 `192.0.2.10:5088` 或 `https://solwind.example.com`），保存后立即生效，无需修改媒体地址或重启；反代须保留原始 `Host` 并对 SSE 路由关闭响应缓冲，详见 [部署指南](docs/deploy.md)。

</details>

<details>
<summary>语音转码或发送视频报编码器错误（voice_transcode_failed / media_encoder_unavailable）</summary>

**原因**：语音转码依赖 `pcm_s16le`、`libmp3lame`、`libopus`、`libopencore_amrnb`，视频发送依赖 `ffprobe` 与 `libx264` / `aac`。

**处理**：优先使用预构建 Docker 镜像（内置从源码编译并校验过全部编码器的 FFmpeg 7.1.3）；源码运行时请安装完整 FFmpeg/ffprobe。

</details>

## 开发指南

### 环境要求

- Node.js `>=24.22.1`（当前 CI 与开发基线为 `24.22.3`，使用原生 TypeScript 类型剥离）。
- Python `>=3.11`（仅修改 `clients/python/` 或 `adapters/` 时需要）。

### 目录结构

```text
.
├── deploy/      # 一键安装脚本（install.sh）、预构建镜像 compose.yaml 与覆盖示例
├── server/      # Node.js 24 网关运行时、SQLite 存储、面板后端、Dockerfile 与源码 Compose
├── web/         # React 19 + Vite 管理面板前端源码
├── clients/     # 共用 Python OneBot v11 客户端（clients/python/）
├── adapters/    # MaiBot、Hermes、AstrBot 后端适配器插件与打包脚本
├── docs/        # 部署指南、发布流程、冻结契约与界面交互规范
└── scripts/     # 版本计算（version.mjs）与正式发布脚本（release.sh）
```

### 从源码构建

如需从本仓库源码自行构建 managed 镜像（仓库根目录执行，需 Docker Buildx 与 Compose 2.17+）：

```bash
git clone https://github.com/VoidInTheShell/solwind.git
cd solwind
bash server/scripts/build-native.sh
cp server/.env.example server/.env   # 可选，按需调整端口与发布地址
docker compose -f server/compose.yaml up -d --build
docker compose -f server/compose.yaml exec solwind cat /data/panel/manager/bootstrap-token
```

更多本地构建与 headless 源码部署说明见 [部署指南](docs/deploy.md)。

### 常用开发命令

服务端类型检查、语法校验与测试（全部使用假上游与假后端，不连真实微信）：

```bash
cd server && npm ci && npm run typecheck && npm run check && npm test
```

前端类型检查与构建：

```bash
cd web && npm ci && npx tsc --noEmit && npx vite build
```

容器隔离冒烟检查（仓库根目录执行）：

```bash
bash server/scripts/container-smoke.sh
bash server/scripts/bundled-container-smoke.sh
```

双账号实号端到端验证驱动位于 [server/scripts/e2e-real/README.md](server/scripts/e2e-real/README.md)。开发分支、契约只读边界与设计约定见 [AGENTS.md](AGENTS.md)、[server/AGENTS.md](server/AGENTS.md) 与 [契约总览](docs/contract/README.md)。

## 版本与发布

日常集成在 `dev` 分支进行，推送后由 GitHub Actions 自动测试、构建多架构（`linux/amd64`、`linux/arm64`）GHCR 镜像（`dev`、`<基线>-dev.<N>` 及 `-headless` 变体）并发布预发布版本 `v<基线>-dev.<N>`（自动清理旧预发布与旧 `*-dev.*` 镜像，保留最近 20 个）。确认稳定后使用 `scripts/release.sh` 快进 `main` 并打正式 tag `vX.Y.Z`，自动发布 GHCR 正式标签（`X.Y.Z`、`X.Y`、`latest` 及 `-headless` 变体）、源码包、适配器 ZIP、`install.sh`、`compose.yaml` 与 `SHA256SUMS`。完整流程见 [分支、版本与发布](docs/release.md)。

## 许可证

- **本仓库**：除下面单独说明的目录外，均为 MIT License，见 [LICENSE](LICENSE)（含 `server/`、`web/`、`deploy/`、`clients/python/`、Hermes 与 AstrBot 适配器）。
- **MaiBot 适配器（`adapters/maibot/wechat_adapter/`）**：[GPL-3.0-or-later](adapters/maibot/wechat_adapter/LICENSE)，衍生自 MaiBot-SnowLuma-Adapter 1.1.13，保留原作者署名与许可。
- **Docker 镜像内附 FFmpeg 7.1.3**：启用 `--enable-gpl --enable-version3 --enable-libx264`，按 GPLv3 作为独立进程运行，不与 SolWind 链接；对应源码压缩包与 GPLv3 许可文本随镜像保存在 `/opt/ffmpeg/share/doc`。
- **managed 镜像内附 `agent-wechat v3.2.1`（`wx`）**：取自上游公开 MIT 发布版本并校验 sha256，对应许可证与第三方声明随镜像保存在 `/usr/share/doc/agent-wechat-native`。
