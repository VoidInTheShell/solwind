# 真实消息与标识检查

检查时间：2026-11-03 04:22–04:24 UTC。仅本机生产实例读取，未发送真实消息、未修改配置、未创建外部OneBot连接，未输出消息正文、完整联系人/群标识或凭据。

## 已验证

- 实际容器healthy、账号authenticated=true / connection=online；网关inspection online=true/good=true、halted=null、last_error=null。
- 分页读完原生联系人563条，ID全部非空且563个唯一值，无群命名空间混入；此为缓存联系人目录，不等同于验证563个好友关系。
- 分页读完原生群组10条，ID全部非空且10个唯一值，全部以`@chatroom`结尾。
- 原生消息6条，全部incoming/private；5条文本(type1)，1条其他(type49)。发送者ID均存在，所有私聊senderId与threadId完全一致。消息正文未输出。
- 原生事件日志210条，其中6个message.committed均为origin=catchup，没有live消息样本；无群消息样本。网关持久cursor也是210。
- 生产映射库仅有自身用户1条，mappedMessages=0、mappedGroups=0、outbox=0、sendIntents=0。与当前策略仅上报live incoming、跳过catchup一致；不能据此宣称实时OneBot消息链路已通过。
- 真实联系人/群目录经过现有Actions `get_friend_list`/`get_group_list`转换（使用容器私有/tmp下独立临时Store，不打开生产Store、不启动第二网关、不ACK），563/10全部数值ID为正安全整数、反向映射与原生字符串逐项一致、用户/群命名空间不混用、关闭重开临时数据库ID不变。临时资料已删除。这是实目录+隔离映射验证，不冒充生产ID分配。
- 定向合成回归6/6通过：私聊/群聊事件转换、先持久化再ACK、重放、opaque大ID、映射持久化和命名空间隔离。日志`/tmp/agent-wechat-onebot-inbox-id-regression.log`。合成测试的发送仅针对fake native，不涉及真实微信。

## 待真实新消息验证

需要另一个微信向当前已登录账号发送一条普通文字私聊，并在该账号已加入的群中发送一条普通文字消息。只读取入站，不自动回复。

对每条live消息核验：原生messageId/threadId对应事件，群消息senderId指向成员而不是群；生产peers映射、messages映射、outbox事件的message_type/user_id/sender.user_id/group_id逐项一致；原生与网关cursor推进。不得用catchup旧消息代替live样本。

当前四种OneBot网络端点均未配置，inspection.transport.listening=false。可检查生产outbox事件和持久映射，但不能宣称外部机器人已收到推送；本次不擅自新增对外端口或外部连接。

已准备10分钟有界只读观察脚本`/tmp/agent-wechat-onebot-inbox-watch.mjs`，从cursor210读取新事件并核验生产SQLite，仅输出计数、OneBot数值ID、原生ID摘要及校验布尔值，不输出消息正文。真实私聊与群聊样本同时符合时成功结束，否则超时明确未验收。

## 04:35 真实实时私聊通过；群消息待样本

10分钟只读观察结束（任务`bg_e2ee9135d0f54908becb1a473721c3e2`以exit2明确表示样本不足，不是程序异常）。新增两条origin=live、type1、incoming的私聊，cursor212/213：

- 两条原生senderId均非空，与各自threadId相同，事件messageId/threadId与消息实体一致。
- 生产映射生成user_id=2、3，message_id=1、2；两条outbox均为private，user_id与sender.user_id及peers反向映射逐项一致，不含group_id。
- OneBot事件已持久化、网关已处理，原生与生产cursor均推进至216；没有发信操作。
- 没有新增群聊消息，故仍不能核验生产群消息sender.user_id与group_id；已有群目录10个原生ID有效的结论不变。
- 网络端点仍未配置，outbox事件存在不等于外部机器人已收到。

下一步等待用户在当前账号已加入的群内发送普通文字消息，再只读核对，不要求重复发送已通过的私聊样本。

## 07:21Z 真实实时群聊与私聊映射均通过（解除样本阻塞）

新群消息现已自然到达，不需再要求用户补发。一次性有界只读核验脚本 `/tmp/agent-wechat-onebot-inbox-final-readonly.mjs` 从cursor210分页读取至411，读取生产SQLite query-only；不启动第二网关、不写配置、不ACK、不发送消息、不创建外部端点。

结果回执 `/tmp/agent-wechat-onebot-inbox-final-readonly-receipt.json`：`private_and_group_live_verified`。

- **3条真实私聊文本**，cursor212、213、237；origin均live，senderId=threadId；生产user_id=2、3、2，message_id=1、2、4，事件为private且无group_id。
- **5条真实群聊文本**，cursor227、240、286、289、292；origin均live。群ID具有@chatroom命名空间，senderId为实际成员且不等于群ID；生产group_id均为5，成员user_id为4、4、6、7、7，message_id为3、5、7、8、9。
- 每条事件messageId/threadId均与原生消息一致，peers/messages反向对应原生字符串；outbox内message_type/user_id/sender.user_id/group_id/message_id及wechat原生标识逐项一致，sender.nickname仍为原始ID，未改成WebUI显示名。
- 生产存储cursor=411，覆盖全部上述源事件，重启升级未改变历史ID；回执只输出原生ID哈希摘要、数字ID和校验布尔值，不包含正文/完整联系人标识/凭据。
- 四种外部OneBot端点仍未配置；已验证本机接收→事件转换→持久outbox，不宣称外部机器人收到、消息送达收件人或所有群类型均已支持。

前文04:35的“群消息待样本”为历史状态，已由本节实际live样本解除。
