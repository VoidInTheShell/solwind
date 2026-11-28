# 保留现有视觉风格的 shadcn/ui 全量迁移执行计划

- 编制日期：2026-11-03。
- 状态：**待执行计划，不代表迁移已经实施**。
- 本轮检查：仅新增计划文档；已校验Markdown结构与部署验证manifest，现有实现和产物未改变。未重新运行应用测试或容器构建；历史159/71仅作为迁移基线，不冒充新方案验证结果。
- 本轮范围：源码盘点、组件选型、实施顺序和验收设计；不安装依赖、不修改前端、不切换生产镜像。
- 目标：前端所有页面和通用交互改用 shadcn/ui 组件体系，保留当前青玉／石墨视觉、信息架构、业务语义和已验证的安全边界。

## 1. 先明确“全量更换”的含义

采用官方 shadcn/ui 的 React 组件源码，落入项目自己的 `components/ui/`，统一定制主题和 variants；**不是给现有 DOM 控件加几个相似的 class，也不是套用 shadcn 默认黑白后台模板**。

必须迁移：管理认证、应用外壳、微信登录全部状态、在线身份卡、两种日志、总览、OneBot 编辑器、全部设置分组，以及 standalone 模式的账号与原生后端页面。

保留 React 原生语义元素：`main`、`header`、`time`、`dl/dt/dd`、纯文本、二维码 `img` 和品牌 SVG。这些不是遗漏替换的控件。shadcn 没有微信登录状态机、二维码生成器或业务健康链；此类部件应由 shadcn 基础组件**组合**实现，不能伪称有一个官方“微信组件”。

### 1.1 不得改变的业务边界

1. 后端 API、Cookie/CSRF、严格 Host/Origin、OneBot 事件字段和数字 ID 映射不变；原生 token 不进入浏览器。
2. 同一镜像自动启动 native，无新增前端服务器／SSR／Next.js；托管模式不重新暴露 native URL/token/account 输入。
3. 原微信登录与资料卷、管理密码验证器、配置修订、outbox、游标和发送意图均保留，不初始化或重置。
4. 自动准备真实二维码的既有流程保留；手机确认仍由用户完成。未知结果不得因组件重挂载而重新 POST。
5. 轮询为用户手动配置的 0–60 整数秒、默认3秒；消息日志独立刷新开关及两类显示筛选，与 OneBot 全局转发筛选独立。
6. 私聊来源仍为 `用户ID（微信名）`；群聊仍为 `群聊名[群聊ID]（发言人ID, 微信名）`。显示名仅供 WebUI，缺失诚实显示“未获取”。
7. 消息日志最新在前、缓存最多200条；运行日志保留现有正序与底部跟随，**共用视觉组件，不强行统一两者的排序和滚动策略**。
8. 不增加真实发送、自动回复、自动重试不确定写请求；不修改独立 SnowLuma 服务或相邻源码。
9. **界面文案只保留配置核心必要提示。**必须删除无配置价值的宣传语、部署自述、内部实现描述与后端机制铺陈，例如「手机扫码完成连接，无需任何配置」「客户端已内置后端，无需任何配置……」「原生网关 · 独立实现」「内置后端」「会话 Cookie HttpOnly · SameSite=Strict……」「本版仅 HTTP／未实现 TLS」等。迁移不得把这些文案原样搬进新组件，也不得在迁移中新增同类说明。
   - 判定标准：删除某句后，用户仍能完成该页面的全部配置与操作，则该句应删除。
   - 保留范围仅限：字段标签与格式限制、错误／失败原因、状态未知或陈旧的诚实标注、缺失数据的「未获取」、会改变操作后果的确认文案（例如取消登录可能无法撤销、修改密码会撤销全部会话）、留空即保留密钥等直接影响输入正确性的提示。
   - 不保留：部署拓扑自述、Cookie／CSP／CSRF 实现细节、权限域内部区分、上游文档限制综述、组件或设计系统自述、脚注式免责声明。
10. 不提供「能力与限制」这类无配置价值的设置子页；仅在后端确有用户可配置项的页面提供入口。

## 2. 现状盘点与迁移结论

