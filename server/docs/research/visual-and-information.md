# WeChat OneBot 管理台：视觉与信息架构研究及独立适配建议

> **性质：只读源码研究 + 独立产品规格建议，不是实现或运行验证。**
> 研究对象：本地 `SnowLuma/packages/webui`、相关 `packages/core/src/webui`，以及目标项目的现有网关能力边界。
> SnowLuma 源码快照：`e9faec0e28298c6837ecd41d6132900c7bf08343`。目标项目只按本次读取内容描述；并行开发可能继续改变它。
> 交付范围：仅本报告；未启动浏览器、服务、账号、登录、发信、构建或远端任务。

## 1. 结论与使用边界

值得学习的不是 SnowLuma 的皮肤，而是它把**运行事实、配置意图、操作进度和故障恢复**放进同一管理界面的方式：

1. 左侧一级导航组织任务，顶部提供当前页面与全局工具，中间采用卡片化工作区。
2. 首页同时提供快速判断的数字卡与能够定位问题的详情卡；数据失败不冒充“零条”。
3. 保存成功与运行时应用成功是不同事实，表单和连接状态都必须表达这一区别。
4. 数据读取用有延迟的骨架，用户主动操作用进度；破坏性确认留在模态框，操作结果进入全局反馈区。
5. 响应式不只是缩窄桌面：触控设备使用抽屉导航，手机首页有独立单列顺序与编辑方式。

**适配主张：** WeChat OneBot 应以“一个已绑定账号的协议网关”为中心，而不是复刻“QQ 多进程注入控制台”。优先展示后端身份、账号在线、事件接入、OneBot 下游、待投递事件及发送结果不确定性；暂不实施自由拖拽首页、主题商城、自定义光标或任意 CSS。

### 1.1 许可证与独立实现约束

SnowLuma 明确不是 OSI 开源许可；许可覆盖源码与资产，允许查看学习，但另一个基于该软件的项目、商业使用及公开衍生版受到额外限制，见 [S01]。因此：

- 本文仅提炼行为与通用交互模式，不包含 SnowLuma 的组件实现、CSS 源文、SVG、图片、品牌或原生二进制。
- 下文列出的原项目参数仅作为可审计的**观察事实**，不是要求逐项复制的 token 清单。
- 目标实现必须从自己的需求、DOM、样式、文案、图标授权与 API 契约重新设计；禁止复制代码后改名或改色。
- 这不是“已满足法律上的 clean-room 要求”的保证；参与研究者已经阅读源码。若计划高度近似外观、衍生发行或商业交付，应另行做许可审查或获得权利人书面许可。

## 2. 证据阅读约定

文中 **观察** 表示由所引源码直接支持；**建议** 表示目标管理台的独立方案；**缺口** 表示现有目标代码尚不足以承诺该 UI 能力。

所有 `[Sxx]`、`[Txx]` 都在末尾给出**精确文件和行号**，可沿本地相对链接复核。源码行号以本次快照为准，不表示浏览器实际渲染、屏幕阅读器、色彩对比或性能已测通过。原项目 WebUI 中存在自己的 `components/ui` 与 `components/interior`；本文优先依据实际 WebUI 组件，不能把邻近 `packages/ui` 的同名组件默认当成运行实现。

## 3. 视觉系统库存

### 3.1 色彩、表面与信息层级（观察）

| 项目 | 源码表达的设计意图 | 对管理场景的作用 | 证据 |
| --- | --- | --- | --- |
| 语义色 | background/foreground、card、popover、primary、secondary、muted、accent、destructive、success、warning 分离；默认天空蓝强调色 | 业务组件依赖含义而非固定颜色；浅深色可替换 | [S02] |
| 浅色层级 | 接近白的微冷背景、白卡片、略深侧栏、低对比边界与短/长软阴影 | 将导航 chrome、内容画布、卡片、局部数据面分层，而不是所有盒子同等突出 | [S02]、[S05] |
| 深色层级 | 深色画布、较亮卡片、较暗侧栏；另有 OLED 黑底选项 | 避免把暗色模式简化成整体反相 | [S02]、[S03] |
| 状态色 | 成功绿、警告黄、破坏/错误红；徽章采用浅染背景和文字 | 状态与主操作区分；需要同时保留文本含义 | [S02]、[S09] |
| 日志文字 | 单独定义 log-info/success/warn/error 文字色，而非直接用填充色 | 源码注释明确指出浅底小字用明亮填充色会有对比问题；这是设计意图，不是本次独立审计结果 | [S02] |
| 可访问性层 | 高对比模式加强边框与次要文字；减少动效与完全关闭动效分开 | 把阅读与运动敏感需求视为系统设置 | [S03]、[S04] |

**建议的原创视觉方向：** 使用中性石灰/石墨表面与少量深青绿色主强调色，避免 SnowLuma 的天空蓝品牌表达，也不复制微信官方标志。建立 `surface/page`、`surface/panel`、`surface/raised`、`text/primary`、`text/secondary`、`status/*`、`action/primary`、`focus` 等自己的语义 token。状态必须“图形或图标 + 短文字”，不能单靠红绿；所有小字、徽章、错误和禁用态在两种主题下重新验算对比。

### 3.2 字体、间距与控件（观察 → 建议）

| 维度 | SnowLuma 观察 | 独立适配建议 |
| --- | --- | --- |
| 字体 | 本地系统 sans 栈覆盖常用中日韩字体；mono 用于日志、代码和标识；body 行高 1.5 [S02] | 同样不强依赖网络字体；正文采用用户系统字体，游标/请求号/原生 ID 采用等宽。Opaque ID 不做数值格式化或截断精度转换 |
| 字号 | 卡标题通常 16px 等级、描述 14px；命名 metadata 约 11px、micro 约 10px，仅密集元信息例外 [S02]、[S08] | 正文 14–16px；页面标题 22px、分区标题 16px、辅助说明 12–13px；不让关键错误/状态低于 12px |
| 圆角 | 基准 0.75rem，派生不同等级；卡片 rounded-xl、按钮 rounded-md [S02]、[S07]、[S08] | 自建 6/10/14px 三级，强调克制，避免照抄完整形状体系 |
| 卡片 | 细边界、软阴影；header 20px 内边距、content/footer 20px 且顶部复用 header 间距 [S08] | 内容卡采用 20px 桌面/16px 手机内边距；数据表以分隔线而不是每行嵌套卡片为主 |
| 页面节奏 | 内容 max-w-7xl，超宽屏上限 1600px；横向内边距 16/24/32px；页面区块常用 gap-5 [S05] | 独立使用 4/8/12/16/24/32px 间距标尺；正文限宽 1440px，表单阅读宽度约 760px，避免整屏拉长输入框 |
| 按钮 | 主/破坏/描边/次要/幽灵/链接六种，默认高 40px、大号 48px；focus-visible ring；按压比例 0.96 [S07] | 每卡一个主动作；危险操作只用危险色；touch 点击区至少 44px，不以 icon 的视觉大小当点击区 |
| 触控 | coarse pointer 下共享按钮最小 44px，输入字体至少 16px，减少 iOS 聚焦放大 [S04] | 直接列为验收要求；图标按钮必须有可访问名称；桌面字体缩放不应让触控输入退回小字 |

