# 前端实现报告（K3 / webui）

本文档是 `webui/**` 的实现说明与覆盖清单，由前端负责人（K3）维护。API 契约以
`docs/management-contract.md` 为准；视觉/信息架构结论来自 `docs/research/*.md`，
本实现为**原创代码、原创样式、原创内联 SVG 图标**，未复制 SnowLuma 的任何源码、CSS、
素材、品牌或原生组件。

## 技术形态

- **零运行时依赖、零构建依赖**：`webui/package.json` 不声明任何 dependency；
  `webui/package-lock.json` 为锁定的空依赖树（`npm ci` 可用且结果可复现）。
- 构建器 `webui/build.mjs`（约 70 行）按模块依赖序拼接 `webui/src/**`，剥离
  import/export 产出单一 IIFE `dist/app.js` 与合并的 `dist/app.css`、`dist/index.html`。
  命令：`npm --prefix webui run build`（根 `npm run build:webui`）。
- 产物为静态文件，由管理后端在 `/` 与 `/api/*` **同源**提供；前端只发
  `credentials:'same-origin'` 请求，写操作携带 `X-CSRF-Token`（值来自
  `/api/session`、bootstrap、login 响应，仅存内存）。
- **任何令牌/密码都不进入 localStorage、URL 或日志**；二维码通过带 Cookie 的
  `/api/login/qr` fetch 成 Blob → objectURL，并在代数/状态/账号变化或离开页面时
  `revokeObjectURL`。

## 路由与页面覆盖

| 路由 | 文件 | 覆盖的契约端点 | 关键状态 |
|---|---|---|---|
| 首次初始化 | `views/auth.js` | `POST /api/session/bootstrap` | 引导令牌输入、密码≥12、二次确认、显示/隐藏密码、错误就地 |
| 登录/过期 | `views/auth.js` | `GET /api/session`、`POST /api/session/login`、`POST /api/session/logout` | 未初始化/未登录/会话过期三分支；401 不登出新会话；后端不可达恢复页 |
| 总览 `overview` | `views/overview.js` | `GET /api/status`、`PUT /api/preferences` | 健康链（管理→原生→账号→网关）、存储/系统/活动指标、接入进度（administrator→ready）、阻塞条、旧值+刷新失败、部件显隐/键盘排序/恢复默认 |
| 账号与后端 `account` | `views/account.js` | `/api/status`、`/api/accounts`、`POST /api/accounts`、`POST /api/native/test`、`/api/login*`、`/api/login/qr`、`/api/account/disconnect`、`/api/account/logout-local` | 见下节「登录状态机」 |
| OneBot 连接 `onebot` | `views/onebot.js` | `GET/PUT /api/config`、`POST /api/config/apply` | 四类网络增删改/启停/删除；id·name 全局唯一、监听冲突（含通配）、路径、URL（ws 回环/远程 wss、httpClients 远程 https）、令牌强度、数值边界（1024–262144 等）前端预校验；保存/保存并应用/立即应用；409 刷新；脏检查 beforeunload |
| 日志 `logs` | `views/logs.js` | `GET /api/logs`、`PUT /api/preferences` | 游标增量、级别筛选、truncated 提示、空/筛选无结果区分、自动滚动仅在贴底时跟随、换行偏好、失败保留旧日志 |
| 系统设置 `settings` | `views/settings.js` | `/api/config`、`/api/preferences`、`/api/session/password`、`/api/capabilities` | 七个分组页签（URL 深链 `?tab=`），未知值回落默认 |

### 设置分组明细

- **原生后端**：url、token（write-only，留空保留）、accountId、request/send 超时、
  login.timeoutSeconds(30–900)/maxRefreshes(0–3)/computerName/qrRefreshMode；
  secretState 徽标、env 锁定字段只读并标注。
- **网关与存储**：autoStart、databasePath（数据根约束说明）、maxPending、
  statusIntervalMs、initialCursor（非零持久警告、说明仅空库生效一次）。
- **系统**：管理监听 host/port（明示下次进程启动生效，与总览实际监听分开）、
  logLevel、logMaxEntries。
- **外观**：mode/accent(预设色板)/sidebarStyle/density/radius(0–24)/scale(0.9–1.2)/
  字体/背景(none·solid·三种原创渐变)/timeFormat/pollInterval(0=暂停 UI 刷新，明示不影响接入)，
  全部即时生效并 `PUT /api/preferences`；恢复默认。