| 位置 | 当前实现 | 迁移影响 |
| --- | --- | --- |
| `webui/build.mjs`、`webui/package.json` | 无框架、零构建依赖，拼接 ESM 为单个 IIFE `dist/app.js` | 不能直接运行 React/shadcn；需要替换构建链，而非沿用拼接器 |
| `src/lib/dom.js` | 自制 card、badge、notice、field、switch、segmented、toast、确认框和 SVG | 基础组件全部迁移，业务封装保留同等语义 |
| `src/lib/shell.js`、`src/main.js` | hash 路由、侧栏、顶栏、移动抽屉、托管/standalone 导航 | 用 Sidebar/Sheet 重建，保留 URL 和不同模式可见性 |
| `src/lib/api.js`、`state.js`、`config.js` | 同源API、15秒超时、外部中止、认证世代、轮询、修订控制 | 优先复用纯逻辑，重构订阅与生命周期，不同时重写协议层 |
| `src/views/client.js`、`account.js` | 自动扫码和 standalone 手动账号登录状态机；QR世代/Blob栅栏 | 转为 controller + hooks + 纯展示，禁止把写请求直接挂在易重跑的 effect 中 |
| `src/views/online.js` | 原生头像/资料、身份隔离缓存、收到消息窗口与筛选 | 拆为身份卡、消息控制器和共享日志；保留中止、缓存边界和去重 |
| `src/lib/log-view.js`、`views/logs.js` | 两种日志共用容器/条目；运行日志另有级别/换行/跟随 | 迁移为同一套 React LogSurface/LogEntry，不做两套UI |
| `views/onebot.js` | 四类端点、全局过滤、密钥留空保留、保存/应用、底部操作条 | 保持展开式编辑，不擅自改成隐藏字段的向导或弹窗 |
| `views/overview.js` | 健康链、下游、存储、资源、发送/事件、接入进度与部件排序 | 以 Card/Item/Badge/Progress 组合，不新增虚构趋势图 |
| `views/settings.js` | 原生、网关、系统、外观、布局、安全；模式控制 | 全部分组迁移，保留字段限制、只读锁定和偏好即时应用。「能力与限制」子页已移除，不迁移 |
| `styles/base.css`、`components.css`、`views.css` | 主题令牌、响应式、动效、密度、可访问性、业务布局 | 抽出设计令牌与业务样式；替换原控件样式，不清空现有设计 |
| `webui/dom-smoke.mjs` | 简化 DOM 中 eval IIFE，71条回归基线 | 不能宣称原脚本直接兼容 React；需要逐项迁移断言到新测试环境 |
| 根 `Dockerfile`、`src/manager.js` | 本地前端构建阶段，Node托管dist，既有CSP与安全静态资源路径 | 保持运行拓扑；核验 Vite assets，不为新构建放宽鉴权或CSP |

## 3. 技术方案与依赖原则

### 3.1 推荐方案

- React 19 系列 + React DOM；**JavaScript/JSX、ESM**，与现有项目一致。官方 CLI 支持 `components.json` 中 `tsx: false`。
- Vite + Tailwind CSS 4，构建到现有 `webui/dist/`；生产仍由原 Node 管理服务托管。
- 官方 shadcn/ui **Radix 这一套组件实现**，按需复制源码，不混搭 Base UI/React Aria 的不同组件API。
- CSS variables 主题模式；优先选择官方 **Radix / new-york** 作为源码基底（与官方JavaScript配置示例一致），初始化后立即映射为本项目主题，不把预设配色视作最终设计。锁定CLI若已调整该style名称，须先记录对应迁移关系并审核源码，不能混用新旧生成风格。
- React Router 暂不引入：保持 `#/client`、`#/overview`、`#/onebot`、`#/logs`、`#/settings?tab=...`；实现小型受测 hash 路由适配器，旧 `#/account` 托管重定向继续有效。
- 不默认引入 TanStack Query、全局状态库、表单库、图表库。先复用当前API、校验和请求调度，避免新库的自动重试、窗口聚焦刷新、轮询默认值改变行为。
- 表单首选 Field + 受控输入 + 当前校验函数；后端仍为最终校验源。复杂表单确有收益时再单独论证 React Hook Form，不为组件迁移强行添加。
- 图标可保留原创 SVG 并封装 React Icon；官方组件确实引用 lucide-react 时仅保留所需图标并 tree-shake。品牌标识、线宽和图标尺寸以当前风格为准。

### 3.2 可复现与边界

依赖只加入 `webui/package.json`；根后端继续保持现有最小运行依赖。执行时核对兼容稳定版本并锁定 lockfile、CLI版本和 registry 风格，审阅新增组件源码、传递依赖及许可证；生产构建不使用浮动 `latest` 拉源码。

不新增 CDN、远程字体、外部脚本、埋点、Service Worker、凭据持久缓存。生产无 Vite dev server；不用 `unsafe-eval`，不因开发 HMR 需求改变生产 CSP。

## 4. 通用组件逐项选型