### 3.3 主题与个性化的范围控制

**观察：** 默认跟随系统、sky 强调色、cozy 密度、0.75rem 圆角、侧栏未钉住、自定义光标关闭、自定义右键菜单开启，默认轮询 3 秒；UI 缩放范围 0.9–1.2。另有预设/自定义强调色、配色方案、背景、字体、密度、时间格式、减少动效、高对比和 CSS 微调。[S10]、[S20]

**建议：** 第一版只提供浅色/深色/跟随系统、紧凑/舒适、高对比、遵循系统减少动效、24/12 小时显示与刷新策略。外观偏好按浏览器本地保存，网关配置由服务端权威管理；不要把浏览器外观修改伪装成服务已重新配置。跨设备同步属于后续能力，未经 API 支持不能承诺。任意 CSS、壁纸上传、复杂色盘和定制光标为 P2 以后，默认不实施。

## 4. 布局与导航库存

### 4.1 一级导航与全局框架（观察）

- 六个一级入口：总览 `/`、进程注入 `/processes`、节点配置 `/config`、日志 `/logs`、调试 `/debug`、系统设置 `/settings`。每项带图标、名称、短任务说明。[S06]
- 导航可排序和显隐，但总览与系统设置不可隐藏，防止隐藏入口后无法恢复。品牌区包括产品名、版本和协议定位；底部可显示更新入口与钉住侧栏。[S06]
- 桌面侧栏默认 64px 图标轨，hover 或**键盘可见焦点**时扩为 248px；编辑态或钉住时固定展开。内部保持 248px 布局再裁切标签，因此宽度动画不让图标和文本反复换行；展开会推移画布而不是遮住它。[S05]
- 顶栏最小 64px，包含页面名/任务描述、可选连接徽章/主题/展示模式、必备登出；登出经过确认框。连接徽章表示 WebUI 后端连接，不等价于每个 QQ 会话和 OneBot 端点均健康。[S11]、[S14]
- 画布是侧栏的 flex 同级区域，桌面有左上圆角；主要页面滚动由内容 ScrollArea 承担。数据内容完成后应释放骨架预留高度，避免再引入不必要的内层滚动。[S05]、[S16]
- 路由页面按需加载，hover/focus 意图预加载；错误和 404 回退 eager 导入，避免页面 chunk 失败时连恢复界面也加载不了。[S12]

### 4.2 WeChat OneBot 独立导航建议

| 一级入口 | 主要问题 | 页面主体与默认动作 | 范围 |
| --- | --- | --- | --- |
| 总览 `/` | 网关现在能否安全工作？哪里有阻塞？ | 健康链、关键计数、阻塞告警、连接摘要；“查看诊断”而非“自动修复” | P0 |
| 账号与后端 `/backend` | 连接的是哪台 native 后端、哪个账号？ | server/account 绑定、验证时间、在线/身份不匹配、事件流；只读验证 | P0；替代进程注入，不做 DLL/Hook 管理 |
| OneBot 连接 `/connections` | 下游端点是否监听/连接？ | HTTP、正向 WS、反向 WS 摘要、客户端计数、错误；敏感地址脱敏 | P0 |
| 事件与发送 `/activity` | 入站事件积压了吗？发送结果确定吗？ | “事件投递”与“发送意图”两个清晰分区；状态筛选和安全详情 | P0 概览；逐条列表需新增能力 |
| 诊断 `/diagnostics` | 如何在不产生消息副作用下排错？ | 脱敏错误码、版本、能力、连接历史/日志（若有）、只读诊断 | P0 只读；写入型调试为 P2 |
| 设置 `/settings` | 改的是个人偏好、服务参数还是凭据？ | 外观、连接与运行参数、存储与隐私、安全、关于 | P0 只读/明确保存能力；非已存在 API 承诺 |

不要默认提供多账号切换器：当前能力明确为 `single_account: true` [T03]。若未来要管理多实例，应先定义实例身份和授权边界，再增加“实例”而非模仿 QQ 账号列表。总览与设置固定可达；第一版无需可隐藏或重排导航。手机使用受控抽屉，选中后关闭并恢复焦点；当前路由用 `aria-current` 标识。

## 5. 首页与信息卡片库存

### 5.1 SnowLuma 首页信息结构（观察）

桌面是 12 列自由网格，网格行高 108px、margin 8px；顶部五张统计卡每张默认占两列，不能因为有 12 列就假定它们均分一整行。连接与告警并排，主机资源和在线会话为大块；便签、链接、账号快捷卡、最近投递默认隐藏。桌面坐标与手机顺序独立，但复用 widget 配置。[S13]

| 卡片 | 信息与交互 | 对目标管理台的启发 |
| --- | --- | --- |
| 服务状态 | 运行中/连接状态，说明是否连到后端 [S14] | 全局接口连通不等于业务链路在线，必须拆开 |
| 在线账号 | 当前已接入数量；请求失败且无数据为破折号；有旧数据则提示更新失败 [S14] | 无数据、失败和零条是三种状态 |
| 进程注入 | 在线进程数、全部进程与可加载数，跳进程页 [S14] | 不适用于目标；替换为 native 后端/事件流健康 |
| 主机与运行时间 | 主机、发行版、架构、系统 uptime 与进程 uptime 分开 [S14] | 可保留进程 uptime；不要把它标成系统 uptime |
| 主机资源 | CPU、内存、runtime 按配置显示；CPU/Node 元信息、手动刷新；旧值可保留且有错误提示 [S15] | 没有目标 API 的 CPU/内存先隐藏，不做假仪表盘 |
| 在线会话 | 账号头像/昵称/ID、筛选排序；空列表与无匹配分别表达，加载失败与旧数据各自显示 [S16] | 单账号使用身份卡；微信原生 ID 不替换成 QQ 号或头像地址 |
| OneBot 连接 | 按账号列端点名、类型、状态、detail、上次错误和时间；可仅看异常、按状态排序 [S17] | “监听”“已连接”“未启用”“应用失败”不能压成一个绿点 |
| 首次接入引导 | 账号资源已成功加载且为空才出现，不是可隐藏 widget [S18] | 只有确认未配置才引导，API 失败时不可误导用户重新初始化 |
| 自定义布局 | 桌面移动/缩放、部件库；手机单列拖动、显隐；有恢复默认 [S18] | 功能复杂且不解决网关核心风险，第一版只用固定布局 |