- **布局与导航**：navItems 显隐（overview/settings 固定可达）、defaultRoute。
- **安全**：修改密码（≥12、二次确认、成功即撤销全部会话并回登录页）；
  Cookie/CSRF/密钥语义说明。
- **能力与限制**：`/api/capabilities` 的 supported/unsupported/limits/
  deliverySemantics 原样呈现；不可用项只有说明没有假开关。

## 登录状态机覆盖（views/account.js）

- 全部已知状态有独立文案与图标：`starting / resuming / awaiting_scan /
  awaiting_approval / authenticating / succeeded / needs_login / expired /
  rejected / cancelled / failed`；**未知状态**显示“不支持的操作状态”并停止自动操作。
- 二维码仅在 `awaiting_scan|awaiting_approval` 且 `qrAvailable` 时按
  `{attemptId, generation}` 拉取；请求按 `{accountId, attemptId, generation}` 栅栏，
  409/404 仅重新读取操作、绝不自动新建登录；代数变化立即回收旧图。
- 倒计时用响应 `serverTime` 计算（`expiresAt` 为 Unix 秒），不依赖客户端时钟。
- `awaiting_approval` / `authenticating` 不显示刷新；手动「刷新二维码」经确认框走
  `/api/login/refresh`（取消旧尝试+新尝试），并说明原生无独立刷新端点。
- 取消需确认；确认中/认证中取消有额外风险提示；`authenticationMayBeActive /
  authenticationAcceptedButNotInstalled` 明示需复核账号状态。
- `intent.unknownAcceptance` 显示“结果未知、不会自动重复提交”；
  `lanChallenge:'waiting_for_phone'` 显示局域网可达性指引；
  `confirmedOnline` 仅在 fresh 账号 `authenticated+online` 后成立，否则明示未核验。
- 断开（保留信任）/本地退出（typed 确认「本地退出」、明示非远端撤销、不删历史）。
- 页面内 1.5s 轮询仅在非终止状态继续；隐藏标签页暂停；离开页面停轮询并回收 blob。

## 诚实性约束（不伪造）

- 所有状态、计数、在线与否均来自 API 响应；失败显示错误/旧值+时间戳，绝不回零或编绿。
- 文案区分：待投递事件 ≠ 向联系人发送；accepted ≠ 送达；映射计数 ≠ 聊天总量；
  管理登录 ≠ 微信在线；保存 ≠ 应用生效（saved/applied/restartRequired 分开展示）。

## 可访问性与响应式

- 全部表单控件关联 `label`，错误 `aria-invalid`+`aria-describedby`；
  对话框 `alertdialog` + 焦点圈定 + Esc 关闭 + 还原焦点；导航 `aria-current`；
  toast/状态用 `role=status`/`alert`；图标均 `aria-hidden`，图标按钮有 `aria-label`。
- 触控目标 ≥40/44px；coarse pointer 输入 16px；320/390px 已实测无横向溢出；
  ≤900px 侧栏转抽屉（含背景遮罩、选后关闭、焦点管理）。
- `prefers-reduced-motion` 全局生效；另有减少/关闭动效、高对比偏好；
  状态一律“图形+文字”双编码。

## 本地验证记录

- `npm ci`（零依赖锁定）+ `npm run build` 成功（13 模块，dist≈149KB）；
  `node --check dist/app.js` 通过。
- 早期临时 mock（非交付物）：登录→总览、抽屉导航（修复遮罩 z-index 遮挡侧栏缺陷）、
  端点编辑、保存并应用、深色主题、390px 无横向溢出。
- **真实后端集成**（`scripts/manager-fixture.js`，合成 native）：
  - `GET /api/session` → bootstrap 已在 curl 完成；登录页登录成功。
  - 总览健康链显示真实 fixture 状态（未认证/离线/网关已停止）。
  - `PUT /api/config` revision 0→1→2：保存成功 + `applied:false` + `errors[0].code`
    （如 `auth_required`）如实展示；`lockedFields`（system.host/port）只读标注。
  - `POST /api/login/start`（qr）→ `awaiting_scan`：二维码经
    `/api/login/qr?attemptId&generation` 以 blob: URL 渲染、serverTime 倒计时、
    取消确认框 → `/api/login/cancel` → `已取消` 终止文案。
  - `/api/accounts` 401（未配置时）与恢复后的账号列表均正确分支。
