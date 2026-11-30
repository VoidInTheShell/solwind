import type {
  NativeContact,
  NativeGroup,
  NativeGroupMember,
  NativeMentions,
  NativeMessage,
  NativeQuoteReference,
  NativeTextSendRequest,
  QuoteSendReference,
  TextMentionPosition,
  TextMentions,
} from '../contract/native.ts';
import type {
  MessageContent,
  MessageSegment,
  OneBotId,
  Sender,
  UnknownSegment,
  UnsupportedSegment,
  WechatExtension,
} from '../contract/onebot.ts';
import type { MessageFormat } from '../contract/config.ts';
import { escapeCQText, formatCQ, MessageValidationError } from './cq.ts';

export const MENTION_SEPARATOR = '\u2005';
const MAX_MENTION_LABEL_BYTES = 1024;
const B1_SUPPORTED_OUTBOUND_SEGMENTS = new Set(['text', 'at', 'reply', 'image', 'record', 'video', 'file', 'share']);
const VOICE_HEADER_RE = /^#!(?:OPUS_RAW|AMR|SILK)/;
const ALL_LABELS = new Set(['all', 'All', 'ALL', '所有人', '全体成员']);

export interface InboundSegmentContext {
  isGroup: boolean;
  resolveUserId: (nativeUserId: string) => OneBotId;
  resolveQuotedMessageId?: (quote: NativeQuoteReference) => OneBotId | undefined;
  mediaSegments?: MessageSegment[];
  mentionNamesByUserId?: ReadonlyMap<string, readonly string[]>;
}

export interface ConvertedInboundContent {
  segments: MessageSegment[];
  rawMessage: string;
  isUnsupported: boolean;
}

export interface GroupRoleResolution {
  role: 'owner' | 'admin' | 'member';
  roleKnown: boolean;
}

export interface PlannedTextPart {
  kind: 'text';
  request: NativeTextSendRequest;
}

export interface OutboundPlanResult {
  parts: (PlannedTextPart | { kind: 'media'; request: MessageSegment })[];
  droppedSegments: string[];
}

export interface OutboundPlanOptions {
  targetKind: 'user' | 'group';
  threadId: string;
  unsupportedPolicy: 'reject' | 'drop';
  resolveUserPeer: (id: OneBotId) => string | undefined;
  resolveMessage: (id: OneBotId) => { native: string; serverId: string | null; threadId: string } | undefined;
  resolveMentionName?: (nativeUserId: string) => Promise<string | undefined>;
  canMentionAll?: () => Promise<boolean>;
  log?: (code: string) => void;
}

export function parseOneBotId(value: unknown, wording = 'invalid_id'): OneBotId {
  let num = value;
  if (typeof num === 'string' && /^[1-9]\d{0,15}$/.test(num)) {
    num = Number(num);
  }
  if (typeof num !== 'number' || !Number.isSafeInteger(num) || num <= 0) {
    throw new MessageValidationError(wording, 'Expected a positive integer OneBot ID.', 1400);
  }
  return num;
}

export function isTextPathMessage(message: Pick<NativeMessage, 'type' | 'appMessageType'>): boolean {
  if (message.type === 1) return true;
  if (message.type === 49 && (message.appMessageType === 1 || message.appMessageType === 57)) return true;
  return false;
}

export function isSystemPromptMessage(message: Pick<NativeMessage, 'type' | 'appMessageType'>): boolean {
  if (message.type === 10000 || message.type === 10002) return true;
  if (message.type === 49 && message.appMessageType === 17) return true;
  return false;
}

export function isSkippedSystemMessage(message: Pick<NativeMessage, 'type' | 'appMessageType'>): boolean {
  return message.type === 49 && message.appMessageType === 74;
}

export function isMentioningSelf(message: Pick<NativeMessage, 'mentions'>, ownUsername: string): boolean {
  const mentions = message.mentions;
  if (!mentions || mentions.state !== 'known') return false;
  if (mentions.self === true) return true;
  return Array.isArray(mentions.userIds) && mentions.userIds.includes(ownUsername);
}

