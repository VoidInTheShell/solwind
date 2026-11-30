import type { EndpointFlatValues } from '../config/store.ts';
import type { TransportKind } from '../contract/config.ts';
import type { NativePort, PeerClassification } from '../contract/native.ts';
import type { EndpointLogRow, SendIntentRow } from '../contract/store.ts';
import type { Chat, Endpoint, EndpointKind, EndpointLog, Send } from '../contract/panel-api.ts';

export interface EndpointRuntimeSnapshot {
  state?: string;
  clients?: number;
  backend?: string;
  outbox?: { pending: number; bytes: number };
  stats?: Endpoint['stats'];
}

const TYPE_TO_KIND: Record<TransportKind, EndpointKind> = {
  httpServer: 'http-server',
  httpPost: 'http-post',
  wsServer: 'ws-server',
  wsClient: 'ws-reverse',
};

const KIND_TO_TYPE: Record<EndpointKind, TransportKind> = {
  'http-server': 'httpServer',
  'http-post': 'httpPost',
  'ws-server': 'wsServer',
  'ws-reverse': 'wsClient',
};

export function transportTypeToEndpointKind(type: TransportKind): EndpointKind {
  return TYPE_TO_KIND[type];
}

export function endpointKindToTransportType(kind: EndpointKind): TransportKind {
  return KIND_TO_TYPE[kind];
}

export function configRoleToPanelRole(role: 'Universal' | 'Api' | 'Event'): Endpoint['role'] {
  return role === 'Api' ? 'API' : role;
}

export function panelRoleToConfigRole(role: Endpoint['role']): 'Universal' | 'Api' | 'Event' {
  return role === 'API' ? 'Api' : role;
}

export function configGroupModeToPanel(mode: 'all' | 'allowlist' | 'blocklist' | 'none'): Endpoint['policy']['groupMode'] {
  return mode === 'blocklist' ? 'denylist' : mode;
}

export function panelGroupModeToConfig(mode: Endpoint['policy']['groupMode']): 'all' | 'allowlist' | 'blocklist' | 'none' {
  return mode === 'denylist' ? 'blocklist' : mode;
}

export function stripListComment(line: string): string {
  const hashIdx = line.indexOf('#');
  return (hashIdx === -1 ? line : line.slice(0, hashIdx)).trim();
}