| 现有部件／功能 | 最合适的 shadcn 组件 | 选择理由与保真要求 |
| --- | --- | --- |
| 桌面左侧主导航 | SidebarProvider、Sidebar、SidebarHeader/Content/Footer、SidebarMenu/Button | 本就是应用侧栏；不要用横向 Navigation Menu 替代。保持232px和当前选中底色，不新增图标折叠模式 |
| 移动端左滑导航 | Sidebar 的移动 Sheet／SheetContent | 现有是侧边抽屉而非底部面板；不用 Drawer 改变方向。保留900px断点与 `min(280px,84vw)` 宽度、Esc/遮罩关闭及焦点归还 |
| 顶栏、刷新、增删、上下移动、显隐密码按钮 | Button及本地 variants、Tooltip | 对应 primary/outline/ghost/destructive/soft/sm/icon；图标按钮仍有中文aria-label，Tooltip不是唯一标签 |
| 面板和卡片 | Card、CardHeader/Title/Description/Content/Footer/Action | 保留圆角、阴影和头部横向操作区域；不接受默认Card的更大间距造成全面变形 |
| 在线／运行／失败／未知状态 | Badge + 本地StatusBadge语义变体 | 补充success/warning/info/muted等，不把所有状态仅分成default/destructive；保留小圆点和文字，不只靠颜色 |
| 提示、失败、能力警告 | Alert、AlertTitle、AlertDescription | 内联持久状态用Alert而非一闪而过toast；区分role=alert与status，未知/失败不能显示成功 |
| 一次性成功／失败通知 | Sonner的Toaster与toast | 位置仍右下、最多3条、约5秒，保留细侧边状态色和现有表面，不换成与页面割裂的默认样式 |
| 删除端点、退出管理、刷新/取消登录等确认 | AlertDialog、AlertDialogAction/Cancel | 替代自制焦点陷阱，保留取消/确认文案与输入确认门槛；关闭对话框不等于撤销已发生的后端写入 |
| 普通带标题弹层（如迁移中确需） | Dialog | 与危险确认分开；本次不凭空把已有内联内容迁到Dialog |
| 字段、提示、错误、分组框 | Field、FieldLabel/Description/Error、FieldSet/Legend/Group | 对应现有field/fieldset，保留标签关联、aria-invalid、字段错误和max-width |
| 普通文本、端口、间隔、路径 | Input | number仍使用整数边界校验，不因Input替换接受空串、NaN或小数；不提供自造“NumberInput”组件 |
| 登录/修改密码、OneBot令牌与显隐按钮 | InputGroup + InputGroupInput/Addon/Button | 同一输入组合保留显隐按钮和autocomplete；令牌默认空、留空保留、不可读取现值 |
| 多行输入（如实际页面存在/后续需要） | Textarea | 按实际输入清单迁移；不把只读消息正文做成可编辑Textarea |
| 聊天/其他双筛选、端点角色、消息格式、日志级别、默认页等短选项 | **Native Select** | 当前就是原生select；保持移动原生选择器、键盘和触控行为。既是shadcn组件，也最接近现有视觉与功能；本轮不增加搜索或多选 |
| 未来确有自定义菜单交互的选择 | Select（条件性，不默认引入） | 仅当现有视觉基线无法由Native Select承载且经验证需要时用；不是为了“更像组件库”增加Portal复杂度 |
| 自动刷新消息日志、运行日志级别、换行/跟随、现有勾选项 | Checkbox + FieldLabel | 保留当前方形勾选视觉；不会因为叫“开关”就全部改成胶囊形Switch |
| 已有滑动开关（网关自启、减少动效等） | Switch + Field | 现有确为44×24滑块，最适合Switch；保留设置即时生效/保存语义 |
| 浅/深/跟随、密度、字体、背景类型、时间制分段 | ToggleGroup type=single + ToggleGroupItem | 这是同一设置的选择，不是页面Tabs。禁止选择为空；保留分段底槽和选中抬升效果 |
| 系统设置分组页签 | Tabs、TabsList、TabsTrigger、TabsContent | 保留按钮式外观与可换行布局、hash query深链，补齐键盘行为；不替换为上方主导航。仅保留有配置项的分组（原生/网关/系统/外观/布局/安全），不新增无配置子页 |
| 主题色圆形色板 | RadioGroup、RadioGroupItem + 色板样式 | 单选语义更准确，保留34px圆形色板和选中外圈，不显示默认圆点UI |
| 自定义背景色 | Input type=color + Field | 官方没有必要的完整ColorPicker组件；保留浏览器颜色选择器，不引入第三方重型拾色器 |
| 圆角／缩放等现有范围条 | Slider + 数值Label | 保留现有范围、step、即时预览；键盘可调，读屏有名称、单位和当前值 |
| 真实头像／无图降级 | Avatar、AvatarImage、AvatarFallback | 定制64×64、16px圆角方形，不用默认圆形头像；404只降级一次，不因状态tick重取 |
| 二维码方框 | AspectRatio ratio=1 + Card容器、Skeleton、Alert/Badge | 二维码仍是原生PNG/Blob，不重新编码绘制；保留白底、像素清晰度和240px/70vw限制 |
| 读取中和操作等待 | Skeleton、Spinner | Skeleton用于未知内容占位，Spinner用于真实等待；不会把未知结果伪装成有精确进度 |
| 空列表、无匹配类别、无账号 | Empty、EmptyHeader/Title/Description/Content | 清楚区分成功但为空、被筛空和读取失败；不再全用同一“暂无数据” |
| 账号目录／结构化只读表格 | Table、TableHeader/Body/Row/Cell | 数据规模和交互不需要Data Table/TanStack Table；维持只读、横向受控滚动 |
| 日志窗口 | ScrollArea + 统一LogSurface业务封装 | 内凹石墨面、等宽字体、原行距保持；ref指向真正viewport，保证锚点/跟随仍正确 |
| 日志条目、健康链节点、布局部件行 | Item、ItemContent/Title/Description/Actions | Item适合无边框紧凑内容行；扩展本地compact/log variants。日志禁止默认line-clamp、自动省略正文或添加逐行卡片边框 |
| 数据指标卡 | Card + Typography/普通语义文本 + Badge | 真实数字保持当前层级；不存在时间序列数据时不用Chart虚构图表 |
| 已知比例的资源条／进度条 | Progress | 仅用于当前已有真实有界值；扫码等待用Spinner，不用会自动走完的假Progress |
| 分隔线和弱分组 | Separator、FieldSeparator | 保持边框颜色、间距和语义，避免每条日志新增分隔线 |
| 底部保存操作条 | CardFooter/ButtonGroup/Button + sticky业务布局 | shadcn没有专用“SaveBar”；组合实现，保留放弃/保存/保存并应用、修订/错误状态与底部模糊背景 |