export function resolveGroupRole(senderId: string, group?: NativeGroup | null): GroupRoleResolution {
  if (!group || group.ownerId === null || group.administratorIds === null) {
    return { role: 'member', roleKnown: false };
  }
  if (senderId === group.ownerId) {
    return { role: 'owner', roleKnown: true };
  }
  if (group.administratorIds.includes(senderId)) {
    return { role: 'admin', roleKnown: true };
  }
  return { role: 'member', roleKnown: true };
}

export function buildSender(options: {
  senderId: string;
  senderNum: OneBotId;
  isGroup: boolean;
  threadId: string;
  contact?: NativeContact | null;
  group?: NativeGroup | null;
  member?: NativeGroupMember | null;
}): { sender: Sender; roleKnown?: boolean } {
  const { senderId, senderNum, isGroup, threadId, contact, group, member } = options;
  if (!isGroup) {
    const nickname = contact?.nickname || contact?.displayName || senderId;
    return {
      sender: {
        user_id: senderNum,
        nickname,
        wechat: {
          platform: 'wechat',
          user: senderId,
        },
      },
    };
  }
  const nickname =
    member?.nickname ||
    member?.displayName ||
    contact?.nickname ||
    contact?.displayName ||
    senderId;
  const card = member?.roomDisplayName || nickname;
  const { role, roleKnown } = resolveGroupRole(senderId, group);
  const wechat: WechatExtension = {
    platform: 'wechat',
    user: senderId,
    group: threadId,
    role_known: roleKnown,
  };
  return {
    sender: {
      user_id: senderNum,
      nickname,
      card,
      role,
      wechat,
    },
    roleKnown,
  };
}

export function unsupportedSummary(message: NativeMessage): string {
  const body = typeof message.body === 'string' ? message.body.trim() : '';
  if (body && !(message.type === 34 && VOICE_HEADER_RE.test(body)) && !body.startsWith('<')) {
    return body;
  }
  if (message.type === 3) return '[图片]';
  if (message.type === 34) return '[语音]';
  if (message.type === 42) return '[名片]';
  if (message.type === 43) return '[视频]';
  if (message.type === 47 || (message.type === 49 && message.appMessageType === 8)) return '[表情]';
  if (message.type === 48) {
    const place = message.location?.name || message.location?.address;
    return place ? `[位置] ${place}` : '[位置]';
  }
  if (message.type === 49) {
    if (message.appMessageType === 6) return '[文件]';
    if (message.appMessageType === 3 || message.appMessageType === 4 || message.appMessageType === 5) {
      return message.link?.title ? `[链接] ${message.link.title}` : '[链接]';
    }
    if (message.appMessageType === 19 || message.appMessageType === 40) return '[聊天记录]';
    if (message.appMessageType === 51) return '[视频号]';
    if (message.appMessageType === 87) return '[群公告]';
  }
  const suffix = message.appMessageType !== null && message.appMessageType !== undefined
    ? `/${message.appMessageType}`
    : '';
  return `[不支持的消息 type=${message.type}${suffix}]`;
}

export function formatMessageContent(
  segments: MessageSegment[],
  rawMessage: string,
  format: MessageFormat,
): MessageContent {
  if (format === 'string') {
    const isUnsupportedOnly = segments.length === 1 && segments[0]?.type === 'wechat_unsupported';
    return isUnsupportedOnly ? formatCQ(segments) : rawMessage;
  }
  return segments;
}