### 5.2 首页的建议成品结构

**第一屏排序以风险优先：**

1. **不可隐藏的阻塞条**：身份不匹配、游标过期/重放缺口、存储失败、事件待投递达到上限。显示错误码、影响范围、发现时间及“查看恢复步骤”；不提供一键清空数据库或跳游标。
2. **健康链卡**：管理接口 → native 后端 → 已绑定账号 → 原生事件流 → OneBot 下游。每节点显示已验证/离线/未知/过期及采样时间；没有暴露字段时显示“尚无观测能力”。
3. **四张轻量统计卡**：网关运行态、待投递事件、需人工复核的发送、进程运行时间。不要用总消息数当实时吞吐；计数必须有数据范围定义。
4. **两张主卡**：左侧 OneBot 连接，右侧事件与发送摘要；手机先显示异常卡，再显示健康详情。
5. **身份与版本卡**：当前实例/账号、native API 版本、网关版本、能力矩阵及最近验证时间；ID 默认缩写，可显式复制完整非密钥标识。
6. **诊断摘要卡**：最近错误码及发生时间；若目标没有持久错误历史，只显示“当前最后错误”，不能命名为“最近 24 小时告警”。

每张数据卡至少有：标题、数据范围/含义、值或列表、观察时间、更新状态、一个明确详情入口。刷新时保留旧值，不重置成 0；显示“上次成功 HH:mm:ss，更新失败”。页面刷新状态不得覆盖用户正在阅读或编辑的局部状态。

### 5.3 数据可得性与实现缺口

| 所需信息 | 当前目标代码证据 | 可以诚实承诺的 UI | 仍需的契约 |
| --- | --- | --- | --- |
| 总体 online / good | status 将账号、流、后端、halted/closed 合成两种布尔值；`/healthz` 仅返回二者 [T01]、[T02] | 两种含义独立显示：业务在线与网关健康 | 不可仅靠 healthz 推导具体哪个环节失败；细分字段需受鉴权的管理 API |
| 绑定身份 | verify 校验 API v1、serverId、ownUsername，并绑定 accountId；变化触发 halt [T01] | 后端身份/账号绑定异常为阻塞，不提示随便重连切号 | 安全返回身份摘要、验证时间；默认不暴露私密账号信息 |
| 待投递事件 | status.wechat.pending_events；store.stats 有 cursor 和 pendingEvents [T01]、[T04] | 事件待投递计数；游标以字符串展示 | 这些是内部能力，不等价于已有浏览器路由；需要安全序列化与权限控制 |
| 发送统计 | stats 按 prepared/inflight/accepted/needs_review/conflict/failed/cancelled/other 计数 [T04] | 各状态的发送意图统计 | 逐条分页/排序/时间戳并未由该统计接口证明；不要杜撰趋势和列表 API |
| 发送状态查询 | `get_wechat_send_status` 使用幂等键查询；存在 uncertain 分支 [T03]、[T05] | 查询已有意图，而不是重新发送；accepted 不写成“对方已收到” | 安全展示键摘要、原生状态与不确定原因；避免日志记录正文 |
| 下游连接 | gateway.inspect 返回 transport.inspect [T01] | 有内部观测入口的基础 | 本报告不假定 inspect 的每个字段或 HTTP 管理鉴权方案；实现前定义最小 DTO |
| CPU/内存/系统 uptime | SnowLuma `/api/system` 提供这些 [S23]，目标上述接口未证明具备 | 暂不显示或明确未采集 | 若确需展示，独立增加采样，不复用 SnowLuma 服务实现 |
| 配置编辑 | 目标 `loadConfig` 读环境与 secret 文件 [T06] | 显示有效配置与来源、修改后需重启；凭据仅“已配置/未配置” | 当前证据不能支持“WebUI 保存并热应用”；必须另行设计安全持久化、验证、重启策略 |

**重要术语区分：** “事件 outbox 待投递”是网关向 OneBot 下游发布的事件，不是向微信联系人发送消息的队列。[T01] 中事件持久化先于 native ACK；页面不能把“事件已出队”标成“消息送达联系人”。

## 6. 可复用的语义元素与交互规则

这些是建议独立建设的**语义组件职责**，不是移植清单：

| 组件职责 | 必须表达 | 借鉴依据与目标修正 |
| --- | --- | --- |
| `HealthBadge` | 健康/注意/停止/未启用/未知/数据过期；文字、图标、色彩一致 | 原项目连接状态中含 ok/warn/down/degraded/disabled [S17]；目标额外显式区分未知和 stale |
| `MetricCard` | label、数值/破折号、单位、范围、采样时间、更新失败 | [S14] 的“旧值可读”模式；禁止缺失数据自动填 0 |
| `ResourcePanel` | 首次加载、成功空、成功有数据、旧数据+失败、首次失败 | [S16]、[S17]、[S24]；不能仅 `loading/data` 两态 |
| `SettingGroup/Row` | 标题、提示、关联 label、控件、错误和生效策略 | 原项目分组卡+分隔行，手机垂直、较宽屏标签控件并排 [S19] |
| `SaveState` | 未修改、未保存、保存中、已保存待重启/待上线、已应用、应用失败 | [S21]、[S25]；目标无写 API 时只读，不做假保存 |
| `OperationFeedback` | 当前进行中、完成/失败结果、可追踪作用域 | [S22]；目标用右下角桌面反馈区/手机底部安全区，重要错误仍留在原控件 |
| `ConfirmDialog` | 对象、范围、后果、可逆性；取消可见；异步过程中防重复 | WebUI 约定危险动作在 modal [S00]；关闭对话框不等于已取消服务器操作 |
| `InlineValidation` | invalid 与描述关联，必要时 polite announcement | floating-label/validation 的 aria 语义 [S29]；不得把 native token 和消息正文放在错误详情 |
| `IdentityLine` | 来源、绑定范围、完整字符串的安全查看/复制 | 目标 opaque ID 保持字符串 [T00]；区别 native ID 与 OneBot 映射 ID |
| `CapabilityNotice` | 支持/不支持/未验证及数据来源 | 目标当前仅文本等明确能力 [T03]；禁用项解释原因，不展示能点击却必失败的发图/语音按钮 |

操作结果不只依 HTTP 200 判断：SnowLuma 的反馈支持 `resultError`；配置保存后可能 `saved=true` 但 `applied=false` [S22]、[S25]。目标必须独立采用同类领域语义，尤其发送超时、身份不匹配与重放缺口不能变成绿色“操作成功”。高频主题/密度调整无需每次 toast，失败则必须可见。

## 7. 设置 UX 库存与建议