**不选用**：聊天Message/Bubble、AI Elements、Code Block语法高亮、Data Table、Carousel、Command搜索、Calendar等。它们与当前功能不匹配，可能改变日志形态、增大依赖或隐式解析不可信正文。运行日志和消息日志均保持纯文本显示，不执行HTML/Markdown。

## 5. 页面级迁移方案

| 页面 | 组合方式 | 必须保留的细节 |
| --- | --- | --- |
| 管理登录／首次引导／会话过期／后端不可用 | Card + Field/InputGroup + Button + Alert + Spinner | 430px登录卡，原品牌渐变；旧密码仍可登录，首次设置密码策略不降低；不把管理登录当作微信在线。去掉脚注式免责声明 |
| 微信连接·离线至扫码阶段 | Card + AspectRatio + Badge + Spinner/Skeleton + AlertDialog | 原状态和说明、倒计时、明确刷新/取消，attempt/generation隔离；自动二维码不增加用户配置 |
| 微信连接·在线 | Card + Avatar + Badge + 语义dl；下方独立消息Card | 小身份卡在上，日志在下；不恢复巨幅“已连接”面板或“进入总览”CTA；昵称、微信号、微信ID不混淆 |
| 微信消息日志 | LogSurface + LogEntry(Item) + Checkbox + NativeSelect×2 + Button + Empty/Alert | 最新在前、ID去重、≤200缓存、刷新关闭仍可手动、空筛选明确，保留来源格式和安全文本 |
| 运行日志 | **同一LogSurface/LogEntry** + Checkbox级别与偏好 | 正序增量、仅代码/时间、下方跟随；当前独立4秒调度作为现状保留，不借迁移悄悄改为消息轮询语义 |
| 总览 | Card/Item/Badge/Progress/Button | 健康链连线是业务布局CSS；真实未知/失败/陈旧状态保留，部件上移下移和隐藏不改成新拖拽系统 |
| OneBot连接 | 全局过滤Card + 四个FieldSet + 端点Card/Field + NativeSelect/Checkbox/InputGroup + SaveBar | 四类端点仍展开；默认全转发，旧outbox不回溯过滤；保留保存/生效版本分离与应用失败提示 |
| 系统设置·网关/系统/原生 | Tabs + Card + Field/Input/NativeSelect/Switch + SaveBar | 托管原生页隐藏、部署锁定继续只读；数据库、初始游标和监听参数说明原样保留 |
| 系统设置·外观 | Card + ToggleGroup/Slider/RadioGroup/Switch/Input(type=color) | 即时预览、持久偏好、系统主题、字体栈、渐变、密度、0–60秒手动轮询、减少动效与高对比 |
| 系统设置·布局、安全 | Item/Checkbox/Button/NativeSelect；密码InputGroup；Badge/Table | 总览/设置及托管微信连接始终可达；修改密码撤销会话。安全页不展示 Cookie/CSP/CSRF 等实现细节 |
| standalone账号与后端 | Card + Table + Field + ToggleGroup + 同套QR组件/AlertDialog | 账号列表、新建/绑定、原生连接测试、登录策略、断开/退出等现有能力全部覆盖，不能只迁当前生产托管页 |