function buildInlineMentionSegments(
  body: string,
  mentions: NativeMentions,
  ctx: InboundSegmentContext,
): MessageSegment[] {
  const mentionAll = mentions.all === true;
  const userIds = Array.isArray(mentions.userIds) ? mentions.userIds : [];
  const segments: MessageSegment[] = [];

  if (body.includes(MENTION_SEPARATOR)) {
    const tokenRe = /@([^@\r\n\u2005]{1,1024})\u2005/g;
    const matches = [...body.matchAll(tokenRe)];
    if (matches.length > 0) {
      const nameToUser = new Map<string, string>();
      if (ctx.mentionNamesByUserId) {
        for (const uid of userIds) {
          const names = ctx.mentionNamesByUserId.get(uid) ?? [];
          for (const candidate of names) {
            if (candidate && !nameToUser.has(candidate)) {
              nameToUser.set(candidate, uid);
            }
          }
        }
      }

      const assigned: (string | 'all' | null)[] = matches.map(match => {
        const label = match[1]!;
        if (mentionAll && (ALL_LABELS.has(label) || userIds.length === 0)) {
          return 'all';
        }
        return nameToUser.get(label) ?? null;
      });

      const usedUsers = new Set<string>(
        assigned.filter((item): item is string => item !== null && item !== 'all'),
      );
      const remainingUsers = userIds.filter(uid => !usedUsers.has(uid));
      let fallbackIdx = 0;
      for (let i = 0; i < assigned.length; i++) {
        if (assigned[i] === null && fallbackIdx < remainingUsers.length) {
          assigned[i] = remainingUsers[fallbackIdx++]!;
          usedUsers.add(assigned[i] as string);
        }
      }

      const unplacedAll = mentionAll && !assigned.includes('all');
      const unplacedUsers = userIds.filter(uid => !usedUsers.has(uid));
      if (unplacedAll) {
        segments.push({ type: 'at', data: { qq: 'all' } });
      }
      for (const uid of unplacedUsers) {
        segments.push({ type: 'at', data: { qq: String(ctx.resolveUserId(uid)) } });
      }

      let cursor = 0;
      for (let i = 0; i < matches.length; i++) {
        const match = matches[i]!;
        const start = match.index!;
        const full = match[0];
        const target = assigned[i];
        if (target === null) {
          continue;
        }
        if (start > cursor) {
          segments.push({ type: 'text', data: { text: body.slice(cursor, start) } });
        }
        const qq = target === 'all' ? 'all' : String(ctx.resolveUserId(target));
        segments.push({ type: 'at', data: { qq } });
        cursor = start + full.length;
      }
      if (cursor < body.length) {
        segments.push({ type: 'text', data: { text: body.slice(cursor) } });
      }
      return segments;
    }
  }

  // Fallback when body has no U+2005 delimiter (e.g. synthetic space-delimited fixtures).
  if (mentionAll) {
    segments.push({ type: 'at', data: { qq: 'all' } });
  }
  for (const uid of userIds) {
    segments.push({ type: 'at', data: { qq: String(ctx.resolveUserId(uid)) } });
  }

  let remaining = body;
  const candidateLabels: string[] = [];
  if (mentionAll) {
    candidateLabels.push('所有人', '全体成员', 'All', 'all');
  }
  if (ctx.mentionNamesByUserId) {
    for (const uid of userIds) {
      const names = ctx.mentionNamesByUserId.get(uid) ?? [];
      for (const name of names) {
        if (name) candidateLabels.push(name);
      }
    }
  }
  // Longest label first so "@Alice Smith " wins over "@Alice ".
  candidateLabels.sort((a, b) => b.length - a.length);

  let strippedCount = 0;
  const maxStrip = (mentionAll ? 1 : 0) + userIds.length;
  while (strippedCount < maxStrip && remaining.startsWith('@')) {
    let matched = false;
    for (const label of candidateLabels) {
      const prefix = `@${label}`;
      if (remaining === prefix) {
        remaining = '';
        matched = true;
        strippedCount++;
        break;
      }
      if (remaining.startsWith(`${prefix} `)) {
        // Consume the single separator space when followed by message text.
        remaining = remaining.slice(prefix.length + 1);
        matched = true;
        strippedCount++;
        break;
      }
    }
    if (!matched) break;
  }

  if (remaining.length > 0) {
    segments.push({ type: 'text', data: { text: remaining } });
  }
  return segments;
}

