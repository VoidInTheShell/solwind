// 面板 DTO 直接取自契约（server/src/contract/panel-api.ts），只取类型，不引入运行时代码。
export type * from "../../../server/src/contract/panel-api.ts";
export type { OneBotEvent, SendStatusResult } from "../../../server/src/contract/onebot.ts";