## 6. 视觉保真方案：先迁令牌，再迁控件

### 6.1 固定视觉基准

以**现有生产样式和保存后的偏好**为基准，不以shadcn默认截图为目标：

- 明亮画布 `#f2f4f3`、白色卡片；暗色画布 `#101614`、面板 `#151c1a`、卡片 `#1b2422`、日志内凹 `#0c1110`。
- 青玉/青蓝品牌与当前自定义强调色保持；实际偏好可覆盖默认色，不能迁移后强制回到预设色。
- 侧栏232px、顶栏至少60px、内容最大1240px；≤900px侧抽屉，≤480px日志换行与卡片头部纵排；320px不得页面横溢。
- 基础文字15px、正文行高1.55；h1 22px、h2 17px、日志约12.8px、日志行高1.6；沿用系统中文字体栈，不下载字体。
- 默认圆角12px、既有小/中圆角比例、徽章胶囊、头像方圆角、1px边框、弱阴影、120/180ms动效保持。
- 常规按钮40px、小按钮34px；输入42px，粗指针输入至少44px；现有交互热区不得缩小，新增触控入口至少44px。
- 舒适/紧凑、缩放0.9–1.2、圆角0–24px、系统减弱动画与手动禁动画全部继续生效。

### 6.2 关键令牌映射

| 原设计令牌 | shadcn语义令牌／本地扩展 |
| --- | --- |
| `--bg-page`、`--text-1` | `--background`、`--foreground` |
| `--bg-raised`、`--text-1` | `--card`/`--card-foreground`、`--popover`/`--popover-foreground` |
| 品牌强调色、品牌对比色 | `--primary`、`--primary-foreground`，另保留brand-hover |
| 强调柔色、强调文字 | `--accent`、`--accent-foreground`（用于hover/选中，不是原实心品牌色） |
| 内凹表面、弱文字 | `--muted`、`--muted-foreground`；日志表面保留专用token |
| 普通/强边框、焦点 | `--border`、`--input`、`--ring` |
| 侧栏面板、选中和边框 | `--sidebar*` 全套token，跟随三种侧栏偏好 |
| 成功/警告/错误/信息色及柔色 | 增加本地success/warning/info/destructive与soft tokens |
| 原间距/字号/阴影/圆角/动效 | 保留为设计层token，经variants使用，不散落硬编码Tailwind值 |

**特别处理变量撞名**：现有 `--accent` 是实心品牌色，shadcn 的 `--accent` 是交互柔色。先将旧品牌令牌规范为 `--brand`（及soft/strong/contrast），再显式映射；禁止出现 `--primary: var(--accent)` 与 `--accent: var(--brand-soft)` 等间接串错或循环引用。

主题适配器同时维护当前 `data-theme` 与 shadcn `.dark`，单一偏好源驱动；Portal中的Sheet/AlertDialog/Tooltip/Toaster必须继承同一主题。保留 `--radius` 动态设置，派生圆角使用非负比例／clamp，圆角0时不能因默认减法计算出负值。

Tailwind Preflight、Card默认gap、Input默认字号、Item默认padding/line-clamp、Sidebar默认md断点、按钮默认高度都必须显式审阅和覆盖。**不通过大量页面级 `!important` 补丁假装保真**；优先在设计令牌与基础variants中解决。

## 7. 建议代码结构

```text
webui/
  components.json                 # 官方registry、JSX、别名、主题配置
  vite.config.js
  jsconfig.json
  src/
    main.jsx                      # createRoot，不触发登录等写副作用
    app/
      App.jsx
      hash-router.js
      providers.jsx               # 认证/主题/Sidebar/Tooltip/Toaster
    components/
      ui/                         # 官方shadcn组件源码 + 有记录的主题定制
      shared/
        AppSidebar.jsx  PageHeader.jsx  PageCard.jsx
        StatusBadge.jsx  ConfirmAction.jsx  SaveBar.jsx
        FormField.jsx  MessageFilters.jsx
        LogSurface.jsx  LogEntry.jsx
      wechat/
        LoginStage.jsx  QrFrame.jsx  IdentityCard.jsx
        MessageLog.jsx
      overview/
        HealthChain.jsx  MetricCard.jsx  WidgetControls.jsx
      onebot/
        NetworkEntry.jsx  GlobalMessageFilter.jsx
    pages/
      AuthPage.jsx  ClientPage.jsx  OverviewPage.jsx
      OnebotPage.jsx  LogsPage.jsx  SettingsPage.jsx  AccountPage.jsx
    controllers/                  # 登录意图、轮询、消息窗口、配置草稿
    hooks/                        # 生命周期/订阅适配，禁止各页重复开轮询
    lib/
      api.js  config.js  format.js # 优先复用，不随UI迁移重写协议
    styles/
      tokens.css                  # 当前设计的唯一颜色/间距/字体来源
      globals.css                 # Tailwind入口、主题映射、基础规则
      business.css                # QR/健康链/日志布局等必要业务样式
    test/                         # React组件/控制器与场景回归
  e2e/                            # against实际manager + synthetic native
  dist/                           # Vite生成，禁止手工编辑
```