export function convertInboundMessageSegments(
  message: NativeMessage,
  ctx: InboundSegmentContext,
): ConvertedInboundContent {
  let mapped = ctx.mediaSegments;
  if (message.type === 49 && message.appMessageType === 5 && message.link?.url) mapped = [{ type: 'share', data: { url: message.link.url, title: message.link.title ?? '', content: message.link.description ?? undefined } }];
  if (message.type === 48 && message.location) mapped = [{ type: 'location', data: { lat: message.location.latitude, lon: message.location.longitude, title: message.location.name ?? undefined, content: message.location.address ?? undefined } }];
  if (message.type === 49 && [19, 40].includes(message.appMessageType ?? 0)) mapped = [{ type: 'wechat_forward', data: { summary: unsupportedSummary(message) } }];
  if (mapped) return { segments: mapped, rawMessage: formatCQ(mapped), isUnsupported: false };
  if (!isTextPathMessage(message)) {
    const summary = unsupportedSummary(message);
    const unsupported: UnsupportedSegment = {
      type: 'wechat_unsupported',
      data: {
        type: message.type,
        ...(message.appMessageType !== null && message.appMessageType !== undefined
          ? { app_type: message.appMessageType }
          : {}),
        summary,
      },
    };
    return {
      segments: [unsupported],
      rawMessage: escapeCQText(summary),
      isUnsupported: true,
    };
  }

  const segments: MessageSegment[] = [];
  if (message.quote && ctx.resolveQuotedMessageId) {
    const quotedNum = ctx.resolveQuotedMessageId(message.quote);
    if (quotedNum !== undefined) {
      segments.push({ type: 'reply', data: { id: String(quotedNum) } });
    }
  }

  const body = message.body ?? '';
  const mentions = message.mentions;
  const hasKnownGroupMentions =
    ctx.isGroup &&
    mentions?.state === 'known' &&
    (mentions.all === true || (Array.isArray(mentions.userIds) && mentions.userIds.length > 0));

  if (hasKnownGroupMentions) {
    segments.push(...buildInlineMentionSegments(body, mentions, ctx));
  } else if (body.length > 0 || segments.length === 0) {
    segments.push({ type: 'text', data: { text: body } });
  }

  if (segments.length === 0) {
    segments.push({ type: 'text', data: { text: '' } });
  }

  return {
    segments,
    rawMessage: formatCQ(segments),
    isUnsupported: false,
  };
}

function sanitizeMentionLabel(raw: string, fallback: string): string {
  // Upstream mention_send.rs requires: non-empty trimmed, <= 1024 UTF-8 bytes,
  // no Unicode control characters, no U+2005, and well-formed UTF-16.
  const cleaned = raw.replace(/[\p{Cc}\u2005]/gu, '').trim();
  if (
    cleaned.length > 0 &&
    cleaned.isWellFormed() &&
    Buffer.byteLength(cleaned, 'utf8') <= MAX_MENTION_LABEL_BYTES
  ) {
    return cleaned;
  }
  return fallback;
}