### 7.1 原项目的组织（观察）

- 三组：控制台（外观、数据与格式、账号安全）；SnowLuma（全局配置、存储、通知）；平台（服务、高级、开发者、关于）。活动页由 `?tab=` 表达，未知值回落默认。[S12]、[S19]
- 大屏为约 208px sticky 设置导航，小屏实际是 `flex-wrap` 包裹布局；注释虽然称“scroll strip”，不能据此声称实际为横向滑动条。[S19]
- 设置组使用卡片 header + 描述 + 细分隔行；默认行在 sm 以下垂直排列，在 sm 以上标签控件并排；支持始终 inline/stack 的特殊行。[S19]
- 外观直接生效并保存；包含主题、字体、圆角、缩放、密度、背景、交互与无障碍。账号安全、服务配置、备份恢复与关于各有自己的提交/确认流程，不是统一一种 autosave。[S20]、[S21]
- 节点配置有自动保存状态和手动立即保存入口，离开未保存时确认；状态区分 saving/success/warning/error。[S21]
- 服务监听参数明确标识重启后生效、环境变量覆盖；不能仅回显“已保存”让用户以为当前监听已变化。[S21]、[S23]

### 7.2 目标设置方案（建议）

1. **外观与可访问性**：本地偏好即改即用；显示“仅此浏览器”。保留重置，不提供任意 CSS。
2. **连接与身份（默认只读）**：native URL 的安全摘要、accountId、绑定身份、超时、心跳、反向 WS 是否启用；每项显示配置来源与有效值。密钥不回显，不允许通过地址查询串泄漏。
3. **运行参数**：列出当前生效值与可修改范围；如由环境变量提供则标记“由部署配置管理”。将来有写 API 后才开放编辑，采用明确的校验 → 审阅差异 → 保存 → 应用/待重启结果，不自动执行重启。
4. **存储与恢复**：数据库路径的安全摘要、待处理数、映射规模；保留“不会自动删除历史或待处理记录”说明。禁止“清理一切/重置游标”通用按钮。恢复流程需先规定账号隔离、单进程与备份一致性，再开放 UI。
5. **安全**：管理台会话与 OneBot/native 接口 token 是不同权限域；轮换、会话过期、撤销、TLS 与非本地暴露需单独方案。不能直接复用 OneBot token 当浏览器持久管理凭据。
6. **关于与能力**：网关/native API 版本、当前支持范围、诊断说明、报告缺陷入口；不添加无升级基础设施支撑的“自动更新”按钮。

所有保存入口旁就地显示状态；错误保留草稿，可重试**验证或保存**，不能隐式重试消息发送。浏览器本地“还原默认外观”不得影响数据库、native ACK 或发送意图。

## 8. 动效、过渡及刷新时序

### 8.1 SnowLuma 的具体时序（观察，不要求复制）

| 场景 | 源码时序/运动 | 精确依据 |
| --- | --- | --- |
| 桌面侧栏 | 64 ↔ 248px，260ms，cubic-bezier(0.4,0,0.1,1)；reduce/disable 时 0 | [S05] L60–63 |
| 侧栏标签 | opacity 200ms，内部布局固定宽；选中 pill 用 spring stiffness 380/damping 32 | [S06] L155–156、L235–268 |
| 页面路由切换 | wait 模式；入场 y=10、出场 y=-8，220ms，ease(0.16,1,0.3,1)；明确减少动效分支 | [S05] L159–168 |
| 顶栏页名 | 入/出 x=-8/+8，180ms | [S11] L76–83 |
| 设置面板 | y=8→0、淡入，200ms | [S19] L160–166 |
| 按钮反馈 | 颜色/阴影/scale/opacity 150ms，按压 0.96，reduced-motion 禁止按压缩放 | [S07] |
| 数据骨架 | 120ms 后才显示，已显示则至少 380ms；内容与骨架 spring 交叉淡变，260/34/mass 0.8 | [S26] L6–11、L29–55、L72–85、L124–155 |
| 模态框 | 遮罩入 200ms、出 150ms；surface spring 420/36/mass 0.9，opacity 入 160ms、出 150ms | [S27] |
| dropdown/图标 morph | dropdown 为弹簧而非固定 duration；菜单关闭 opacity 120ms；IconMorph 520/34/mass 0.45 与 crossfade 260/34/mass 0.8 | [S28] |
| 会话卡 | 220ms，delay=30ms+index×40ms，hover 上移 2px | [S16] L1208–1223 |
| 新日志行 | 6px 上移淡入，200ms；源码说明只用于真实新尾行并在高频 burst 抑制 | [S03] L814–826 |
| 主题切换 | View Transitions 圆形 reveal 500ms；API 不可用时瞬时回退，减少动效禁用 | [S04] L930–964 |
| 结果通知 | 自动关闭 5000ms；最多保留约三条结果；README 要求可见倒计时 | [S22] L60–62、L157–170；[S00] L16–21 |
| 404/页面崩溃 | 居中状态面 400ms，y=16、scale=.98→1 | [S30] L24–29 |

**注意：** stiffness/damping/mass 是弹簧物理参数，不是毫秒数，不能把它们写成固定完成时间。仅列出显式时序也不代表所有组件都统一服从减少动效：侧栏和主路由有明确分支，但顶栏/设置页直接声明动画；全局 Motion 配置、操作系统偏好及实际效果仍需独立测试。原项目 CSS 中 reduce-motion 把持续时间压到 0.01ms；hard-disable 去除装饰动画但特意保留 busy spinner。[S04]

刷新方面，原项目约定隐藏标签页暂停前台轮询，等待前一个请求完成再安排下一次；状态 SSE 给 processes/qq-list/connections 推快照，50ms 去抖，REST 用于初读和慢速校准。资源推送会使在途旧 REST 结果失效，失败保留上次值。[S00]、[S24]、[S25]

### 8.2 目标独立动效规格（建议）

- **克制优先：** 普通 hover/focus 100–140ms；局部内容切换 160ms；抽屉/对话框 200ms；页面仅 120–160ms 淡入，不让整页持续位移。
- **数据读取：** 可采用 150ms 延迟与 300ms 最短展示的独立骨架策略；测试 50/200/800ms 响应。快速请求不闪；慢请求有占位；失败转错误而非无限骨架。
- **用户操作：** 立即禁用重复提交并显示明确进行中；未知进度用不定进度/文本，不编造百分比。减少动效下改为静态 busy 图标+状态文字也必须可理解。
- **高频流：** 不为每个事件/计数跳动加弹跳，不让滚动位置被新数据抢走；只有用户启用“跟随最新”才滚到尾部。
- **反馈寿命：** 成功提示可 5 秒自动消失；需人工处理、发送结果未知、存储失败等保留在对应卡与诊断中，不能依赖 5 秒通知作为唯一证据。
- **可访问性：** 操作系统减少动效默认生效，应用可进一步关闭装饰；所有必要状态无需动画即可理解。主题切换使用直接换色，圆形 reveal、定制指针与发光脉冲不列入第一版。
- **刷新策略：** 独立管理 API 若提供 SSE，需可见的连接/断开/数据缺口状态；无 SSE 时采用不重叠、可中止、隐藏暂停的读请求。暂停 UI 刷新不得停止网关 intake/ACK 或事件出队。