上述为目标结构，不要求机械创建无用文件。原 `h/mount`、DOM事件拼接、MutationObserver卸载检测和旧渲染入口必须在全量验收后移除；不能长期同时保留两套控件系统。

### 7.1 生命周期与状态重构要求

- 认证、状态、客户端轮询为单例控制器；React订阅可用 `useSyncExternalStore`，snapshot不可原地改写且须稳定，避免无限渲染。
- 请求中止与15秒超时同时生效；卸载取消GET并取消订阅/计时器，迟到响应先校验认证世代、身份、generation，再更新缓存。
- 私有缓存仍绑定 `authEpoch + accountId + ownUsername`，不能退回只按 `default`。401/退出/身份切换后销毁私有缓存和画面；不持久化到localStorage。
- React开发StrictMode会重跑挂载流程；自动创建账号/启动登录必须复用既有唯一意图和后端状态机，**不能仅靠useEffect“执行一次”或关闭StrictMode掩盖重复POST**。
- 所有写操作保持显式触发、单flight、revision/requestId/idempotency既有规则；超时结果未知时读取状态而不是重发。
- QR Blob仅随有效attempt/generation变化替换，过期或卸载revoke；头像节点/URL稳定，不随3秒状态tick重新挂载。
- 业务组件不得因状态轮询重建整个表单，草稿、输入焦点、选区、展开状态和滚动锚点要保留。
- 消息自动刷新关闭、0秒、页面隐藏、路由切换和恢复应与当前契约一致；运行日志独立调度不与全局tick重复启动。

## 8. 分阶段执行与关卡

### P0：冻结基线与契约（前置）

1. 保存当前源码/构建产物校验清单、API契约、当前生产镜像ID和回滚tag；不需要为写计划初始化新的git仓库。
2. 把71条旧DOM断言逐条列为迁移追踪表，标注对应新组件/集成/E2E测试；记录159条后端测试为既有基线，不把它们视作未来已通过。
3. 在隔离fixture记录所有页面、QR状态、错误、空态、表单草稿与深浅主题截图。真实消息截图不得进入公开repo，视觉基线以脱敏合成数据为主。
4. 记录主题/密度/尺寸/关键元素盒模型；确认托管与standalone功能清单无缺页。

**关卡G0**：基线与功能覆盖表齐全；没有开始改生产。

### P1：构建底座与主题适配

1. 在 `webui/` 建立React/Vite/Tailwind与锁定的shadcn配置，不移动根后端依赖。
2. 输出仍为dist；前端同源绝对API路径、旧hash路由保持。优先正常Vite ESM资产，逐项校验manager的MIME、嵌套assets和CSP，不为保留旧eval测试硬做IIFE。
3. 先实现tokens映射和组件展示页，验证Button/Card/Input/Badge/Alert在两主题和偏好下的视觉。
4. 展示页只限开发或fixture构建，不能作为未鉴权生产调试页暴露。

**关卡G1**：冻结依赖可 `npm ci`，本地build成功；现有Node静态服务可加载真实产物、无外网依赖；主题变量无撞名。

### P2：基础组件与应用外壳

1. 完成第4节基础组件、语义variants、确认框与Toaster；覆盖focus/disabled/loading/error。
2. 迁移管理认证、主题提供器、侧栏/顶栏/hash路由与移动Sheet；校验900px断点，禁用默认新增折叠快捷键/偏好cookie等非现有行为。
3. 接入只读状态订阅；即时绘制缓存/未观测徽标，不等网络才出现页面。

**关卡G2**：管理登录/过期/401/退出、路由/键盘/抽屉完成，320px及深浅主题视觉通过；QR写操作暂不靠mock成功混过。

### P3：微信连接、身份卡与共享日志（最高风险先验收）

1. 抽离并复用登录控制器，迁移全部托管/standalone QR状态展示。
2. 迁移Avatar/身份卡、消息窗口和刷新/分类控制，维持昵称与ID分离。
3. 一次完成LogSurface/LogEntry，**消息日志与运行日志同时接入同一组件**，各自保留排序、跟随及轮询策略。
4. 在StrictMode、慢请求、离页、401、同default不同wxid等场景下核对无重复写、无旧数据回流。

**关卡G3**：扫码状态机、身份隔离、HTML纯文本、200条上限、消息最新在前、双过滤独立及滚动锚点全部通过；不得仅靠截图放行。