export async function planOutboundParts(
  segments: readonly (MessageSegment | UnknownSegment)[],
  options: OutboundPlanOptions,
): Promise<OutboundPlanResult> {
  const droppedSegments: string[] = [];
  const kept: (MessageSegment | UnknownSegment)[] = [];

  for (const segment of segments) {
    if (!B1_SUPPORTED_OUTBOUND_SEGMENTS.has(segment.type)) {
      if (options.unsupportedPolicy === 'reject') {
        throw new MessageValidationError(
          'unsupported_segment',
          `Unsupported message segment "${segment.type}".`,
          1400,
        );
      }
      droppedSegments.push(segment.type);
      continue;
    }
    kept.push(segment);
  }

  if (kept.length === 0) {
    throw new MessageValidationError(
      'empty_message',
      droppedSegments.length > 0
        ? 'No sendable segments remained after dropping unsupported segments.'
        : 'Message cannot be empty.',
      1400,
    );
  }

  // Group consecutive text/at/reply runs so media segments in B2 naturally split runs.
  const runs: (MessageSegment | UnknownSegment)[][] = [];
  for (const segment of kept) {
    const current = runs.at(-1);
    if (current && ['text', 'at', 'reply'].includes(segment.type) && current.every(s => ['text', 'at', 'reply'].includes(s.type))) {
      current.push(segment);
    } else {
      runs.push([segment]);
    }
  }

  const parts: OutboundPlanResult['parts'] = [];
  let checkedMentionAll = false;

  for (const run of runs) {
    if (run.length === 1 && !['text', 'at', 'reply'].includes(run[0]!.type)) { parts.push({ kind: 'media', request: run[0] as MessageSegment }); continue; }
    let text = '';
    let quote: QuoteSendReference | undefined;
    let seenReply = false;
    let mentionAll = false;
    const userIds: string[] = [];
    const positions: TextMentionPosition[] = [];
    const hasMentionAll = run.some(item => item.type === 'at' && (item.data as { qq?: unknown }).qq === 'all');

    for (const segment of run) {
      if (segment.type === 'text') {
        const chunk = (segment.data as { text?: unknown }).text;
        if (typeof chunk !== 'string' || !chunk.isWellFormed() || chunk.includes('\0')) {
          throw new MessageValidationError('invalid_text', 'Invalid text segment content.', 1400);
        }
        text += chunk;
        continue;
      }

      if (segment.type === 'reply') {
        if (seenReply) {
          options.log?.('extra_reply_ignored');
          continue;
        }
        seenReply = true;
        const replyId = parseOneBotId((segment.data as { id?: unknown }).id, 'invalid_reply');
        const resolved = options.resolveMessage(replyId);
        if (!resolved || resolved.threadId !== options.threadId || !resolved.serverId) {
          options.log?.(!resolved ? 'quote_message_not_found' : resolved.threadId !== options.threadId ? 'quote_thread_mismatch' : 'quote_target_unavailable');
          continue;
        }
        quote = { messageId: resolved.native, serverId: resolved.serverId };
        continue;
      }

      if (segment.type === 'at') {
        const qq = (segment.data as { qq?: unknown }).qq;
        if (qq === 'all' && options.targetKind === 'group') {
          if (!checkedMentionAll) {
            const allowed = options.canMentionAll ? await options.canMentionAll() : false;
            if (!allowed) {
              throw new MessageValidationError(
                'cannot_mention_all',
                'Current account is not permitted to @all in this group.',
                1403,
              );
            }
            checkedMentionAll = true;
          }

          mentionAll = true;
          const start = text.length;
          text += `@all${MENTION_SEPARATOR}`;
          positions.push({ start, end: text.length, index: 0 });
        } else {
          const userId = qq === 'all' ? undefined : parseOneBotId(qq, 'invalid_mentions');
          const nativeUser = userId === undefined ? undefined : options.resolveUserPeer(userId);
          const rawName = nativeUser ? await options.resolveMentionName?.(nativeUser) : undefined;
          const label = sanitizeMentionLabel(rawName ?? nativeUser ?? String(qq), nativeUser ?? String(qq));
          if (options.targetKind !== 'group' || !nativeUser || hasMentionAll) {
            text += `@${label}`;
            continue;
          }
          let index = userIds.indexOf(nativeUser);
          if (index === -1) {

            index = userIds.length;
            userIds.push(nativeUser);
          }

          const start = text.length;
          text += `@${label}${MENTION_SEPARATOR}`;
          positions.push({ start, end: text.length, index });
        }
      }
    }

    if (!text.length) {
      throw new MessageValidationError(
        'empty_message',
        seenReply ? 'A reply segment must be accompanied by non-empty text.' : 'Message text cannot be empty.',
        1400,
      );
    }
    if (!text.isWellFormed() || text.includes('\0')) {
      throw new MessageValidationError(
        'invalid_text',
        'Rendered message text must be well-formed UTF-16 without NUL characters.',
        1400,
      );
    }

    let mentions: TextMentions | undefined;
    if (mentionAll) {
      mentions = { all: true, positions };
    } else if (userIds.length > 0) {
      mentions = { userIds, positions };
    }

    parts.push({
      kind: 'text',
      request: {
        threadId: options.threadId,
        text,
        ...(mentions ? { mentions } : {}),
        ...(quote ? { quote } : {}),
      },
    });
  }

  return { parts, droppedSegments };
}