## 9. 响应式与可访问性

### 9.1 原项目实际断点（观察）

- **侧栏不是单纯 768px 判断**：宽度至少 768px 且可细指针 hover 才使用桌面 rail，否则抽屉；因此宽触控平板仍可能使用移动导航。[S31]
- 手机抽屉宽 256px、最大 80vw，带无障碍标题/描述，选导航后关闭。[S05]
- 首页网格则只用 `min-width:768px` 判断；因此“平板为抽屉 + 桌面网格”是源码可出现的组合，不应把全应用理解成同一 mobile 布尔值。[S18]、[S31]
- 会话卡 1 列 → sm 2 列 → xl 3 列 → 2xl 4 列；主机资源大屏按可见面板数分列。[S15]、[S16]
- 顶栏说明/连接徽章在 md 以下隐藏，页面图标在 400px 以下隐藏，展示模式按钮在 380px 以下隐藏；安全区用于顶栏、kiosk 退出与首次引导底部。[S05]、[S11]、[S32]
- 触控点击区和 16px 输入文字的特殊规则独立于页面断点。[S04]

### 9.2 目标的独立响应式验收规格

| 范围 | 建议布局与可观察结果 |
| --- | --- |
| 320–599px | 单列；顶部保留菜单/页面名/会话入口，服务状态放页面内不可消失；卡片 16px padding；设置标签在上、控件在下；对话框底部按钮不出屏 |
| 600–1023px | 可放两张统计卡；详情仍按阅读顺序；触控设备用抽屉而非 hover rail；表格可转键值行，必要横滚区有名称 |
| ≥1024px 且 fine pointer | 固定 224px 导航与主画布，最多四统计列、两详情列；第一版不做 hover 推挤画布，避免用户读数时布局移动 |
| ≥1440px | 主内容限宽，不无限扩展表单与长日志行；摘要与详情可并排 |
| 所有范围 | 200% 缩放无整体横向溢出；44px 触控目标；长 ID/URL 能换行或显式查看；只在日志/表格等有理由区域独立滚动；焦点不被骨架/抽屉吞掉 |

键盘需要完成导航、表单、取消和关闭；抽屉与 modal 有焦点管理/返回触发点/Esc 行为；不把所有状态都 `aria-live` 高频播报，只有操作结果与重要变化适度宣布。隐藏的页面工具必须有可达替代入口，不因窄屏丢失关键健康信息。

## 10. 完整页面状态与恢复设计

### 10.1 全局登录、启动和错误

| 状态 | 必须可见的信息 | 动作与禁止项 |
| --- | --- | --- |
| 应用壳/权限状态加载 | 产品名、正在验证管理会话、可访问 busy 文本 | 不能在完成鉴权前请求敏感身份/配置；超时后可重试读取 |
| 未登录 | 独立品牌登录面、管理认证说明、密码/token 输入与可见性、就地错误 | 不展示 native/OneBot 密钥；不假定目标已经有密码/TOTP API；管理会话契约是实现前置 |
| 登录提交中 | 提交锁定、进行中、可取消本地等待（若实现允许） | 不因网络超时反复自动提交或泄露认证错误细节 |
| 登录失败/过期 | 可区分凭据无效、会话过期、网络不可达；保留非敏感用户名，清空敏感值 | 旧请求的 401 不应登出已经建立的新会话；重新登录不重复任何发送操作 |
| 后端不可达 | 管理台自身可用、后端离线/未知、最后成功时间、受影响功能 | 保留旧摘要并标 stale；重试只读健康检查，禁止自动切换账号/数据库 |
| 403/权限不足 | 当前权限不能访问，安全的返回入口 | 不把 403 变成空列表，也不不断要求重新输入正确密码 |
| 404 | 地址无效、回总览 | 回退与页面分包解耦，参照 [S12]、[S30] 的恢复意图独立实现 |
| 页面渲染/资源加载失败 | 页面级错误、重试/重新加载/返回总览、安全关联号 | 不把原始异常对象/栈/URL 中的密钥直接渲染；回退必须能独立加载 |
| fatal halted | 具体错误码、身份/游标/存储影响、当前是否停止 intake | 明确需人工排查；不提供自动重放写入、一键换身份或删除数据库 |

SnowLuma 首次引导根据 `needsConsent`、`mustChangePassword` 动态构造不可跳过步骤，协议正文是主要阅读面，底部动作在手机两列、较宽屏并排；开发者页可安全重放而不持久化测试同意/密码。[S00]、[S32]。目标应借鉴“服务端事实决定步骤”和可验证的布局，不复制它的协议文本或密码机制。

### 10.2 目标 first-run（建议，不执行 live 登录）

1. **部署检查**：显示独立管理认证是否配置、是否仅回环访问、数据库是否可用；未知项为未知，不提前勾绿。
2. **后端配置说明**：说明 native URL/密钥来源以及单账号约束；默认不在浏览器收集已有 native token。若未来确需写入，必须采用不回显、独立权限及安全存储流程。
3. **只读身份核验**：由明确的“验证现有配置”发起安全查询，显示 server/account 绑定与不匹配错误；此研究不运行该动作，也不通过 UI 自动登录微信。
4. **OneBot 接入说明**：展示安全的监听地址、认证已配置状态、支持的传输；给出独立生成的示例，不包含真实 token。
5. **能力与风险确认**：说明当前文本支持、联系人目录不等于已验证好友、不确定发送不自动重试、初始游标可能跳过历史；不能默认勾选“跳过历史”或改动游标。
6. **完成页**：只在必需检查有明确结果时进入总览；未完成允许返回部署说明。完成向导不自动发测试消息，不自动清理旧记录。

向导在手机保持正文为主与底部动作可达；文字超长可滚动但不把所有步骤锁死为多个嵌套滚动区。所需真实微信登录仍由 native 产品的受支持流程承担，而非仿造 QQ 注入页。

### 10.3 各业务页面的 full / empty / loading / error