- 未执行：协调方浏览器全矩阵 QA（像素/键盘/读屏）、真实手机扫码（需用户批准）。

## QA 修正记录

### msg_186232867b5b（首启引导缺失）

- 总览在部件区**上方**新增不可隐藏的 `.setup-guide` 横幅，由 `status.setup.phase`
  驱动（administrator/native/account/wechat-login/onebot 五阶段独立文案、步骤列表、
  直达动作按钮与当前事实芯片），ready 后自动消失。
- 健康链与接入进度部件标记 `essential`：即使布局偏好将其设为隐藏，渲染时强制可见，
  编辑器中对应“隐藏”按钮禁用并提示“关键信息不可隐藏”。
- 横幅包含诚实指引：管理登录≠微信在线、未配置原生时无微信副作用、离线不等于故障、
  不会自动重试登录。

### QA（登录开始按钮永久禁用 / 策略选中态）

- 修复：登录成功路径后「开始登录」按钮不再永久禁用；`updateStartAvailability`
  按每次快照更新——进行中（非终止已知状态）禁止重复发起并显示“登录进行中…”，
  终止态（cancelled/expired/failed/needs_login/rejected/succeeded）允许显式
  “发起新的登录”，无操作时恢复“开始登录”。
- 修复：策略分段控件点击后重渲染选中态（aria-pressed 与视觉同步）。

### QA（账号页直接加载误报原生不可达）

- 修复：`#/account` 直接刷新时原生卡片取到 `/api/status` 之前不再误报“不可达”；
  区分 状态读取失败 / 尚无观测（提示不代表离线）/ 未配置 / 真实不可达 四种分支，
  成功读取同步写入全局状态缓存供顶栏使用。

### QA 补充（下游端点可读性）

- 总览 OneBot 下游部件：结构化 `transport.networks` 存在时显示名称+类型；
  当前共享监听形态降级为「HTTP/WS 共享监听（监听中/入站连接数）+ 反向 WS
  （已禁用/已连接/连接中/已停止/未采集）」，禁用与未知明确区别于故障，不再以随机 ID
  或黄色“未就绪”误导；附 OneBot 连接页直达链接。

### QA（分段控件选中态共享修复）

- 共享 `segmented()` 组件点击后立即同步自身 `aria-pressed` 与视觉选中态（此前依赖外层
  重渲染，外观页保存成功但选中态滞后）；主题/字体/密度/策略等所有分段控件一并修复。

### QA（transport.networks 实际结构 / 退出文案）

- 按实际 `/api/status` 结构适配：`networks[]` 项含 `{id,name,state,listening}`；
  `state:'disabled'` 显示「已禁用」，`listening` 显示「监听中」，`state:'running'` 显示
  「运行中」，其余未知值原样呈现，无状态显示「未采集」——禁用不再误报为未就绪。
- 主动退出管理登录后认证页显示普通「管理员登录」，仅 401 过期才显示「会话已过期」。

### QA 文案修正（Cookie/TLS 暗示）

- 安全页的会话 Cookie 说明不再暗示当前支持 HTTPS：本版管理服务仅 HTTP、未实现 TLS
  或可信反向代理认证（与 capabilities 的 `manager-tls` 条目一致），建议仅本机回环或
  SSH 本地端口转发访问，不直接暴露网络。

### QA（顶栏网关徽标不随状态更新）

- 修复：`#/account` 直接刷新时顶栏网关徽标不再缺失。徽标改为订阅式窄范围更新：
  `onStatusTick` 现在返回取消函数，外壳挂载时订阅、路由/外壳销毁时自动退订
  （MutationObserver 检测），初始未知显示「网关：未观测」，状态到达或轮询更新仅替换
  徽标节点，不重建外壳/表单，轮询刷新不会清空输入框；account.js 直接写入状态后通过
  `notifyStatus()` 同步通知订阅者。

## 已知限制（前端）

- 倒计时进度条以登录超时估算比例，仅为视觉参考，不影响判定。
- transport.inspect 的下游明细结构未完全冻结，`connections` 部件对未知字段稳健降级为摘要文本。
- `POST /api/accounts` 仅发送 `{alias}`（契约形状），原生 ID 由管理后端生成。