### P4：总览、OneBot配置与所有设置

1. 总览全部widgets、健康链、计数、隐藏/排序与陈旧状态迁移。
2. 迁移四类端点、全局过滤、密钥输入、校验、dirty/revision、保存/应用/失败与sticky SaveBar。
3. 迁移设置各Tab（原生/网关/系统/外观/布局/安全，不含已删除的「能力与限制」）；保留深链、部署锁定和旧偏好兼容。
4. standalone账号列表、创建/绑定、连接测试、登录策略及确认操作必须完成，不能因生产托管模式看不到而遗漏。

**关卡G4**：页面/字段/动作覆盖率100%，旧API契约不变；本地显示过滤与全局转发过滤在真实fixture后端上仍独立。

### P5：清理旧渲染、测试与视觉收口

1. 确认全部页面使用新组件后，移除旧DOM渲染器和重复控件CSS；保留原创图标、设计令牌和必要业务布局，不保留双UI运行时。
2. 完成71条旧断言到新测试的追踪，不按旧DOM结构删掉安全断言；增加React生命周期、Portal和viewport ref相关回归。
3. 跑第9节完整验证、视觉差异审阅与依赖/许可证检查；更新README和运维/验证文档，说明前端不再零依赖，后端运行拓扑不变。

**关卡G5**：无功能缺项、无未解释视觉差异、无安全回归；新产物与源码冻结并有完整测试回执。

### P6：候选镜像与保留登录升级

1. 全部编译/构建在本机进行，先构建独立候选tag；预先固定当前运行镜像回滚tag并验证可读取，避免覆盖tag后旧镜像丢失。
2. 隔离临时卷跑管理CLI/生产静态资源/E2E；真实native烟测仍禁外网、无login/send，不挂当前生产卷启动第二实例。
3. 关停真实容器后完整私有备份当前卷、env/secret/compose/inspect与rollback override；不使用登录前旧备份替代本次备份。
4. 用已验证候选无编译更新，比较管理密码验证器、容器健康、native身份、卷挂载、原配置/偏好、游标与映射保持。
5. 实际浏览器只做原密码登录、在线资料、日志、路由返回和设置读取；不为UI验收发送消息、重开二维码或修改真实过滤/端点。
6. 如失败，切回已保留旧镜像，**不自动还原覆盖数据卷**。若存在数据兼容异常需先保留现场再判定，不能删库解锁。

**关卡G6**：生产健康、登录/数据保留、实际UI审计通过后才宣布完成；记录最终镜像ID、备份路径、产物hash和验收结果。

顺序依赖：`P0 → P1 → P2 → P3 → P4 → P5 → P6`。P3控制器/测试与P4纯展示可在基础契约稳定后按文件边界并行；同一全局样式、状态模块与浏览器实例不得并行冲突。若沿用既有分工，K3负责前端组件/视觉实现，协调者负责契约、安全审查、独立回归和发布；本计划不启动worker。

## 9. 验收与测试矩阵

### 9.1 功能、安全和生命周期（必须）

- 管理bootstrap、旧密码登录、会话过期、401/退出清私有数据、密码修改撤销全部会话；令牌留空不意外清除。
- 托管/standalone路由和深链、导航隐藏限制；设置→微信连接反复返回无空白，表单编辑不被轮询覆盖。
- QR所有状态、attempt/generation过期栅栏、Blob回收、无重挂载重复POST、未知结果不重放。
- 系统手动轮询0/1/3/60秒即时生效且无重叠；消息独立关闭/打开、手动刷新、隐藏暂停、保存失败与revision冲突。
- 同一default更换真实wxid、注销再登录、迟到资料/消息响应、超时与中止共存；Map/缓存≤200，无私人正文localStorage。
- 消息按真实时间（含时区）倒序、相同时间稳定、ID去重、筛选组合、HTML字面文本、非文本/撤回/截断、缺失资料提示、头像404单次降级。
- ScrollArea真实viewport：顶部跟随新消息、阅读旧消息不跳动；运行日志正序、底部跟随、长行换行/横滚仍正确。
- 四类端点增删启停、字段边界、密钥不回显、修订冲突、保存≠应用、应用失败保留草稿；两种全局过滤及默认全开不变。
- 所有Portal深浅主题一致；Sheet/AlertDialog焦点陷阱、Esc/遮罩规则、取消恢复焦点、单次确认只执行一次。
- 无 `dangerouslySetInnerHTML` 渲染不可信消息，无远程字体/脚本，无放宽CSP、Host/Origin、认证和静态文件路径边界。

### 9.2 视觉与可访问性

固定合成数据、时间、状态和浏览器版本，对照迁移前后：