| 页面 | Full | Empty（必须成功确认） | Loading | Error / stale 与恢复 |
| --- | --- | --- | --- | --- |
| 总览 | 健康链、四指标、连接与事件摘要、身份版本 | 新部署没有下游/无事件；给“查看配置说明”，不是“没有任何数据”大空屏 | 页面壳立即出现，各卡独立骨架 | 某卡失败只影响该卡；全局阻塞条与旧值同在；不把失败值置 0 |
| 账号与后端 | 一个绑定账号、后端身份、在线/流/验证事实 | 确认未配置显示部署步骤；“未登录”与“未配置”分开 | 身份核验 busy，字段不可先填假默认 | 身份变化标阻塞；保留已知绑定，不自动接受新身份；只读复核入口 |
| OneBot 连接 | 已配置传输、运行状态、客户端/错误摘要 | “未配置端点”与“已监听但无客户端”不同；后者不是错误 | 首读骨架，刷新保留上次列表 | 配置有效但启动失败就地显示；无管理写能力时只有部署修改说明 |
| 事件投递 | cursor 字符串、pending、队列上限、已知接入状态 | pending=0 表达“当前无待投递事件”，不等于从未有消息 | 计数骨架，队列列表若未支持就不出现 | outbox_full、流断开、cursor expired 有各自说明；不清空队列、不自动跳 cursor |
| 发送意图 | 状态分组/计数，若未来有列表则可查看安全摘要 | “尚无发送意图”与“筛选无结果”分开，后者可清筛选 | 保留筛选，查询状态仅重复读 | needs_review/unknown 持久警示，仅查询原意图；绝不“重试发送”新建幂等键 |
| 诊断 | 错误码、版本、能力与安全说明 | “当前无已知错误”而不是“所有系统正常”；没有历史 API 就不画空时间线 | 控制区域正常可用，数据区占位 | malformed/断流明确可见；不得静默替换空数组；日志如有实现默认不含消息正文 |
| 设置 | 有效配置+来源、外观控件、安全/存储说明 | 未配置的可选传输显示未启用，不当作加载失败 | 禁止让还没读到的配置以默认值被自动保存 | 校验错误定位字段；保存失败保留草稿；saved-not-applied 与 restart-required 明确 |

“无匹配”必须显示当前筛选和清除入口；“空”必须对应一次成功读取；“未知/未采集”不能用空状态插画掩盖。首次失败给重试；有旧数据失败给时间与 stale 标记；重要错误在原控件持续存在，即使通知已经关闭。

## 11. 优先级与独立实现验收清单

以下为待实施验收，不代表本次已通过运行测试。

### P0：安全与事实准确，发布阻断项

- [ ] **原创交付边界**：新实现不导入/复制 SnowLuma 源码、CSS、图片、SVG、原生文件、品牌或协议文本；依赖逐项核许可；相似性/商业使用疑问经过额外审查。
- [ ] **导航与范围**：总览、账号与后端、OneBot 连接、事件与发送、诊断、设置可达；不存在 QQ 注入、多账号、图片/语音等不支持功能的假入口。
- [ ] **健康拆分**：fixture 覆盖 good=true/online=false、后端未知、账号离线、流断开、halted；每种状态文案不互相冒充。[T01]、[T02]
- [ ] **数据五态**：每个资源至少测初次加载、成功有数据、成功空、首次失败、旧数据+刷新失败；失败不转 0、空列表或绿色成功。
- [ ] **幂等与不确定性**：accepted/needs_review/unknown/conflict 等状态有独立文案；刷新、路由切换、重试查询均不增加发送次数；没有自动重发 uncertain send。[T00]、[T05]
- [ ] **事件语义**：pending event 与 send intent 不混称；cursor/native ID 以原始字符串无损显示；数据缺口/身份不匹配不被自动恢复或清库。
- [ ] **鉴权边界**：敏感管理 API 先鉴权；native/OneBot token 不作为可回显 UI 值，不进入日志、URL、导出或错误；公开 healthz 不扩成公开敏感详情。
- [ ] **保存真实性**：无写 API 的设置只读；有写 API 后校验 saved/applied/online/errors/restart-required 的真实领域结果，不根据 HTTP 200 显示“全部生效”。
- [ ] **页面恢复**：登录失败/会话过期、后端离线、403、404、chunk/render failure、fatal halted 都有可达安全恢复；回退页不依赖失败的页面 chunk。
- [ ] **关键窄屏信息**：320px 与 200% 缩放时无整体横溢，服务状态与阻塞原因仍可见，触控目标 ≥44px；键盘能操作抽屉/对话框并返回焦点。

### P1：完整管理体验

- [ ] 首页卡片都有范围说明、采样时间、上次成功时间和详情入口；没有无数据支持的 CPU 仪表盘、吞吐趋势或最近告警历史。
- [ ] 150ms 延迟/300ms 最短骨架在快速/中速/慢速 fixture 下无闪烁、无永久占位；数据完成释放预留高度，不制造多重页面滚动。
- [ ] 只读刷新不重叠、隐藏暂停、返回时校准；旧请求不能覆盖新 SSE 或新会话，暂停 UI 不影响网关 intake/ACK。
- [ ] 操作反馈与原控件错误一致；关键错误不因 toast 超时消失；不定进度不显示虚假完成百分比。
- [ ] 浅/深/系统主题、高对比、减少动效、常规密度与紧凑密度都经过可读性与焦点验收；业务状态不用颜色单独编码。
- [ ] first-run 在成功核验和失败分支均可恢复，手机正文与 footer 可读；不调用微信登录、不发测试消息、不改初始游标。
- [ ] 配置来源/有效值/待重启状态可解释；日志/诊断导出若实现，明确范围且不包含 token、正文与私密账号数据。

### P2：经过实际需求验证后再做

- [ ] 可选卡片显隐/顺序编辑有恢复默认且不能隐藏必需入口；先支持键盘等价操作，再考虑自由拖拽。
- [ ] 多实例管理、只读趋势、受控诊断历史在数据契约和隔离策略完成后追加。
- [ ] 写入型调试、通知渠道、备份恢复、软件更新分别进行权限/副作用审查；不能仅因参考项目有入口就添加。
- [ ] 任意 CSS、壁纸、复杂主题、定制光标、全局右键菜单保持非必需，默认不进入路线图。

## 12. 适配限制与本次验证结论

