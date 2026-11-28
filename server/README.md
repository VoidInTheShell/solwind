# agent-wechat-onebot

把 [agent-wechat](https://github.com/thisnick/agent-wechat) 的原生 HTTP/SSE 接口桥接为 **OneBot v11 文本子集**。不需要官方微信进程、不复制 SnowLuma 源码，也不包含机器人回复逻辑。

```text
微信服务 ⇄ [ 同一容器：agent-wechat ⇄ 内部 HTTP/SSE ⇄ 管理后台/本网关 ] ⇄ OneBot 消费端
             私有持久卷：native 账号/凭据/资料 + 网关 ID/游标/事件/发送意图
```

> [!IMPORTANT]
> 这是 0.1.0 文本子集及管理后台，不是完整 OneBot 实现。管理后台、登录状态机与多网络配置已实现，测试使用隔离合成后端；**本机已完成真实手机批准登录及实时私聊接收/数字 ID 核验；真实群消息接收/ID映射也已核验；收件人手机和具体机器人框架的完整联调仍未完成**。合成二维码测试不等于实号登录；不向未经确认的目标发送消息。

## 当前能力

| 能力 | 状态 |
| --- | --- |
| 私聊、普通 `@chatroom` 群文本收发 | 已实现；字符串与 text 消息段 |
| HTTP API、正向/反向 WebSocket | 已实现；管理模式支持多端点、Universal/Api/Event 角色、独立令牌、消息格式、心跳/重连 |
| HTTP POST 事件上报 | 已实现；可选 HMAC-SHA1 签名、超时、持久 no-retry 台账；不支持 quick operations |
| 用户/群/消息 ID | SQLite 持久映射；原生字符串 ID 无损保留 |
| SSE 断线恢复、无消费者时暂存事件 | 已实现；游标与 outbox 同事务提交 |
| 联系人、群列表、已映射消息查询 | 已实现；读取上游缓存，不发起全量刷新 |
| 图片、文件、语音、视频、真正 @、引用、撤回、群管理 | 暂不支持；明确返回失败 |
| 管理 WebUI、初始化引导、微信扫码状态机 | 已实现；同源受鉴权服务、原生 PNG、手机确认/刷新/取消/过期/恢复、配置与偏好持久化 |
| 同时接入多个微信账号 | 不支持；默认管理模式自动维护一个固定账号，与网关数据库绑定 |

`get_friend_list` 为兼容接口名，实际返回上游联系人目录，**不保证均为已确认好友**；私聊事件使用 `sub_type: other`。群目录未提供可靠人数，因此 `get_group_info` 不虚构人数。非文本入站产生 `wechat_unsupported_message` 扩展 notice，不伪装成文本。

## 管理后台启动（推荐交互入口）

管理后台主体由 **K3** 独立设计开发；消息日志共享组件、刷新与分类过滤按后续要求由协调者实现。参考 SnowLuma 的通用导航、卡片、主题与配置体验，未复制其代码、样式或素材。默认一体化模式包含微信连接、总览、OneBot 连接、日志、系统/外观/布局/安全/能力页。管理账号与微信账号独立，管理密码登录不会把微信标记为在线。

### 默认流程：进入后扫码

使用下文的一体化管理容器。镜像内包含从固定上游源码编译的 **agent-wechat `wx`**，启动时自动运行；不安装官方微信、桌面或 VNC。内部地址、随机访问凭据和固定账号由程序管理，界面不再要求填写后端 URL、token、账号 ID 或 profile 路径。

1. 登录管理后台。全新部署首次使用私有 bootstrap 文件设置管理密码；已有部署的密码继续有效，不重置。
2. 进入「微信连接」页，前端自动读取状态并一次性准备二维码，无需点击开始或配置客户端。
3. 用微信手机端扫码并确认；等待确认期间不更换挑战。过期/失败后由用户显式重新获取，不会盲目重试未知结果。
4. 最新账号同时为 authenticated 与 online 才显示已连接。已有有效会话优先恢复，不会每次重启强制扫码。
5. 按机器人框架需求配置 OneBot 连接并保存应用。这是下游协议设置，不是微信客户端设置。

上游新建空资料目录的兼容性仍为实验性；本机已有真实手机批准及实时私聊接收验证，但不代表所有设备均能登录或所有收发链路已验收。二维码展示本身不等于登录成功。若出现局域网验证，手机须能访问运行容器的主机：上游可能临时使用 TCP 8050–8100，本例采用 Linux host 网络，不把 Docker bridge 内网 IP 冒充手机可达地址。

首次从默认游标 0 接入可能回放仍保留的旧入站事件。可先用下文的只读 `native-info.js` 查询 snapshot 游标并配置 initialCursor；此项只初始化新库，不能重置已有进度。账号/后端与数据库有身份绑定，不得删库绕过检查。

### 配置与可靠性

- 四类命名端点：HTTP 服务、HTTP 事件 POST、正向 WS、反向 WS，可分别编辑/禁用/删除；字段校验与监听冲突由后端执行。
- 内部 native 凭据不回显、不进入浏览器或容器环境元数据，所有 native 配置在托管模式锁定；OneBot token 仍可按端点设置且读取不回显，留空保留现值。
- **保存不等于生效**：界面分开显示保存版本、生效版本、应用错误。管理监听地址/端口须下次进程重启生效；应用失败不丢配置，管理后台仍可访问。
- 配置/偏好/密码验证器在 `<MANAGER_DATA_DIR>/manager/` 私有文件中持久化；会话重启失效。设置与传输密钥按 OS 文件权限保护，并非虚构的静态加密。
- 总览展示真实健康链、账号/连接、outbox/发送意图、存储与资源指标，不伪造 CPU/吞吐趋势或收件人送达。主题、外观、首页部件与导航偏好独立保存；关键阻塞和设置入口不可隐藏。
- **轮询间隔由用户手动配置**：进入「系统设置 → 外观 → 轮询间隔」，输入 `1–60` 的整数秒并点击「保存并应用」；`0` 暂停界面自动读取，各页仍可手动刷新，不影响后台消息接入。默认3秒，保存后立即控制微信连接与总览轮询，重载保留；不隐藏追加1.5秒下限。为避免重叠，间隔从上次请求完成后计算，网络响应耗时另计。
- **微信消息日志**：复用运行日志组件，最新在前；有独立自动刷新开关和手动刷新，两个下拉框分别控制聊天消息/其他消息（含公众号）显示或隐藏，偏好保存后重载保留，不影响 OneBot。
- **OneBot 全局消息过滤**：在「OneBot 连接」顶部独立控制聊天/其他消息转发，默认两类全转发；保存并应用生效。只作用于新的接收消息，不回溯删除已有 outbox，不改变 OneBot 事件字段或数字 ID。[分类与边界](docs/message-filtering.md)。
- POST 上报一次取得持久 claim 后不会因超时/丢响应/重启自动重试。失败/未知可使 outbox 保留，需人工核对；没有“全部重发/重置”按钮。HTTP POST 不生成 WS 生命周期/心跳，也不执行响应中的 quick operations。

管理服务当前只实现 **HTTP + 严格本机 Host/Origin**，不提供直接 TLS 或受信代理模式。默认仅 loopback；远程优先使用 SSH 本地转发并保留相同主机名/端口，不要把明文管理端口暴露公网。显式设置 `MANAGER_HOST=0.0.0.0` 可通过本机网卡 IPv4 访问：Host 的数字 IP 必须匹配当前连接实际到达的本机接口，端口及 Origin 必须精确匹配；不会接受任意域名或信任 forwarded headers，也不等于 HTTPS。

### 管理模式容器

与 headless 的 `compose.yaml` 是两个独立入口，不要对同一数据库同时运行它们：

```bash
install -d -m 0700 secrets
# 仅首次生成；不要覆盖已有 secret。文件须让容器 UID 1000 可读且不得 world-readable。
(umask 077; openssl rand -hex 32 > secrets/manager-bootstrap-token)
# 相邻 agent-wechat checkout 必须是固定提交且没有修改；全部编译在本机执行。
# 默认源码位置 ../agent-wechat，也可设置 NATIVE_SOURCE_DIR。
npm run build:native
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT BUILDX_BUILDER
docker build --target manager -t agent-wechat-onebot:manager .
docker compose -f compose.manager.yaml config --quiet
docker compose -f compose.manager.yaml up -d manager
```

首次初始化使用主机 `secrets/manager-bootstrap-token` 中的值。Compose 使用 host network、UID/GID 1000、只读根、cap-drop、独立 `manager-data` 卷；管理端默认绑定 `127.0.0.1:5088`，同容器自动启动 native 子进程，内部 API 仅监听 `127.0.0.1:6174`。健康检查核验两个服务；子进程异常退出会停止管理进程，由容器重启策略恢复，不静默接管其他进程。

容器内 `/data/manager` 保存管理设置与登录意图，`/data/native` 保存自动生成的内部 token、服务配置、身份绑定、账号/资料/密钥，`/data/gateway.sqlite` 保存网关进度。全部私有且由 UID 1000 持有；内部 token 只写一次并复用，不能当作缓存清除。备份前停止整个容器并备份完整卷及部署 secret，恢复后检查所有者/权限；不要 `down -v`、删库、换账号或替换资料绕过身份检查。

本机部署若显式选择局域网访问，可在私有 `.env.manager` 中设置 `MANAGER_HOST=0.0.0.0`、`MANAGER_PORT=5088`，用以下独立项目名启动（不要加载 headless `.env`）：

```bash
docker compose --env-file .env.manager -p agent-wechat-onebot -f compose.manager.yaml up -d --no-build manager
docker compose --env-file .env.manager -p agent-wechat-onebot -f compose.manager.yaml ps
```

访问 `http://<本机局域网IPv4>:5088/`。限制防火墙来源，避免公网映射；HTTP 上的密码和会话没有传输加密。密码不放入 Compose、环境变量或镜像；WebUI 默认初始化/改密仍要求至少 12 字符。已有私有验证器可供管理登录使用，指定弱密码不代表降低所有部署的默认密码策略。

API/schema 与实现边界见 [管理契约](docs/management-contract.md)、[后端说明](docs/management-implementation.md)、[前端说明](docs/frontend-implementation.md)、[多网络说明](docs/network-implementation.md)。

## 无界面模式快速开始（保留原入口）

### 1. 准备并登录 agent-wechat

需要运行原生 API v1 daemon，并知道 `wx accounts list` 返回的**精确账号 ID**。以下 `npm start` / `compose.yaml` headless 入口不会替你创建账号、扫码、修改 profile 或触发登录；需交互管理请使用上面的管理后台入口。

按照[上游连接指南](../agent-wechat/docs/src/content/docs/setup/connect.mdx)先完成 `wx serve`、账号创建和 `wx auth login`。如果接管已有官方 profile，必须停止官方微信并备份；新 profile 不包含完整旧历史。

为网关准备仅绑定该账号、具有 `read` 和 `send` scope 的 API token。不要把 daemon 的管理 token 当作对外 OneBot token。上游基线：`v3.2.1`（`807044926db334f38f09cffc280f6a72cd5d0a3a`）；逐项核对见 [接口审计](docs/upstream-v3.2.1-audit.md)。

### 2. 配置本地运行

需要 Linux、**Node.js 24.22.1+**（容器固定 24.22.1），无编译步骤。

```bash
cd agent-wechat-onebot
npm ci --ignore-scripts
cp .env.example .env
install -d -m 0700 secrets
# 把已经签发的原生 API token 文件复制到这里；不要覆盖已有密钥。
install -m 0600 /path/to/provisioned-native-token secrets/native-token
# 首次生成独立 OneBot token；不要对现有密钥重复执行。
(umask 077; openssl rand -hex 32 > secrets/onebot-token)
```

编辑 `.env` 的 `WECHAT_ACCOUNT_ID`、`WECHAT_URL`。默认网关仅监听 `127.0.0.1:5700`；原生 HTTP 连接也只接受精确 loopback，跨主机必须使用受验证 HTTPS。

**首次启动前选定收件起点：**默认从源游标 0 回放仍保留的 `live/incoming` 事件，连接机器人后可能处理过去的消息。如果只接收此刻以后的消息，先执行只读检查：

```bash
node --env-file=.env scripts/native-info.js
```

把输出的 `as_of_event_cursor` 原样填入 `.env`：`WECHAT_INITIAL_CURSOR=...`，再启动。此值只用于初始化尚无进度的数据库；不会覆盖已保存的非零游标。

```bash
npm start
curl http://127.0.0.1:5700/healthz
```

健康检查仅返回 `online` / `good`。`good` 表示网关管线正常，账号是否在线另看 `online`。认证查询 `get_status` 可查看积压数量及错误代码。数据库目录必须私有且归当前运行用户所有，创建新目录时会使用 0700。

### 3. 对接 OneBot 消费端

正向连接：

- `ws://127.0.0.1:5700/`：API + 事件；`/api` 仅 API，`/event` 仅事件。
- 认证头：`Authorization: Bearer <secrets/onebot-token 中的值>`。
- 支持 `?access_token=...` 兼容方式，但优先用请求头，避免 URL 日志泄密。
- 浏览器 WS 只接受与监听地址完全相同的 HTTP Origin；独立管理后台不是跨域 OneBot WS 客户端。

反向连接：把 `.env` 的 `ONEBOT_REVERSE_URL` 设为消费端真实的 Universal WS 地址。发送 `X-Self-ID`、`X-Client-Role: Universal`；默认使用 OneBot token 认证，独立密钥可通过 `ONEBOT_REVERSE_TOKEN_FILE` 指定。非 loopback 使用 `wss://`。断线只重连，不重放 API 调用。

> 正向和反向可同时开启，但 outbox 是一个投递通道：向**至少一个**已连接的事件 socket 成功写出后便出队。它不是每个消费端独立确认的消息队列；建议只配置一个主要机器人消费端。

## HTTP API 示例

支持 `POST /动作名`，JSON body 为参数；或 `POST /`，body 为 `{action, params, echo}`。也支持简单 `GET /动作名?参数=值`。返回标准 `status/retcode/data`，根接口和 WS 原样保留 `echo`。

先调用 `get_friend_list` / `get_group_list`，或等待入站事件，获得网关分配的数字 ID。**不要直接把 `wxid_...` 或 `...@chatroom` 当作 OneBot 数字 ID。**

```json
{
  "action": "send_private_msg",
  "params": {
    "user_id": 2,
    "message": [{ "type": "text", "data": { "text": "仅向已确认测试目标发送" } }],
    "idempotency_key": "client-request-unique-key"
  },
  "echo": "request-1"
}
```

数字 `2` 仅为格式示例，必须替换为实际查询到的测试目标 ID。`send_group_msg` 使用 `group_id`；`send_msg` 根据 `message_type` 或唯一目标字段分派。包含不支持的消息段或参数时，整次发送失败，不静默丢弃。

已支持动作：

- `get_login_info`、`get_status`、`get_version_info`
- `get_friend_list`、`get_stranger_info`、`get_group_list`、`get_group_info`、`get_msg`
- `send_private_msg`、`send_group_msg`、`send_msg`
- `can_send_image`、`can_send_record`（均为 `false`）
- 扩展 `get_wechat_capabilities`、`get_wechat_send_status`

### 发送结果与幂等

- 发送操作的 `status: "ok", retcode: 0` 表示上游确认接受且本地文本投影匹配，**不表示收件人手机已确认收到**。
- 建议每个业务请求提供稳定的 `idempotency_key`。同 key 同内容复用结果，同 key 不同内容拒绝；`echo` 不充当幂等 key。
- 不提供 key 时，每次调用生成新 key；消费端自行重试整个 API 请求仍可能重复发送。
- 请求超时、丢响应或原生 `needs_review` 返回 `1504`，data 含 key。使用 `get_wechat_send_status` 只读核对，不要直接换 key 重发。
- 发送等待最多持续 `sendTimeoutMs`；到期仍为 `queued`、`submitting`、`running` 或已接受但投影未就绪时，返回 `status: "async", retcode: 1`，data 含 `message_id: null`、`idempotency_key`、上游 `state` 和 `wechat.pending: true`，记录保留为 `inflight`。
- `get_wechat_send_status` 对已有记录返回 `status: "ok", retcode: 0`；data 的 `state` 为当前持久化状态（如 `inflight`、`accepted`、`needs_review`、`failed`），`message_id` 在投影确认后提供。状态查询本身成功不代表发送成功；1503 仍只用于账号未就绪或服务繁忙。
- 流式语音可能在 90 秒后才提交且媒体尚未就绪，仍只输出一次现有“不支持类型”通知；`message.updated` 只记录游标，不重复推送，消息查询直接读取上游最新版本。未实现任何语音格式假设或转码。
- 确定未开始网络提交的 `prepared` 记录，可在恢复后以同 key 显式重试；`inflight` / 不确定记录永不自动二次 POST。
- 原生 key 冲突保持失败，不能通过后续查询把别人的消息误认成当前请求成功。

## Docker 部署

`compose.yaml` 是 **Linux 上连接现有、已登录 daemon** 的网关部署模板；它不会自动下载或启动官方微信，也不会替你部署上游 daemon。

```bash
# 必须在本地 Docker 服务构建，不使用远程 builder。
DOCKER_HOST=unix:///var/run/docker.sock docker build --target runtime -t agent-wechat-onebot:local .
docker compose config --quiet
docker compose up -d onebot
docker compose logs --tail 50 onebot
```

Compose 使用 host network，让容器访问 daemon 的 `127.0.0.1:6174`，网关仍只绑定主机 loopback。现有机器人若在普通 bridge 容器里，不能通过自己的 `127.0.0.1` 访问它：需评审后使用共享/host 网络或受保护代理，不要直接开放明文公网端口。

运行用户为 UID/GID 1000。两个 secret 文件须让该用户可读，不能 world-readable；Compose 文件 secret 不保证应用 `uid/mode` 重映射。新 `onebot-data` 卷继承镜像中 `/data` 的 0700 权限；旧卷需人工检查所有者，不能盲目递归 chown 微信数据。

镜像非 root、只读根文件系统、移除全部 capabilities、无 ptrace/X11/VNC。持久化 `/data`，不要用 `docker compose down -v` 清除正在使用的映射/待投递记录。停止网关后备份完整数据目录，升级保留原库；修改后端 serverId/账号会被拒绝绑定，另一个账号须使用新数据库。

只读查看原生状态也可运行：

```bash
docker compose run --rm --no-deps onebot node scripts/native-info.js
```

## 可靠性边界与排障

- SSE 游标和待投递事件先落 SQLite，随后 ACK 原生源。无事件消费者时保留 outbox；默认上限 10,000，满后停止 ACK，并在消费者恢复后继续读取。
- WS 的写成功不等于应用确认。崩溃发生在写出与出队之间可能重投；消费者应按稳定 `message_id` 去重。**不承诺端到端 exactly-once。**
- 默认从源游标 0 读取；源日志有限。遇到 `event_cursor_expired` 停止 intake 并显示不健康，**不自动跳过缺口**。首次接入可选定初始 snapshot 游标；已有进度的缺口需停机、备份并人工核对恢复，本版本无自动回填工具。
- `backend_identity_mismatch`：检查 daemon 或账号是否被替换，不要删除数据库绕过检查。
- `unknown_id_use_list_or_incoming_event`：先获取对应 ID 映射，不能凭昵称或任意字符串指定目标。
- 异步发送／投影未就绪：保留 key，稍后通过 `get_wechat_send_status` 只读查询，不盲重发。
- 适配器不设置已读、不修改好友/群、不隐式发起微信登录；管理模式仅显式请求登录，并在确认在线后按策略启动网关。未知事件不冒充已实现的 notice。仅普通群 `@chatroom` 被识别为群，企业等命名空间不保证兼容。
- 使用真实微信账号仍有客户端兼容、协议变化和风控风险；遵守服务规则，只操作获授权账号。

## 开发与验证

```bash
npm ci --ignore-scripts
npm run check
npm test
npm run test:container
npm run build:webui
node scripts/manager-runtime-smoke.js
npm run test:manager-container
```

测试只访问本机合成 HTTP/SSE、临时 SQLite 和隔离 WS 服务。容器测试使用本地 Docker、Node 24.22.1，`--network none`、非 root、只读根和无 capabilities，还会启动实际 CLI 入口验证 HTTP 发信、SSE → OneBot WS 与优雅退出。上游 daemon 本体构建、真实微信登录和框架联调不在这些测试的覆盖范围。

headless 配置入口见 [`.env.example`](.env.example)，管理部署见 [`.env.manager.example`](.env.manager.example)；管理模式的微信/OneBot 配置在受鉴权界面中完成。实现分层见 `src/manager*.js`、`src/settings.js`、`src/network-group.js`、`src/native.js`、`src/store.js`、`src/actions.js`、`src/gateway.js` 与 `src/transports.js`。

## Sources

- [agent-wechat](https://github.com/thisnick/agent-wechat)
- [OneBot v11 标准](https://github.com/botuniverse/onebot-11)
- [OneBot 正向 WebSocket](https://github.com/botuniverse/onebot-11/blob/master/communication/ws.md)
- [OneBot 反向 WebSocket](https://github.com/botuniverse/onebot-11/blob/master/communication/ws-reverse.md)
