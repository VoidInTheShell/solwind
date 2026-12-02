export {
  SYSTEM_PEERS,
  isGroupThreadId,
  classifyConversation,
  classifyMessageKind,
  messageCategory,
} from './category.ts';
export type { ConversationType } from './category.ts';
export {
  MessageValidationError,
  escapeCQ,
  escapeCQText,
  unescapeCQText,
  escapeCQParam,
  unescapeCQParam,
  formatCQ,
  parseAutoEscape,
  parseCQ,
  normalizeOutgoingMessage,
} from './cq.ts';
export {
  MENTION_SEPARATOR,
  parseOneBotId,
  isTextPathMessage,
  isSystemPromptMessage,
  isSkippedSystemMessage,
  isMentioningSelf,
  resolveGroupRole,
  buildSender,
  unsupportedSummary,
  formatMessageContent,
  convertInboundMessageSegments,
  planOutboundParts,
} from './segments.ts';
export type {
  InboundSegmentContext,
  ConvertedInboundContent,
  GroupRoleResolution,
  PlannedTextPart,
  OutboundPlanResult,
  OutboundPlanOptions,
} from './segments.ts';
