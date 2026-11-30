// 调试页的动作目录类型与文案。目录由 GET /api/debug/actions 提供，POST /api/debug/invoke 执行，
// GET /api/debug/stream 推实时活动；类型取自契约。
import type { ActionDoc, Support } from "@/lib/types";

export type { ActionDoc, ActionParam, ActivityKind, ActivityRow, Identity, InvokeResult, ParamRole, Support, UpstreamCall } from "@/lib/types";

/** 支持度：支持 / 部分支持（有字段缺失或限制）/ SolWind 扩展。微信无此能力的动作不进目录（调用仍返回 1404）。 */
export const SUPPORT_LABEL: Record<Support, string> = { full: "支持", partial: "部分支持", ext: "扩展" };

export const categoriesOf = (actions: ActionDoc[]) => [...new Set(actions.map((a) => a.category))];
