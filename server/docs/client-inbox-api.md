# 登录后账号资料与消息日志契约

协调器实现后端，K3实现`webui/**`。OneBot事件与ID映射保持原样，不改用微信名；以下显示名仅供WebUI。

全部接口沿用管理Cookie会话、同源Host/Origin验证、no-store。无token查询参数，不返回原生URL/凭据，不发起微信登录、发送、同步或ACK。

## GET /api/client/profile

无查询参数。返回：

```json
{"accountId":"default","nativeId":"wxid_example","displayName":"真实昵称","wechatId":"custom_handle_or_null","avatarUrl":"/api/client/avatar","authenticated":true,"connection":"online","profileAvailable":true,"updatedAt":"2026-11-03T00:00:00.000Z"}
```

- `displayName`优先self NativeContact.nickname，其次displayName；不是管理档案别名`default`。
- `wechatId`来自self NativeContact.alias，是自定义微信号；不可用时`null`，绝不拿wxid冒充。
- `nativeId`保持account.ownUsername原始字符串；单独标注“微信ID”，不叫“微信号”。
- 头像源是固定同源`GET /api/client/avatar`；可能404/502，前端onerror显示首字/通用头像，不反复刷新，不使用外部URL。
- `profileAvailable:false`及null字段需诚实显示“未获取”；不得写死示例KumikoLove/euphoniumsuki。当前实际缓存仅返回Kumiko且alias=null、头像404，不是数据实现错误的借口或完整资料证明。
- 未选账号/未获得ownUsername返回可读错误`auth_required`；已有身份的掉线状态可以返回缓存目录资料，但必须显示当前真实连接状态。

## GET /api/client/avatar

无参数，仅当前选中账号自身头像。通过原生只读缓存获取，接受有界PNG/JPEG/WebP/GIF，不支持SVG/HTML/重定向；不做外部图片URL代理。未缓存时404，不能为读取头像自动触发原生refresh POST。

## GET /api/client/messages?limit=50

`limit`可选，默认50，整数1–100；其余查询参数拒绝。返回最近一次原生消息目录快照，不分配OneBot ID，也不读取/消费生产outbox。

```json
{"items":[{"id":"native-message-id","threadId":"123@chatroom","senderId":"wxid_sender","groupId":"123@chatroom","chatType":"group","direction":"incoming","type":1,"text":"消息正文","textTruncated":false,"recalled":false,"createdAt":"2026-11-03T00:00:00Z","senderName":"实际微信名","threadName":"群名或null","origin":"unknown"}],"asOfEventCursor":"216","nextCursor":null,"truncated":false,"updatedAt":"2026-11-03T00:00:00.000Z"}
```

- IDs全部保持不透明字符串。groupId仅群消息非空；私聊null。senderName优先联系人nickname，再displayName；缺失null而不是编造。
- 当前快照`origin`若无法可靠归因返回`unknown`；前端标“已获取/来源未区分”，不可冒充实时或补拉。依赖native page.asOfEventCursor标记读取进度，不代表OneBot投递成功。
- `type:1`正文通过textContent等安全节点展示，保留换行。其他类型/撤回不把XML/HTML原文当正文，`text:null`，显示类型/撤回占位。文本长度有界，textTruncated明确标注。
- 原生最近快照可能包含收件/发件方向，前端明确区分；用户重点看入站，可只显示incoming，不能把发件算接收。
- 前端按id去重/更新，按时间展示，窗口有界（最多200行）；手动刷新可立即读。自动更新复用用户0–60秒设置，默认3，0暂停自动读取，页面隐藏/离开路由停止；单请求不重叠、失败保留已有条目并标记非最新。不得新增隐藏固定频率。
- 私聊来源行：`用户ID（微信名）`；群聊来源行：`群聊名[群聊ID]（发言人ID, 微信名）`；群名缺失时显示`群名未获取[群聊ID]`。使用原生ID展示，微信名仅显示，不替代ID、不改变OneBot协议。缺失名字显示“微信名未获取”。
- 轮询快照是近实时展示，不是外部OneBot推送验收。没有客户端新消息不能显示演示/伪造数据。

## 2026-11-03 04:53 实现与验证检查点

- 后端实现：`src/manager-inbox.js`、`src/manager-image.js`；管理路由和原生图像读取扩展已接入。管理路由只读，绝不自动刷新本人资料或头像；QR原有严格PNG验证没有放宽。
- 新增10项鉴权、资料语义、缓存失效、消息身份/类型/限额、头像栅栏回归，全量主机149/149通过、语法/空白检查通过；日志`/tmp/agent-wechat-onebot-inbox-host-149.log`。最初定向Host测试用fetch覆盖Host被忽略导致一次断言失败，已改为真实`http.get`发送恶意Host，未放松服务端策略；最终正确验证403。
- 通过独立非root、只读根/只读生产卷、host网络旁路执行本模块的实际native GET：8条私聊、全部senderName可读、原生ID保持字符串。没有打开第二Store、启动网关、ACK或消费outbox。
- 为满足用户本人头像需求，协调器**显式一次性**调用原生本人contact refresh及avatar refresh元数据作业（不属于GET管理接口自动行为），两者succeeded，无登录/发送/全量通讯录同步；真实JPEG4655字节已通过新代理栅栏。刷新后昵称仍为Kumiko，自定义微信号alias仍null，UI须如实显示缺失，不能写死用户举例。
- `scripts/manager-fixture.js --inbox`提供完全合成在线资料、群/私聊及HTML字面量消息，使用私有临时目录，不接触真实WeChat；原生fake transition可替换有界messages以验证动态更新。
- OneBot源文件`gateway.js/actions.js/store.js/transports.js/network-group.js`摘要与已部署基线逐一一致，本次未改变协议事件、wxid或数值ID映射。
- K3前端仍开发中，此检查点不声称新UI或新接口已部署；最终容器、同源UI、移动端及导航仍由t17/t21集成验收。

## 2026-11-03 消息来源分类扩展

`GET /api/client/messages` 每项新增 `category: 'chat'|'other'` 与 `categorySource: 'identifier'|'native'|'fallback'|'unknown'`。分类与 OneBot 全局过滤共用纯分类器，按会话对象而非消息内容/类型识别；公众号与系统服务归其他，普通私聊/群聊归聊天。旧原生分类缺失的私聊兼容归聊天。未新增原生写操作、ACK 或网关映射分配。完整语义见 [消息过滤](message-filtering.md)。