1. **源码推断不是截图证据。** 本次未开浏览器，无法确认实际像素、动画帧率、手机键盘、屏幕阅读器、色彩对比或路由焦点行为；所有视觉结论均指源码表达的意图。
2. **协议运行模型不同。** SnowLuma 管 QQ 多进程/多账号/注入，目标是已 provision/login 的单账号 native HTTP/SSE 网关；不能移植进程发现、Hook 生命周期或 QQ 头像等假设。
3. **管理 API 缺口。** 目标有内部 inspect/stats、OneBot actions 与 healthz，不足以证明已有浏览器会话、逐条活动列表、日志历史、配置写入、备份、热重载、升级、通知或多实例 API。建议页面必须随真实能力降级，不伪造功能。
4. **持久化语义不可弱化。** 目标要求发送意图先持久化、入站/outbox/cursor 在 ACK 前事务落盘，未知发送不自动重试，单进程/单库、历史不自动删除；这些比参考项目的装饰或布局编辑优先。[T00]、[T01]
5. **数据时间范围有限。** stats 的累计计数不是时间序列；last_error 不是可审计告警历史；startedAt 不是系统 uptime。需要新数据时先定义来源和生命周期。
6. **动效跨层。** CSS、Motion 与第三方组件的行为叠加，源码常量不保证实机一致；弹簧时长不能固定化，减少动效也需真正逐页测试。
7. **许可证不是通用复用许可。** 只读研究不授权复制、移植或衍生发行；本报告不是法律意见。
8. **未执行运行测试。** 本次只有文档新增，不运行 `npm test`、`npm run check` 或容器 smoke；它们验证实现而非研究文字。已进行报告结构、引用文件/行号边界与 Markdown 空白检查；实施阶段仍须按目标 `AGENTS.md` 执行全部隔离测试，不接触真实账号或发送目标。

## 13. 源码证据索引（精确文件/行号）

相对路径从本报告所在的 `docs/research/` 起算。源码归各自项目所有，仅供定位研究事实。

### SnowLuma