export function toEndpointDto(flat: EndpointFlatValues, runtime?: EndpointRuntimeSnapshot): Endpoint {
  const type = flat['endpoints[].type'];
  const kind = transportTypeToEndpointKind(type);
  const enabled = flat['endpoints[].enabled'];
  const isClient = type === 'wsClient' || type === 'httpPost';
  const host = flat['endpoints[].host'];
  const port = flat['endpoints[].port'];
  const path = flat['endpoints[].path'];
  const formattedHost = host === '::1' ? '[::1]' : host;
  const target = isClient
    ? flat['endpoints[].url']
    : `${formattedHost}:${port}${path && path !== '/' ? path : ''}`;

  const defaultState = !enabled
    ? 'disabled'
    : isClient
      ? 'error'
      : 'error';

  const groupModeConfig = flat['endpoints[].policy.inbound.groupMode'];
  const rawGroups =
    groupModeConfig === 'allowlist'
      ? flat['endpoints[].policy.inbound.groupAllowlist']
      : groupModeConfig === 'blocklist'
        ? flat['endpoints[].policy.inbound.groupBlocklist']
        : [];
  const groups = rawGroups.map(stripListComment).filter(Boolean);

  const identity = flat['endpoints[].compat.identity'];
  const defaultBackend =
    identity === 'snowluma'
      ? 'OneBot v11 · SnowLuma 兼容'
      : identity === 'napcat'
        ? 'OneBot v11 · NapCat 兼容'
        : 'OneBot v11';

  const limitBytes = flat['endpoints[].outbox.maxMB'] * 1024 * 1024;

  return {
    id: flat['endpoints[].id'],
    name: flat['endpoints[].name'],
    kind,
    enabled,
    target,
    backend: runtime?.backend ?? defaultBackend,
    state: runtime?.state ?? defaultState,
    role: configRoleToPanelRole(flat['endpoints[].role']),
    format: flat['endpoints[].messageFormat'],
    reportSelf: flat['endpoints[].reportSelfMessage'],
    heartbeatMs: flat['endpoints[].heartbeatIntervalMs'],
    outbox: {
      pending: runtime?.outbox?.pending ?? 0,
      bytes: runtime?.outbox?.bytes ?? 0,
      limitBytes,
    },
    stats: runtime?.stats ?? {
      eventsOut24h: 0,
      actions24h: 0,
      failed24h: 0,
      lastEventAt: null,
    },
    clients: runtime?.clients ?? 0,
    policy: {
      privateChats: flat['endpoints[].policy.inbound.privateEnabled'],
      groupMode: configGroupModeToPanel(groupModeConfig),
      groups,
      mentionOnly: flat['endpoints[].policy.inbound.groupAtSelfOnly'],
      officialAsNotice: flat['endpoints[].policy.inbound.officialAccountAsNotice'],
      outboundScope: flat['endpoints[].policy.outbound.targetScope'] === 'replied_only' ? 'replied' : 'mapped',
      actions: {
        send: flat['endpoints[].policy.actions.send'],
        recall: flat['endpoints[].policy.actions.recall'],
        groupAdmin: flat['endpoints[].policy.actions.groupAdmin'],
        friendRequest: flat['endpoints[].policy.actions.friendRequest'],
      },
      rate: {
        perChatPerMin: flat['endpoints[].policy.rateLimit.perConversationPerMinute'],
        globalPerMin: flat['endpoints[].policy.rateLimit.globalPerMinute'],
      },
      unsupportedSegment: flat['endpoints[].policy.unsupportedSegment'],
      identity,
    },
  };
}

export function classifyPeerAndThread(
  nativeId: string,
  options: {
    relation?: string | null;
    classification?: PeerClassification | null;
    threadKind?: string | null;
  } = {},
): Pick<Chat, 'kind' | 'peer'> {
  const cls = options.classification;
  const isImChatroom = nativeId.endsWith('@im.chatroom') || cls?.namespace === 'im_chatroom';
  const isChatroom = isImChatroom || nativeId.endsWith('@chatroom') || cls?.category === 'group' || options.threadKind === 'group';

  if (isChatroom) {
    if (isImChatroom) {
      return { kind: 'T03', peer: cls?.namespace === 'qy' ? 'P06' : 'P05' };
    }
    if (cls?.namespace === 'qy') {
      return { kind: 'T03', peer: 'P06' };
    }
    return { kind: 'T02', peer: 'P04' };
  }

  if (nativeId === 'filehelper' || nativeId === 'weixin' || nativeId === 'fmessage' || cls?.category === 'system') {
    return { kind: 'T05', peer: 'P11' };
  }

  if (cls?.category === 'business' || nativeId.startsWith('gh_')) {
    const bk = cls?.businessKind;
    const peer =
      bk === 'service_account'
        ? 'P08'
        : bk === 'enterprise' || bk === 'enterprise_child'
          ? 'P09'
          : bk === 'photo_account'
            ? 'P10'
            : 'P07';
    return { kind: 'T04', peer };
  }

  if (cls?.category === 'openim_customer_service' || cls?.namespace === 'openim_customer_service') {
    return { kind: 'T01', peer: 'P13' };
  }
  if (cls?.category === 'openim' || cls?.namespace === 'openim') {
    return { kind: 'T01', peer: 'P12' };
  }
  if (cls?.namespace === 'qy') {
    return { kind: 'T01', peer: 'P14' };
  }
  if (cls?.namespace === 'weclaw') {
    return { kind: 'T01', peer: 'P15' };
  }

  const rel = options.relation;
  if (rel === 'friend') return { kind: 'T01', peer: 'P01' };
  if (rel === 'non_contact') return { kind: 'T01', peer: 'P02' };
  return { kind: 'T01', peer: 'P03' };
}