- 视口：320、375、768、900/901、1100、1440px；特别检查断点两侧、320px消息/表单以及移动保存条。
- 主页面全覆盖深/浅主题；代表页面补system主题、cozy/compact、缩放0.9/1/1.2、圆角0/12/24和三种侧栏。
- 关键状态：默认、hover、focus、disabled、loading、invalid、空态、陈旧值、服务错误、对话框打开。
- 成功、失败、警告和未知不能因颜色接近而混淆；键盘可完整访问，输入标签、字段错误、只读状态可读屏。
- 同尺寸截图，字体抗锯齿允许小范围差异；无未解释的颜色、圆角、对齐、密度、换行和信息层级变化。建议关键矩形偏差≤2px、稳定合成页面像素差≤1%作为初始评审阈值；原生平台选择器不强求跨平台像素一致。
- 可访问性改进如正确焦点和语义允许，但不得借机全面重设计；减少动效开关与系统设置要覆盖Portal和Toaster动画。

### 9.3 自动化与交付证据

- 既有71条DOM断言逐条映射到React Testing Library + Vitest/jsdom（测试依赖限webui）；新断言数可以增加，**不能只以新测试数量替代原断言覆盖**。
- Playwright E2E使用**实际构建后的dist + 实际manager + synthetic native**，不是仅测Vite开发页或全mock接口；校验Portal、滚动、导航和保存真实落到fixture存储。
- 持续执行根 `npm run check`、`npm test`（当前159条基线）、本地前端build、前端组件/E2E、manager/bundled容器烟测。补充JSX/lint检查，根Node语法检查不能冒充前端编译验证。
- `scripts/manager-runtime-smoke.js`已从HTML提取script引用，可保留；扩展对CSS、module资源和chunk的加载校验。`webui/dom-smoke.mjs`则需迁移，不能继续eval ESM。
- 记录构建前后源/产物manifest、依赖锁定、bundle体积与初始化/轮询耗时；引入React会增加体积，先测量并审阅，不承诺与旧零依赖包相同。
- 生产无测试fixture路由/组件展示入口，无源代码secret/sourcemap敏感暴露。真实微信正文不出现在公开截图、测试日志或交付文档。

## 10. 完成定义与交付物

只有同时满足以下条件才算“全更换完成”：

- [ ] 所有通用控件和全部页面（含standalone）使用官方shadcn基础组件/其明确的业务组合，不残留旧DOM控件运行时。
- [ ] 当前设计令牌和可配置偏好保留，视觉差异经逐页审核，未变成默认shadcn模板。
- [ ] 71条既有前端断言全部有对应验证，新增生命周期/Portal用例通过；后端与完整容器回归通过。
- [ ] Cookie/CSRF/15秒超时/请求中止/身份隔离/无自动写重放/ID映射和分类语义全部保持。
- [ ] 界面文案只保留配置核心必要提示：无宣传语、部署自述、内部实现（Cookie/CSP/CSRF/权限域）描述与组件自述；无「能力与限制」类无配置子页。删句后可完成同页配置与操作作为判定标准，逐页复核。
- [ ] 文档、组件映射表、测试追踪表、视觉差异报告、锁文件/许可证、构建manifest与回滚说明齐全。
- [ ] 完整登录卷已备份，实际部署原密码可用、真实微信在线、消息日志和设置正常；没有触碰SnowLuma或真实发信。

计划实施产物：新组件源码与构建配置；`docs/shadcn-component-inventory.md`（实际替换清单）、`docs/shadcn-test-traceability.md`（旧断言→新测试）、私有视觉基线/差异产物、更新后的部署与验证记录。当前仅创建本计划，以上产物尚未执行或生成。

## 11. 依据与资料

本计划按当前仓库源码而非通用后台模板编制。官方文档查阅日期2026-11-03；shadcn MCP registry查询本轮超时，已改用官方文档核对，不据此声称当前项目已初始化registry或安装组件。实际执行时再次核实锁定版本的registry源码和组件API。

- [Vite安装与现有项目接入](https://ui.shadcn.com/docs/installation/vite)
- [JavaScript组件与tsx=false配置](https://ui.shadcn.com/docs/javascript)
- [主题令牌、Sidebar令牌与圆角](https://ui.shadcn.com/docs/theming)
- [Radix Sidebar：组合、宽度、移动Sheet与受控状态](https://ui.shadcn.com/docs/components/radix/sidebar)
- [Field：字段、分组、校验和可访问性](https://ui.shadcn.com/docs/components/radix/field)
- [Native Select：与Select的适用边界](https://ui.shadcn.com/docs/components/radix/native-select)
- [Item：内容行、紧凑布局与Field的区分](https://ui.shadcn.com/docs/components/radix/item)
- [Sonner](https://ui.shadcn.com/docs/components/radix/sonner)