- **S00** — [WebUI 交互约定：反馈、骨架、轮询、错误、配置、首次引导](../../../SnowLuma/packages/webui/README.md#L14-L45)。
- **S01** — [LICENSE：学习范围及复用/商业/衍生限制](../../../SnowLuma/LICENSE#L12-L105)。
- **S02** — [index.css：语义色、浅深色、阴影、字体、字号、圆角、基础密度](../../../SnowLuma/packages/webui/src/index.css#L9-L214)。
- **S03** — [index.css：OLED、侧栏样式、高对比、日志行动画](../../../SnowLuma/packages/webui/src/index.css#L767-L826)。
- **S04** — [index.css：reduce/hard-disable、触控、主题 reveal](../../../SnowLuma/packages/webui/src/index.css#L854-L964)。
- **S05** — [main-layout.tsx：侧栏、抽屉、画布、内容限宽与路由动画](../../../SnowLuma/packages/webui/src/components/layout/main-layout.tsx#L22-L175)。
- **S06** — [sidebar.tsx：导航、不可隐藏入口、品牌、选中态与钉住](../../../SnowLuma/packages/webui/src/components/layout/sidebar.tsx#L36-L357)。
- **S07** — [button.tsx：变体、尺寸、150ms 与按压反馈](../../../SnowLuma/packages/webui/src/components/ui/button.tsx#L6-L34)。
- **S08** — [card.tsx：卡片表面、字号与 header/content/footer 间距](../../../SnowLuma/packages/webui/src/components/ui/card.tsx#L4-L55)。
- **S09** — [badge.tsx：状态徽章语义变体](../../../SnowLuma/packages/webui/src/components/ui/badge.tsx#L5-L19)。
- **S10** — [ThemeContext.tsx：默认外观、缩放和轮询](../../../SnowLuma/packages/webui/src/contexts/ThemeContext.tsx#L194-L234)；[选项：圆角、轮询、字体](../../../SnowLuma/packages/webui/src/contexts/ThemeContext.tsx#L111-L157)。
- **S11** — [top-bar.tsx：全局工具、断点、标题动画与登出确认](../../../SnowLuma/packages/webui/src/components/layout/top-bar.tsx#L14-L153)。
- **S12** — [router/index.tsx：懒加载、设置深链验证、错误回退](../../../SnowLuma/packages/webui/src/router/index.tsx#L9-L109)。
- **S13** — [dashboard-layout.ts：网格尺寸、默认卡片与手机顺序](../../../SnowLuma/packages/webui/src/lib/dashboard-layout.ts#L3-L122)。
- **S14** — [overview-page.tsx：五张统计卡的数据含义与失败文案](../../../SnowLuma/packages/webui/src/components/pages/overview-page.tsx#L776-L872)。
- **S15** — [overview-page.tsx：主机资源与分列选择](../../../SnowLuma/packages/webui/src/components/pages/overview-page.tsx#L883-L932)。
- **S16** — [overview-page.tsx：会话筛选、空/错/旧值、卡片断点与动效](../../../SnowLuma/packages/webui/src/components/pages/overview-page.tsx#L1142-L1253)。
- **S17** — [overview-page.tsx：连接状态标签、筛选、详情与资源状态](../../../SnowLuma/packages/webui/src/components/pages/overview-page.tsx#L1258-L1439)。
- **S18** — [overview-page.tsx：桌面/手机布局、编辑与首次接入引导](../../../SnowLuma/packages/webui/src/components/pages/overview-page.tsx#L119-L310)。
- **S19** — [settings-page.tsx：分组、URL 状态、响应式导航](../../../SnowLuma/packages/webui/src/components/pages/settings-page.tsx#L112-L239)；[行布局与设置组](../../../SnowLuma/packages/webui/src/components/pages/settings-page.tsx#L300-L402)。
- **S20** — [settings-page.tsx：外观即时保存与控件、交互/无障碍选项](../../../SnowLuma/packages/webui/src/components/pages/settings-page.tsx#L577-L900)。
- **S21** — [config-page.tsx：autosave/立即保存](../../../SnowLuma/packages/webui/src/components/pages/config-page.tsx#L105-L144)；[未保存确认](../../../SnowLuma/packages/webui/src/components/pages/config-page.tsx#L371-L377)；[保存状态展示](../../../SnowLuma/packages/webui/src/components/pages/config-page.tsx#L433-L473)；[system-panel.tsx：覆盖标识与重启说明](../../../SnowLuma/packages/webui/src/components/settings/system-panel.tsx#L287-L310)。
- **S22** — [ActionFeedbackContext.tsx：领域错误、结果寿命与通知队列](../../../SnowLuma/packages/webui/src/contexts/ActionFeedbackContext.tsx#L23-L170)。
- **S23** — [core webui/server.ts：status 与 system 信息采样/响应](../../../SnowLuma/packages/core/src/webui/server.ts#L1286-L1385)。
- **S24** — [app-resources.ts：ready/error、旧值保留、版本防竞态与推送](../../../SnowLuma/packages/webui/src/lib/app-resources.ts#L4-L147)。
- **S25** — [core webui/server.ts：账号/连接 REST 与 SSE 快照](../../../SnowLuma/packages/core/src/webui/server.ts#L1753-L1833)；[配置 GET 只读](../../../SnowLuma/packages/core/src/webui/server.ts#L1941-L1953)；[saved/applied/online/errors 结果](../../../SnowLuma/packages/core/src/webui/server.ts#L2022-L2065)。
- **S26** — [skeleton-swap.tsx：延迟、最短可见、交叉淡变及 aria 语义](../../../SnowLuma/packages/webui/src/components/interior/skeleton-swap.tsx#L6-L184)。
- **S27** — [modal.tsx：模态遮罩与 surface 动画](../../../SnowLuma/packages/webui/src/components/interior/modal.tsx#L472-L502)。
- **S28** — [dropdown.tsx：弹簧参数](../../../SnowLuma/packages/webui/src/components/interior/dropdown.tsx#L8-L13)；[dropdown 动画](../../../SnowLuma/packages/webui/src/components/interior/dropdown.tsx#L375-L399)；[icon-morph.tsx 参数](../../../SnowLuma/packages/webui/src/components/interior/icon-morph.tsx#L6-L8)。
- **S29** — [floating-label.tsx：required/invalid/describedby](../../../SnowLuma/packages/webui/src/components/interior/floating-label.tsx#L221-L223)；[inline-validation.tsx：状态播报](../../../SnowLuma/packages/webui/src/components/interior/inline-validation.tsx#L296-L298)。
- **S30** — [status-screens.tsx：404、页面错误与恢复面](../../../SnowLuma/packages/webui/src/components/pages/status-screens.tsx#L24-L95)。
- **S31** — [use-media-query.ts：宽度与 fine pointer 联合判断桌面侧栏](../../../SnowLuma/packages/webui/src/hooks/use-media-query.ts#L24-L31)。
- **S32** — [onboarding-steps.ts：动态必需步骤](../../../SnowLuma/packages/webui/src/components/pages/onboarding-steps.ts#L1-L28)；[onboarding-wizard-page.tsx：步骤、页面与安全区](../../../SnowLuma/packages/webui/src/components/pages/onboarding-wizard-page.tsx#L92-L189)；[正文与响应式 footer](../../../SnowLuma/packages/webui/src/components/pages/onboarding-wizard-page.tsx#L238-L354)。

### 目标 agent-wechat-onebot

- **T00** — [AGENTS.md：独立实现、持久化、隐私与验证边界](../../AGENTS.md#L1-L11)。
- **T01** — [gateway.js：健康、绑定身份、入站与 ACK、内部 inspect](../../src/gateway.js#L7-L141)。
- **T02** — [transports.js：公开 healthz 的最小 online/good 响应及其后鉴权](../../src/transports.js#L212-L225)。
- **T03** — [actions.js：状态查询与能力声明](../../src/actions.js#L112-L122)。
- **T04** — [store.js：计数、游标及发送意图状态统计](../../src/store.js#L347-L365)。
- **T05** — [actions.js：不确定发送及状态复核路径](../../src/actions.js#L160-L220)。
- **T06** — [config.js：环境配置、凭据文件、单账号、超时与传输参数](../../src/config.js#L10-L46)。

[S00]: ../../../SnowLuma/packages/webui/README.md#L14-L45
[S01]: ../../../SnowLuma/LICENSE#L12-L105
[S02]: ../../../SnowLuma/packages/webui/src/index.css#L9-L214
[S03]: ../../../SnowLuma/packages/webui/src/index.css#L767-L826
[S04]: ../../../SnowLuma/packages/webui/src/index.css#L854-L964
[S05]: ../../../SnowLuma/packages/webui/src/components/layout/main-layout.tsx#L22-L175
[S06]: ../../../SnowLuma/packages/webui/src/components/layout/sidebar.tsx#L36-L357
[S07]: ../../../SnowLuma/packages/webui/src/components/ui/button.tsx#L6-L34
[S08]: ../../../SnowLuma/packages/webui/src/components/ui/card.tsx#L4-L55
[S09]: ../../../SnowLuma/packages/webui/src/components/ui/badge.tsx#L5-L19
[S10]: ../../../SnowLuma/packages/webui/src/contexts/ThemeContext.tsx#L194-L234
[S11]: ../../../SnowLuma/packages/webui/src/components/layout/top-bar.tsx#L14-L153
[S12]: ../../../SnowLuma/packages/webui/src/router/index.tsx#L9-L109
[S13]: ../../../SnowLuma/packages/webui/src/lib/dashboard-layout.ts#L3-L122
[S14]: ../../../SnowLuma/packages/webui/src/components/pages/overview-page.tsx#L776-L872
[S15]: ../../../SnowLuma/packages/webui/src/components/pages/overview-page.tsx#L883-L932
[S16]: ../../../SnowLuma/packages/webui/src/components/pages/overview-page.tsx#L1142-L1253
[S17]: ../../../SnowLuma/packages/webui/src/components/pages/overview-page.tsx#L1258-L1439
[S18]: ../../../SnowLuma/packages/webui/src/components/pages/overview-page.tsx#L119-L310
[S19]: ../../../SnowLuma/packages/webui/src/components/pages/settings-page.tsx#L112-L239
[S20]: ../../../SnowLuma/packages/webui/src/components/pages/settings-page.tsx#L577-L900
[S21]: ../../../SnowLuma/packages/webui/src/components/pages/config-page.tsx#L433-L473
[S22]: ../../../SnowLuma/packages/webui/src/contexts/ActionFeedbackContext.tsx#L23-L170
[S23]: ../../../SnowLuma/packages/core/src/webui/server.ts#L1286-L1385
[S24]: ../../../SnowLuma/packages/webui/src/lib/app-resources.ts#L4-L147
[S25]: ../../../SnowLuma/packages/core/src/webui/server.ts#L2022-L2065
[S26]: ../../../SnowLuma/packages/webui/src/components/interior/skeleton-swap.tsx#L6-L184
[S27]: ../../../SnowLuma/packages/webui/src/components/interior/modal.tsx#L472-L502
[S28]: ../../../SnowLuma/packages/webui/src/components/interior/dropdown.tsx#L375-L399
[S29]: ../../../SnowLuma/packages/webui/src/components/interior/floating-label.tsx#L221-L223
[S30]: ../../../SnowLuma/packages/webui/src/components/pages/status-screens.tsx#L24-L95
[S31]: ../../../SnowLuma/packages/webui/src/hooks/use-media-query.ts#L24-L31
[S32]: ../../../SnowLuma/packages/webui/src/components/pages/onboarding-wizard-page.tsx#L238-L354
[T00]: ../../AGENTS.md#L1-L11
[T01]: ../../src/gateway.js#L7-L141
[T02]: ../../src/transports.js#L212-L225
[T03]: ../../src/actions.js#L112-L122
[T04]: ../../src/store.js#L347-L365
[T05]: ../../src/actions.js#L160-L220
[T06]: ../../src/config.js#L10-L46
