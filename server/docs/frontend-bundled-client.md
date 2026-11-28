# 托管客户端前端实现（K3 / webui）

本文档描述「内置后端」托管模式（bundled client）下前端的实现与契约对齐，所有权为
`webui/**` 与本文件。服务端契约见 `docs/bundled-client-contract.md`（后端 worker 实现）。
托管模式与独立部署（standalone）共用同一构建产物，运行时通过
`GET /api/session` / `/api/client` 的 `managed` 标志切换，无需重新构建。

## 产品目标

- 用户**永远不需要**配置原生后端：界面不渲染 native URL / 令牌 / 账号 ID / 登录策略 /
  账号创建 / 资料路径等任何后端配置控件。
- 认证后第一入口即「微信连接」页：自动读取并展示服务端签发的登录二维码；
  用户操作只有「手机扫码 → 手机确认」。
- 保留管理员密码层、OneBot 网络/系统/外观/布局/安全/能力全部设置与既有视觉/动效质量。

## 模式探测与路由

- `GET /api/session` 返回 `managed:true` 时进入托管模式（`app.managed`）。
- 路由表按模式切换（`shell.js` 中 `MANAGED_ROUTES` / `STANDALONE_ROUTES`）：
  托管模式导航为「微信连接(client) / 总览 / OneBot 连接 / 日志 / 系统设置」，
  默认路由 `client`；旧的 `#/account` 深链重定向到 `client`。
- 侧栏副标题变为「扫码客户端」；`client` 与 overview/settings 固定可达、不可被
  导航自定义隐藏（布局偏好中的 `client` 项同步持久化）。

## 客户端门禁页（views/client.js）

状态权威为 `GET /api/client` 的 `state` 字段（**不**自行从 attempt 推导），全部状态有
独立文案/图标/色调：

| state | 展示 | 可用动作 |
|---|---|---|
| `unavailable` | 后端暂不可用（含 code，无密钥/路径泄露） | 自动轮询恢复 |
| `setup` / `login_required` | 准备中（spinner）；契约允许时由状态层一次性 ensure | 无（只读） |
| `starting` | 正在签发二维码 | 取消 |
| `awaiting_scan` | 二维码 + 代数 + serverTime 倒计时 | 取消 |
| `awaiting_approval` | 手机确认指引；**不**提供刷新、不替换挑战 | 取消（额外风险提示） |
| `authenticating` | 完成登录中 | 取消（额外风险提示） |
| `online` | 已连接 + 账号卡（别名/用户名/认证/连接） | 进入总览 |
| `expired` / `rejected` / `cancelled` / `failed` | 终止态文案，明示不会自动重试 | 显式「重新获取二维码」（POST ensure） |
| `unknown_acceptance` | 结果未知、不自动重复提交 | 显式「重试（继续原始意图）」 |
| `unsupported` 或未映射值 | 未知状态，停止自动操作 | 重试读取 |

二维码仍走既有 `GET /api/login/qr?attemptId&generation`（Cookie 鉴权 → blob URL），
按 `{attemptId, qrGeneration}` 栅栏并即时 revoke 旧图；409/404 只重新读取
`/api/client`，绝不自动重开登录。`lanChallenge:'waiting_for_phone'` 显示局域网指引。

## ensure 语义（不产生重复操作）

- 只有**状态层一次性**动作：`tickClient()` 读到 `setup`/`login_required` 且
  `canStart:true` 且尚未 ensure 时，发一次 CSRF `POST /api/client/login {}`；
  结果（成功或失败）都会置 `ensured`，轮询/刷新**绝不循环 POST**。
- 终止态（expired/rejected/cancelled/failed）与 `login_required` 且 `canStart:false`
  （如在线后掉线、旧 succeeded 终止）：「重新获取二维码」经确认框调用
  `POST /api/client/refresh {}`（空体，Cookie+CSRF）——服务端持久化 replacement key，
  前端**从不构造 requestId**；此时不再显示无限 spinner 而是明确的断开说明。
  `unknown_acceptance` 只提供「重新读取状态」（GET），
  不承诺继续原意图、不发 POST。无登录记录时的提示如实说明可能不可恢复。
  管理后端对 managed 模式的 `/api/login/start`、账号创建、native 覆盖返回
  `409 managed_client_only`，前端不渲染这些入口。
