// 面板文案映射（与数据来源无关）。
import type { EndpointKind } from "@/lib/types";

export const ENDPOINT_KIND_LABEL: Record<EndpointKind, string> = {
  "http-server": "HTTP 服务",
  "http-post": "HTTP 上报",
  "ws-server": "正向 WebSocket",
  "ws-reverse": "反向 WebSocket",
};

/** unresolved 键 → 面板文案。group：同步 / 发送 / 媒体 / 其他；review=true 表示要人工核对。 */
export const UNRESOLVED_META: Record<string, { label: string; group: "同步" | "发送" | "媒体" | "其他"; level: "info" | "warn" | "review" | "error" }> = {
  syncBatchesPending: { label: "同步批次待应用", group: "同步", level: "info" },
  syncBatchesBlocked: { label: "同步批次被阻塞", group: "同步", level: "error" },
  sendsNeedReview: { label: "发送待核对", group: "发送", level: "review" },
  sendsAwaitingProfile: { label: "已受理、未写回资料库", group: "发送", level: "info" },
  mediaJobsNeedReview: { label: "媒体任务待核对", group: "媒体", level: "review" },
  mediaJobsUnfinished: { label: "媒体任务进行中/可重试", group: "媒体", level: "info" },
  groupMutationsNeedReview: { label: "群操作待核对", group: "其他", level: "review" },
  contactMutationsNeedReview: { label: "联系人操作待核对", group: "其他", level: "review" },
  contactMutationsAwaitingSync: { label: "联系人操作等待同步", group: "其他", level: "info" },
  recallsNeedReview: { label: "撤回待核对", group: "其他", level: "review" },
  callsUnresolved: { label: "未结束的通话", group: "其他", level: "info" },
};