export function toEndpointLogDto(row: EndpointLogRow): EndpointLog {
  const kind: EndpointLog['kind'] =
    row.kind === 'event' || row.kind === 'action' || row.kind === 'conn' ? row.kind : 'event';
  const result: EndpointLog['result'] =
    row.result === 'ok' ||
    row.result === 'filtered' ||
    row.result === 'pending' ||
    row.result === 'unknown' ||
    row.result === 'failed' ||
    row.result === 'info'
      ? row.result
      : 'info';
  return {
    at: row.at,
    kind,
    name: row.name,
    summary: row.summary,
    result,
    ...(row.detail ? { detail: row.detail } : {}),
    ...(row.ms !== null ? { ms: row.ms } : {}),
  };
}

export function toSendDtos(rows: SendIntentRow[], threadNames?: ReadonlyMap<string, string>): Send[] {
  const groups = new Map<string, SendIntentRow[]>();
  for (const row of rows) {
    const k = `${row.endpoint_id}\u0000${row.caller_key}`;
    const arr = groups.get(k);
    if (arr) arr.push(row);
    else groups.set(k, [row]);
  }
  const out: Send[] = [];
  for (const parts of groups.values()) {
    parts.sort((a, b) => a.part_index - b.part_index);
    const first = parts[0];
    let state: Send['state'] = 'accepted';
    if (parts.some((p) => p.state === 'needs_review')) state = 'needs_review';
    else if (parts.some((p) => p.state === 'failed' || p.state === 'conflict')) state = 'failed';
    else if (parts.some((p) => p.state === 'submitting' || p.state === 'running' || p.state === 'inflight' || p.state === 'prepared')) state = 'submitting';
    else if (parts.some((p) => p.state === 'queued')) state = 'queued';
    else if (parts.every((p) => p.state === 'cancelled')) state = 'cancelled';

    const detailRow = parts.find((p) => p.failure_detail || p.error_code);
    const detail = detailRow?.failure_detail ?? detailRow?.error_code ?? undefined;

    out.push({
      id: `${first.endpoint_id}:${first.caller_key}`,
      key: first.upstream_key,
      at: first.created_at,
      endpoint: first.endpoint_id,
      action: first.action,
      thread: threadNames?.get(first.thread_id) ?? first.thread_id,
      summary: sendSummary(parts),
      parts: parts.length,
      state,
      ...(detail ? { detail } : {}),
    });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** The ledger payload is the normalized native request, not the OneBot action. */
function sendSummary(parts: SendIntentRow[]): string {
  return parts.map(part => {
    try {
      const value: unknown = JSON.parse(part.payload);
      if (typeof value !== 'object' || value === null) return '';
      if ('text' in value && typeof value.text === 'string') return value.text;
      if ('kind' in value && typeof value.kind === 'string') return `[${value.kind}]`;
    } catch { /* A disposable preview never blocks ledger reads. */ }
    return '';
  }).filter(Boolean).join(' ').slice(0, 120);
}

export async function sendThreadNames(native: NativePort, rows: SendIntentRow[], names = new Map<string,string>()): Promise<Map<string,string>> {
    await Promise.all([...new Set(rows.map(r => r.thread_id))].filter(id => !names.has(id) || names.get(id) === id).map(async id => {
      const peer = classifyPeerAndThread(id);
      if (peer.kind === 'T02' || peer.kind === 'T03') {
        const group = await native.group(id).catch(() => undefined);
        names.set(id,group?.displayName || group?.name || id);
      } else {
        const contact = await native.contact(id).catch(() => undefined);
        names.set(id,contact?.displayName || contact?.nickname || id);
      }
    }));
  return names;
}