- GET 轮询永不触发登录变更；重载先 GET  reconcile 再展示。

## 轮询

- 间隔由用户在外观设置手动输入（1–60 秒整数，0 = 暂停自动读取），持久化于
  `appearance.pollInterval`，保存后立即重调度并在重载后保留；微信连接与总览
  轮询都严格按此值调度（无隐藏下限，1 秒即为 1 秒）。空输入拒绝且不发请求；
  保存失败不显示成功提示、草稿回滚且旧生效间隔继续工作。暂停时门禁页与总览提供仅 GET 的
  「手动刷新状态 / 立即刷新」，不触发任何 POST。
- 调度器带世代令牌：旧 async loop 不会在新调度后复活定时器；退出登录静态停止
  全部轮询（无 dynamic import 依赖）。
- `tickClient()` 有 in-flight 去重（load+poll 并发共享同一 Promise）；自动 ensure
  在发起前置位 `ensured`，失败也绝不自动重发，门禁页显示可读错误与显式「重新读取」。
- 门禁页订阅 `onClientTick`：扫码 → 手机确认 → 在线的状态推进**无需导航或手动刷新**；
  二维码按 `{attemptId}:{generation}` 栅栏缓存，同一代际轮询不重复拉取、不闪烁。
- 与既有 `/api/status` 轮询相互独立，失败保留旧值。

## 偏好持久化映射

后端 preferences schema 不新增 `client`：前端将虚拟路由 `client` 映射为既有
`account` id 存储（navItems 与 defaultRoute 同规则），保存请求中绝不出现 `client`。
独立部署行为不变。

## 托管模式下的 UI 裁剪

- 设置：隐藏「原生后端」页签，默认页签改为「网关与存储」，顶部显示
  「内置后端」说明；网关与存储/系统/外观/布局/安全/能力全部保留。
- 总览：健康链改为「微信连接 → 微信账号 → OneBot 网关 → 观测时间」
  （连接节点取自 `/api/client.state`，不再出现"原生后端未配置"概念）；
  接入进度改为「手机扫码 → 手机确认 → 连接完成」；
  未在线时顶部显示「微信未连接」横幅 + 「去连接/继续扫码」CTA（online 时自动消失）；
  不再显示 standalone 的配置向导横幅。
- 不渲染 `/api/accounts`、`POST /api/accounts`、`POST /api/native/test`、
  登录策略/超时/设备名等高级登录控件。

## 验证记录

- `npm --prefix webui run build` 通过（14 模块，dist≈181KB），`node --check dist/app.js` 通过。
- **确定性 DOM 执行测试** `webui/dom-smoke.mjs`（`npm run test:dom`）：在 Node 中以最小
  DOM 实现加载**真实 `dist/app.js`**（非 mock 换码），fetch 层按托管契约模拟，4. 顶栏网关徽标的初次绘制移到外壳挂载之后（此前绘制前的 `document.contains` 守卫
   在附件前永远为 false，徽标要等下一次轮询/超时才出现）；现在每个路由渲染即显示
   缓存徽标或「网关：未观测」占位，不等网络。

（早期断言数已合并进最新 62 项统计，包含顶栏徽标即显与在线布局各项。）



## 在线布局（契约 docs/client-inbox-api.md）

在线状态不再是大型成功门禁，而是：

1. **身份卡（顶部，紧凑）**：`GET /api/client/profile` 一次加载 + 路由内按账号缓存
   （重进即时可见，标注资料更新时间）；头像同源 `GET /api/client/avatar`，
   404/错误一次回退首字/通用头像、绝不重试或代理外链。显示：真实 `displayName`
   （缺省「未获取」）、自定义 `wechatId` 标注「微信号」、`nativeId` 单列「微信ID」、
   已认证/在线真实徽标。不写死任何示例名字。
