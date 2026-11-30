<div align="center">

# SolWind

将 agent-wechat 桥接为 OneBot v11 的微信网关，内置管理面板与媒体代理。

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](server/LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524.22.1-339933?logo=nodedotjs&logoColor=white)](server/package.json)
[![Docker Compose](https://img.shields.io/badge/Docker_Compose-supported-2496ED?logo=docker&logoColor=white)](server/compose.yaml)
[![OneBot](https://img.shields.io/badge/OneBot-v11-555555)](docs/contract/README.md)

[快速开始](#快速开始) · [架构一览](#架构一览) · [接入后端](#接入后端) · [配置](#配置) · [常见问题](#常见问题) · [开发指南](#开发指南)

</div>

**目录**：[简介](#简介) · [功能](#功能) · [架构一览](#架构一览) · [快速开始](#快速开始) · [接入后端](#接入后端) · [配置](#配置) · [升级与备份](#升级与备份) · [常见问题](#常见问题) · [开发指南](#开发指南) · [版本与发布](#版本与发布) · [许可证](#许可证)

## 简介

[agent-wechat](https://github.com/thisnick/agent-wechat) 把个人微信变成了可编程的 HTTP/SSE 接口，而 MaiBot、Hermes、AstrBot 等机器人框架对接的是 OneBot 协议。SolWind 是两者之间的网关：它以独立的 Node.js 进程连接 agent-wechat（固定基线 `v3.2.1`），把一个微信账号的消息、媒体与操作翻译成 OneBot v11，让现有机器人框架像接 QQ 一样接入微信。管理面板（React WebUI）与媒体代理共用同一端口。

### 特色

- **单容器开箱即用**：默认镜像内置并监管 `wx`，附带含视频与语音编码器的 FFmpeg；打开面板扫码即可登录，文本、图片、语音、视频、文件都能收发。
- **不丢消息，不重复发送**：入站事件按游标写入 SQLite，每个 OneBot 端点有自己的磁盘队列与确认，后端断线或网关重启后从断点继续投递；发送结果不确定时返回 `1504` 并只读核对，绝不自动重发。
- **原生 ID 与数字号并存**：OneBot 要求的数字号由原生 ID 按公开算法算出、可反查，换机器直接拷贝数据目录即可沿用；每条事件同时带原生 `wxid` / `@chatroom`，专用适配器据此把微信作为独立平台，不与 QQ 会话混在一起。
- **多个后端互不干扰**：一个账号可同时接多个后端，每个端点单独设置群白名单或黑名单、私聊白名单、会话类型、只响应 @、限速和动作权限（撤回、群管理、好友申请默认关闭）。
- **看得见的管理面板**：总览展示本次登录时长和消息趋势；消息页按聊天界面呈现收发记录，标出每条发送来自哪个端点，撤回的消息保留并标记；另有会话与 ID、发送记录、运行日志和调试工具。147 项配置都在面板修改，大多即时生效。
- **三大框架专用适配器**：MaiBot、Hermes、AstrBot 插件在本仓库维护，内置客户端并随版本发布；MaiBot 与 Hermes 已在真实微信账号上验证收发。

### 运行方式

两种模式按部署需要二选一：

- **managed（默认）**：单容器内置并监管 `agent-wechat` 的 `wx` 进程，自动签发内部令牌，在面板直接扫码登录微信。
- **headless**：镜像不包含 `wx`，连接你已部署好的外部 `agent-wechat` daemon，适合已有 daemon 的环境。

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
| 容器镜像与假上游自动化测试 | 已验证 | GitHub Actions Linux `amd64` 覆盖单测、FFmpeg 编码器及 `--network none` 打包冒烟 |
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
| Python 客户端 | 正反 WS 连接、平台校验、稳定幂等键、`1504` 状态轮询与媒体辅助 | Python ≥ 3.11 + `websockets` + `httpx` | `clients/python/` |
| 后端适配器 | 将 SolWind 接入 MaiBot、Hermes、AstrBot，保留原生微信 ID | Python 插件 | `adapters/` |

## 快速开始

以下为推荐的 **managed 单容器** 部署流程，所有命令均在仓库根目录执行。如需连接外部已有 daemon（headless 模式），见 [部署指南](docs/deploy.md)。

### 前置条件

- Docker Engine、Docker Buildx、Docker Compose 2.17+（需要支持 `additional_contexts`）。
- CI 验证平台为 Linux `amd64`；`Dockerfile.native` 也提供了 `arm64` 预编译包校验，其他架构尚未验收。

### 1. 获取代码并准备原生制品

克隆仓库并导出官方 `agent-wechat v3.2.1` 预编译 `wx` 与许可声明到 `.native-artifact/`（按 `Dockerfile.native` 中固定的 sha256 校验）：

```bash
git clone https://github.com/VoidInTheShell/solwind.git
cd solwind
bash server/scripts/build-native.sh
```

### 2. 可选环境配置

如只需在本机默认端口 `5088` 启动，可直接跳过本步；如需调整监听端口或发布地址，复制示例文件后修改：

```bash
cp server/.env.example server/.env
```

### 3. 构建并启动容器

```bash
docker compose -f server/compose.yaml up -d --build
docker compose -f server/compose.yaml ps
```

### 4. 获取初始化令牌并完成首次引导

读取首次启动自动生成的初始化令牌（仅写入私有文件，不输出到日志）：

```bash
docker compose -f server/compose.yaml exec solwind cat /data/panel/manager/bootstrap-token
```

> [!WARNING]
> 该初始化令牌在设置完管理密码后会自动删除；请勿将同一数据目录同时挂载给多个 SolWind 实例。

在浏览器打开 `http://127.0.0.1:5088`，按页面三步引导完成初始化：

1. **设置管理密码**：填入上一步获取的初始化令牌，并设置至少 12 位字符的管理密码。
2. **扫码登录微信**：使用手机微信扫描页面二维码并在手机上确认登录；首次登录需等待联系人和群同步完成。
3. **进入管理面板**：总览页显示微信账号「在线」且出现昵称与 `self_id`，即表示网关就绪。

下一步：[接入后端](#接入后端) · [配置](#配置)

## 接入后端

### 1. 在面板创建 OneBot 端点

进入管理面板的「OneBot 端点」页面，为每个机器人后端创建一个独立端点（互不抢消息，各自维护投递队列与权限）：

| 端点类型 | 方向 | 适用场景与约束 |
| --- | --- | --- |
| `wsServer` | SolWind 监听，后端连入 | 推荐用于同机或同 Docker 网络部署；监听 `0.0.0.0` 时必须设置访问令牌 |
| `wsClient` | SolWind 主动连接后端 | 反向 WS；非本机（非 loopback）目标地址强制要求 `wss://` |
| `httpServer` | SolWind 监听 HTTP API | 仅提供 HTTP 动作调用（可按需勾选同时启用 WebSocket） |
| `httpPost` | SolWind 向后端 POST 上报 | Webhook 上报，支持 HMAC `X-Signature`；非本机目标地址强制要求 `https://` |

创建端点时建议同时完成三项基础配置：

- **访问令牌**：用 `openssl rand -hex 32` 等方式生成独立随机令牌，填在端点与后端两端。
- **群过滤**：先将 `endpoints[].policy.inbound.groupMode` 设为 `allowlist`，在白名单中填写测试群的原生 ID（形如 `example@chatroom`，可在面板「会话与 ID」复制）。
- **私聊过滤**：开启 `endpoints[].policy.inbound.privateEnabled`，在 `endpoints[].policy.inbound.privateAllowlist` 填入允许的原生用户 ID（如 `wxid_fixture_operator`）；空名单表示允许所有私聊，不是拒绝所有。
- **权限策略**：发送类动作默认开启；撤回、群管理与好友申请默认关闭，按需单独启用。

### 2. 安装并配置后端适配器

本仓库的专用适配器都内置客户端，按原生 `wxid` / `@chatroom` 保存会话与权限。下面统一使用刚创建的 `wsServer` 端点 `ws://solwind:3001` 作示例，替换为面板显示的实际端口、路径和同一令牌；后端容器必须能访问该地址（例如放入同一个 Docker 网络），容器里的 `127.0.0.1` 只指向自身。

**MaiBot**：从 [Releases](https://github.com/VoidInTheShell/solwind/releases) 下载 `solwind-adapter-maibot-<ver>.zip`，解压内容到部署实际挂载的 `plugins/wechat_adapter/`（也可复制仓库同名目录，保留 `_vendor/`），在其中写入 `config.toml`：

```toml
[plugin]
enabled = true
config_version = "1.0.0"
[client]
url = "ws://solwind:3001"
access_token = "REPLACE_WITH_ENDPOINT_TOKEN"
connection_id = "wechat-primary"
```

MaiBot 自动安装 manifest 声明的普通依赖，无需另装客户端或设置 Python 路径；`adapter_policy.toml` 默认无需增加条目。配置后重启 MaiBot，保持 `connection_id` 稳定。详见 [MaiBot 说明](adapters/maibot/wechat_adapter/README.md)。

**Hermes（>=0.22.5）**：从 Release notes 取 **40 位提交 SHA** 替换占位符，执行：

```sh
hermes plugins install VoidInTheShell/solwind#adapters/hermes/wechat_onebot --ref <commit-sha> --yes-deps --enable
# 升级使用新 SHA
hermes plugins install VoidInTheShell/solwind#adapters/hermes/wechat_onebot --force --ref <new-commit-sha> --yes-deps --enable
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

在同一 profile 的 `.env` 写入：

```dotenv
WECHAT_ONEBOT_ACCESS_TOKEN=REPLACE_WITH_ENDPOINT_TOKEN
WECHAT_ONEBOT_ALLOWED_USERS=wxid_fixture_operator
```

配置后执行 `hermes gateway restart`（Docker 部署按原方式重启 gateway 容器）。不要再单独执行 `hermes plugins enable`，它会把工具集加入其他平台；若已泄漏，对每个平台执行 `hermes tools disable wechat_onebot --platform <p>`，微信侧执行 `hermes tools disable qq --platform wechat_onebot`。子目录安装升级不用 `hermes plugins update`（v0.22.5 无交互会拒绝），也不用 tree URL 或 `@tag`。v0.22.5 必须使用包含 `connect(is_reconnect=True)` 修复的适配器；反向 WS 和完整权限配置见 [SETUP](adapters/hermes/wechat_onebot/SETUP.md)。

**AstrBot**：下载 `solwind-adapter-astrbot-<ver>.zip`，在插件管理上传 ZIP 或填写资产下载 URL；也可复制到部署的 `data/plugins/astrbot_plugin_wechat_onebot/`，在 AstrBot Python 环境运行 `python -m pip install -r data/plugins/astrbot_plugin_wechat_onebot/requirements.txt`。重启 AstrBot 后创建类型为 `wechat_onebot` 的消息平台，填写：

```json
{"id":"wechat-main","type":"wechat_onebot","enable":true,"mode":"forward","url":"ws://solwind:3001","token":"REPLACE_WITH_ENDPOINT_TOKEN"}
```

保存并重启 AstrBot，使用原生微信 ID 配置管理员和权限，保持实例 `id` 稳定。反向连接及媒体配置见 [AstrBot 说明](adapters/astrbot/astrbot_plugin_wechat_onebot/ENABLE.md)。

### 3. 确认接入成功

面板「OneBot 端点」显示后端已连接；后端加载独立微信平台并完成 `get_version_info` / 能力发现，日志无客户端导入、鉴权或平台不匹配错误，表示链路就绪。用白名单测试私聊或在允许的群中 @ 机器人，面板应出现对应事件与发送记录，后端应建立原生微信 ID 的会话并处理回复；在手机实际收到才确认收件成功。Hermes 群聊默认必须 @；同时检查网关白名单与框架自己的权限。

MaiBot 与 Hermes 的实号后端 E2E 已于 2026-11-30 验证；AstrBot 目前仅声明假网关自动测试通过。后端无法连接时先检查端点端口/路径、令牌和容器网络；收不到私聊检查 `privateAllowlist`，媒体失败检查 `media.proxy.publicBaseUrl` 是否从后端可达。

完整安装命令、Release ZIP 获取与升级步骤见 [后端适配器总览](adapters/README.md)。若使用 Docker Compose 将 SolWind 与后端部署在同一网络中，可参考叠加模板 [compose.backends.yaml](server/deploy/examples/compose.backends.yaml)。

## 配置

### 配置来源

- **运行期配置（权威来源）**：保存在数据目录 `<dataDir>/config.json`（共 147 项配置），通过管理面板的「设置」和「OneBot 端点」修改。大多数项支持热生效，监听地址、端口与上游模式改动需要重启。
- **环境变量（仅启动引导与 Compose 编排）**：容器和本地启动不再读取旧原型的 `ONEBOT_*`、`WECHAT_*` 或 `MANAGER_*` 变量。

### 环境变量

| 变量名 | 默认值 | 适用范围 | 说明 |
| --- | --- | --- | --- |
| `SOLWIND_TAG` | `local` / `headless` | Compose | 镜像标签；managed 默认 `local`，headless 默认 `headless` |
| `PANEL_PUBLISH_ADDR` | `127.0.0.1` | Compose | 宿主机面板发布地址；局域网访问可改为 `0.0.0.0` |
| `PANEL_PORT` | `5088` | Compose | 面板与媒体代理端口，容器内外保持一致；仅首次建库时写入配置 |
| `UPSTREAM_TOKEN_PATH` | 无（headless 必填） | headless Compose | 宿主机外部 daemon 令牌文件路径（建议 `0600`），只读挂载至 `/run/secrets/upstream-token` |
| `SOLWIND_DATA_DIR` | `/data`（源码 `./data`） | 容器 / 源码 | 私有数据目录路径 |
| `SOLWIND_BIND` | `0.0.0.0`（容器） | 首次初始化 | 首次生成 `config.json` 时的面板监听地址 |
| `SOLWIND_PORT` | `5088`（容器） | 首次初始化 | 首次生成 `config.json` 时的面板端口 |

完整模板见 [server/.env.example](server/.env.example)。

### 常用运行期配置项

| 配置键 | 默认值 | 生效方式 | 说明 |
| --- | --- | --- | --- |
| `media.proxy.publicBaseUrl` | 自动推导 | 热生效 / 重启 | 后端访问媒体的公共前缀（如 `http://solwind:5088/media/`）；同时作为面板外部 Host/Origin 白名单（此项需重启生效） |
| `media.proxy.tokenTtlSeconds` | `3600` | 热生效 | 媒体令牌链接有效期（秒），期内可重复读取 |
| `media.voice.transcodeFormat` | `mp3` | 热生效 | 入站语音转码格式（`mp3` / `wav` / `ogg` / `amr` / `raw`） |
| `media.download.when` | `before_push` | 热生效 | `before_push` 推送前等待下载完成；`on_request` 按需拉取 |
| `idMapping.messageRetentionDays` | `30` | 热生效 | 消息数字 ID 映射保留天数（1–365）；用户与群映射永久保留 |
| `endpoints[].outbox.maxMB` | `1024` | 热生效 | 单端点离线队列磁盘上限（MB），满时默认丢弃最旧事件而不阻塞其他端点 |

反向代理、局域网直连、headless 离线初始化与安全加固细则见 [部署指南](docs/deploy.md)。

## 升级与备份

SolWind 所有持久状态都集中在数据目录 `/data`（默认命名卷 `solwind-data`）：

| 路径 | 内容 | 需要备份 |
| --- | --- | --- |
| `/data/solwind.sqlite`（含 `-wal` / `-shm`） | ID 映射、事件游标、各端点 outbox、发送意图与面板账本 | 是 |
| `/data/config.json` | 全局与端点配置 | 是 |
| `/data/media-token-key`、`/data/db-id` | 媒体令牌密钥与消费者标识 | 是 |
| `/data/panel/` | 面板密码散列与认证数据 | 是 |
| `/data/native/` | managed 模式下内置 `wx` 的登录凭据与账号资料 | 是 |

不提供单独的 ID 导出导入；备份或迁移时**先停容器，再完整拷贝整个 `/data` 目录**：

```bash
docker compose -f server/compose.yaml stop
docker compose -f server/compose.yaml cp solwind:/data ./solwind-backup
```

> [!CAUTION]
> 备份目录包含微信登录会话与密钥，请按私有敏感数据保管，切勿提交到仓库。升级时使用同一数据卷重建启动，不要执行 `docker compose down -v`。

升级步骤：停机备份后拉取目标版本代码，重新执行 `bash server/scripts/build-native.sh`（若原生基线变化）和 `docker compose -f server/compose.yaml up -d --build`。恢复备份到新环境时需保持目录归属为 UID/GID `1000` 且权限为 `0700`，详见 [部署指南](docs/deploy.md)。

## 常见问题

<details>
<summary>面板提示微信客户端不可用（daemon_unavailable 或已停止）</summary>

**原因**：managed 模式下内置 `wx` 尚未就绪、启动失败或数据目录权限不对；headless 模式下外部 daemon 不可达、URL 协议不合规或令牌文件无权限。

**处理**：
- 查看运行日志（面板「运行日志」或 `docker compose -f server/compose.yaml logs solwind`）。
- managed 模式确认数据目录归属 UID/GID `1000`、权限 `0700`，且未对同一目录启动两个实例；可在面板「微信客户端」点击重启。
- headless 模式确认 `UPSTREAM_TOKEN_PATH` 文件在容器内 UID `1000` 可读，且 `upstream.url` 在容器网络可达（非本机地址必须使用 `https://`）。

</details>

<details>
<summary>首次扫码登录后长时间停留在“正在同步联系人和群”</summary>

**原因**：手机确认登录后，`agent-wechat` 需拉取账号的联系人和群列表；好友和群数量较多时，首次同步可能持续数分钟，期间面板会保持同步提示直到 `contactSyncReady` 就绪。

**处理**：保持容器运行并等待同步完成，不要反复重启或重复扫码。可在面板「运行日志」或「微信客户端」查看连接状态；同步完成后会自动切换为「在线」。

</details>

<details>
<summary>后端无法下载图片、语音或文件（媒体链接不可达）</summary>

**原因**：`media.proxy.publicBaseUrl` 留空时，SolWind 按监听地址自动推导媒体链接；在 Docker 端口映射、跨容器或跨主机场景下，该推导地址（尤其是 `127.0.0.1`）在后端侧不可达。

**处理**：在面板「设置」中将 `media.proxy.publicBaseUrl` 设为后端实际可访问的地址（同 Docker 网络填 `http://solwind:5088/media/`，反代填 `https://solwind.example.com/media/`），保存后重启 `solwind`。如链接已过期（默认 1 小时），后端可调用 `get_image` / `get_record` / `get_msg` 获取新链接。

</details>

<details>
<summary>局域网或反向代理访问管理面板返回 403 host_rejected</summary>

**原因**：管理面板校验 `Host` 与 `Origin`，默认仅允许监听地址与 `localhost` / `127.0.0.1`；经 Docker 端口映射或反向代理时，容器无法自动信任宿主机局域网地址或域名。

**处理**：
- 在 `server/.env` 设置 `PANEL_PUBLISH_ADDR=0.0.0.0`（反向代理仅本机转发时可保持 `127.0.0.1`）。
- 将 `media.proxy.publicBaseUrl` 设为对应的公共入口加 `/media/`（例如 `http://<主机局域网地址>:5088/media/` 或 `https://solwind.example.com/media/`），保存后重启容器。
- 反向代理须保留原始 `Host`，对 SSE 路由关闭响应缓冲；不要依赖 `X-Forwarded-*` 放宽校验。详见 [部署指南](docs/deploy.md)。

</details>

<details>
<summary>语音转码或发送视频报编码器错误（voice_transcode_failed / media_encoder_unavailable）</summary>

**原因**：入站语音转码依赖 FFmpeg（`pcm_s16le`、`libmp3lame`、`libopus`、`libopencore_amrnb`），`agent-wechat` 发送视频依赖 `ffprobe` 与 `libx264` / `aac`。源码运行环境若缺少这些编码器，或 `media.voice.ffmpegPath` 指向了精简版 FFmpeg，就会报错。

**处理**：优先使用仓库提供的 Docker 镜像（已从源码编译 FFmpeg 7.1.3 并在构建期校验上述全部编码器与 `ffprobe`）；源码运行时请安装包含上述编码器的完整 FFmpeg/ffprobe 并确认其在 `PATH` 中。

</details>

## 开发指南

### 环境要求

- Node.js `>=24.22.1`（当前 CI 与开发基线为 `24.22.3`，使用原生 TypeScript 类型剥离）。
- Python `>=3.11`（仅修改 `clients/python/` 或 `adapters/` 时需要）。

### 目录结构

```text
.
├── server/      # Node.js 24 网关运行时、SQLite 存储、面板后端、Dockerfile 与 Compose
├── web/         # React 19 + Vite 管理面板前端源码
├── clients/     # 共用 Python OneBot v11 客户端（clients/python/）
├── adapters/    # MaiBot、Hermes、AstrBot 后端适配器插件与打包脚本
├── docs/        # 部署指南、发布流程、冻结契约与界面交互规范
└── scripts/     # 版本计算（version.mjs）与正式发布脚本（release.sh）
```

### 常用命令

服务端类型检查、语法校验与自动化测试（全部使用假上游与假后端，不连真实微信）：

```bash
cd server
npm ci
npm run typecheck
npm run check
npm test
node scripts/runtime-smoke.js
```

前端类型检查、生产构建与本地开发（配合 `SOLWIND_PANEL_URL` 将 `/api` 和 `/media` 代理到本地后端）：

```bash
cd web
npm ci
npx tsc --noEmit
npx vite build
```

容器隔离冒烟检查（仓库根目录执行）：

```bash
bash server/scripts/container-smoke.sh
bash server/scripts/bundled-container-smoke.sh
```

双账号实号端到端验证驱动位于 `server/scripts/e2e-real/`，仅通过公开 OneBot 正向 WS 端点对明确配置的测试目标执行校验，用法与安全边界见 [实号 E2E 驱动说明](server/scripts/e2e-real/README.md)。

### 代码约定

开发分支、契约只读边界、测试隔离与设计风格要求见 [AGENTS.md](AGENTS.md)、[server/AGENTS.md](server/AGENTS.md) 与 [契约总览](docs/contract/README.md)。

## 版本与发布

日常集成在 `dev` 分支进行，推送后由 GitHub Actions 自动测试、打包并发布预发布版本 `v<基线>-dev.<N>`；确认稳定后使用 `scripts/release.sh` 快进 `main` 并打正式 tag（同时附带 AstrBot 与 MaiBot 插件 ZIP）。完整流程见 [分支、版本与发布](docs/release.md)。

## 许可证

- **本仓库**：除下面单独说明的目录外，均为 MIT License，见 [LICENSE](LICENSE)（含 `server/`、`web/`、`clients/python/`、Hermes 与 AstrBot 适配器）。
- **MaiBot 适配器（`adapters/maibot/wechat_adapter/`）**：[GPL-3.0-or-later](adapters/maibot/wechat_adapter/LICENSE)，衍生自 MaiBot-SnowLuma-Adapter 1.1.13，保留原作者署名与许可。
- **Docker 镜像内附 FFmpeg 7.1.3**：启用 `--enable-gpl --enable-version3 --enable-libx264`，按 GPLv3 作为独立进程运行，不与 SolWind 链接；对应源码压缩包与 GPLv3 许可文本随镜像保存在 `/opt/ffmpeg/share/doc`。
- **managed 镜像内附 `agent-wechat v3.2.1`（`wx`）**：取自上游公开 MIT 发布版本并校验 sha256，对应许可证与第三方声明随镜像保存在 `/usr/share/doc/agent-wechat-native`。