2. **微信消息日志（下方）**：`GET /api/client/messages?limit=50` 按用户轮询间隔
   （0–60s，0=仅手动刷新，默认3s）近实时读取；仅显示 incoming；按 id 去重/更新，
   窗口 ≤200 行；私聊来源行 `用户ID（微信名）`、群聊 `群聊名[群聊ID]（发言人ID, 微信名）`，
   群名缺失 `群名未获取[群聊ID]`、名字缺失 `微信名未获取`；原生 ID 全部原样等宽展示。
   正文只经 textContent 渲染（HTML/脚本载荷显示为纯文本）；撤回/非文本类型显示占位；
   `textTruncated` 标注截断；方向/私群徽标、时间戳、`origin:unknown` 显示
   「已获取/来源未区分」；失败保留旧条目并标非最新；贴底时才跟随滚动；
   离开路由/登出/账号切换即停止轮询并隔离缓存。

断言 62 项（新增：身份卡首位与真实昵称、微信号未获取诚实、微信ID单列、私聊/群聊精确前缀、
  发件方向不显示、XSS 按文本渲染且无 script 节点、头像 404 单次回退不重试、消息按 id 去重、
  离开路由无消息轮询泄漏、回到页面缓存即时恢复；**隐私与资源回归：同账号不同微信身份不复用
  旧资料/日志、登出→重登旧缓存不可再水合、迟到 profile 在 dispose 后不回填、离开路由中止在途
  读取、250 条消息 Map 与 DOM 均有界 ≤200**）。当前 62/62 通过（含时间序裁剪：原生最新在前的 250 条输入保留实际最新 200 条）。

### 隐私与资源加固（上线前阻断项修复）

- 资料/消息路由缓存键 = 认证会话世代 + 账号 ID + 原生 ownUsername：登出、401、换管理员或
  微信身份切换后旧私有数据不可达；同会话同身份重进即时可见（标注时间不冒充新读）。
- 每个在线面板持有独立 AbortController，路由离开/销毁中止全部在途 profile/messages 读取；
  api 层将外部 abort 与 15s 超时复合（AbortSignal.any/手动链接），迟到响应在写入/落盘前
  以世代+销毁守卫丢弃。
- 消息 Map 与持久缓存按 `createdAt` 时间序（同刻按 id 稳定）裁剪到 ≤200，原生最新在前的
  快照不会误删近期消息（此前仅 DOM 有界且按 Map 插入序淘汰）；账号缓存上限 4 个身份。
- 资料未变化时不重挂头像节点，避免每次 tick 重复请求；404 仍单次回退不重试。

### 空白路由修复（生产诊断）

生产部署曾出现：设置→外观→微信连接后 `main` 永久空白。根因：门禁页挂载后**先等待**
 `tickClient()` 完成才首次绘制，而 GET 无超时——一次停摆的读取会永久挂起共享
  in-flight Promise，页面整装重载才能恢复。修复：
1. 门禁页挂载后立即用缓存状态绘制（缓存在线即时可见，不冒充新读）；
2. 所有 API 请求加 `AbortSignal.timeout` 15s 有界超时，停摆读取报 `request_timeout`
   并保留缓存展示（明示为旧值，不自动重试任何登录 POST）；
3. 二维码拉取同样加 15s 超时；门禁销毁时回收 objectURL 与订阅。
  bootstrap/login 响应体的 `managed` 字段后端已补齐（协调方确认），前端兜底
  GET /api/session 保留以兼容旧后端。
- 早期曾用真实浏览器做过 mock 冒烟（截图属本机临时验证，非协调方 QA）；正式验收以
  上述可重复执行的 DOM 测试与协调方浏览器 QA 为准。
- 未执行：与后端 worker 真实实现的联调（契约已书面确认，含
  `POST /api/client/refresh` 与 `409 managed_client_only`）、真实手机扫码（需用户批准）。

## 前端不做的事

- 不构造/持久化 requestId，不缓存令牌/二维码字节，不自动重试未知接受结果，
  不在 awaiting_approval 替换挑战，不将 HTTP 200 当作登录成功或在线证据。
