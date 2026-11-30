import type { NativeContact, NativeGroup, NativeGroupMember, NativeMessage } from '../contract/native.ts';
import type { Message, Delivery } from '../contract/panel-api.ts';
import type { StorePort, PanelStorePort, PreparedInbound } from '../contract/store.ts';
import { isMentioningSelf } from '../message/index.ts';
import { classifyPeerAndThread } from './dto-mapper.ts';

const TYPES: Record<number,string> = { 1:'M01',3:'M02',34:'M03',42:'M04',43:'M05',47:'M06',48:'M07',10000:'M19',10002:'M20' };
const APPS: Record<number,string> = { 1:'M08',3:'M09',4:'M09',5:'M09',6:'M10',8:'M11',17:'M12',19:'M13',40:'M14',51:'M15',57:'M16',74:'M17',87:'M18' };
/** What the panel knows about a message besides the upstream row: who sent it and where. */
export interface ProjectionContext {
  contact?: NativeContact; group?: NativeGroup; member?: NativeGroupMember;
  /** Overrides the name derived from group/contact (history rows resolve the thread separately). */
  threadName?: string;
  recalled?: boolean; recalledAt?: string; recalledBy?: string; at?: string;
}
/** Recall marks carried by a `message.recalled` event. */
export function recallMarks(data: { recalledAt?: string; observedAt?: string; operatorId?: unknown }, fallbackAt: string): Pick<Message,'recalled'|'recalledAt'|'recalledBy'> {
  return { recalled:true, recalledAt:data.recalledAt || data.observedAt || fallbackAt,
    ...(typeof data.operatorId === 'string' && data.operatorId ? {recalledBy:data.operatorId}:{}) };
}
/** Marks a stored row as recalled; the stored content stays. Marks already known win over fallbacks. */
export function markRecalled(row: Message, marks: Partial<Pick<Message,'recalledAt'|'recalledBy'>>): Message {
  return { ...row, recalled:true, ...(marks.recalledAt || row.recalledAt ? {recalledAt:marks.recalledAt || row.recalledAt}:{}),
    ...(marks.recalledBy || row.recalledBy ? {recalledBy:marks.recalledBy || row.recalledBy}:{}) };
}
export function projectMessage(m: NativeMessage, store: Pick<StorePort,'peer'|'message'>, includeBody: boolean, prepared?: PreparedInbound, ownUsername = ''): Message {
  const event = prepared?.event;
  return projectNative(m, store, includeBody, { contact:prepared?.contact, group:prepared?.group, member:prepared?.member, at:event?.createdAt,
    ...(event?.kind === 'message.recalled' ? recallMarks(event.data,event.createdAt) : {}) }, ownUsername);
}
export function projectNative(m: NativeMessage, store: Pick<StorePort,'peer'|'message'>, includeBody: boolean, ctx: ProjectionContext = {}, ownUsername = ''): Message {
  const thread = classifyPeerAndThread(m.threadId), group = thread.kind === 'T02' || thread.kind === 'T03';
  const sender = m.senderId;
  const senderName = ctx.member?.roomDisplayName || ctx.member?.displayName || ctx.contact?.displayName || ctx.contact?.nickname || ctx.member?.nickname || sender;
  // Upstream replaces a recalled message's content with a stub: the row keeps its kind and is only
  // marked; the content shown is whatever was stored before the recall (see runtime projection).
  const recalled = !!m.recall || !!ctx.recalled;
  if (m.recall) includeBody = false;
  const media = projectMedia(m);
  const kind = m.type === 49 ? APPS[m.appMessageType ?? 0] ?? 'M99' : TYPES[m.type] ?? 'M99';
  const threadName = ctx.threadName || ctx.group?.displayName || ctx.group?.name || (!group && ctx.contact?.username === m.threadId ? ctx.contact.displayName || ctx.contact.nickname : '') || m.threadId;
  return { id:m.id,num:store.message(m.accountId,m.id,{threadId:m.threadId,serverId:m.serverId}).num,
    at:m.createdAt ?? ctx.at ?? '',kind,
    thread:{id:m.threadId,num:store.peer(group ? 'group':'user',m.threadId).num,name:threadName,...thread},
    sender:sender ? {id:sender,num:store.peer('user',sender).num,name:senderName || sender,peer:classifyPeerAndThread(sender).peer}:null,
    direction:m.direction === 'incoming' || m.direction === 'outgoing' ? m.direction:null,
    ...(m.mentions.state === 'known' ? {mentionsSelf:isMentioningSelf(m,ownUsername)}:{}),
    ...(media ? {media}:{}),
    ...(recalled ? {recalled:true}:{}),
    ...(recalled && (ctx.recalledAt || m.recall) ? {recalledAt:ctx.recalledAt || m.recall?.recalledAt || m.recall!.observedAt}:{}),
    ...(ctx.recalledBy ? {recalledBy:ctx.recalledBy}:{}),
    ...(includeBody && m.quote ? {quote:{name:m.quote.senderName || m.quote.senderId || '',text:m.quote.embeddedText ?? ''}}:{}),
    ...(includeBody && m.type === 49 && [19,40].includes(m.appMessageType ?? 0) && m.body ? {forward:{title:m.body.split('\n')[0],lines:m.body.split('\n').slice(1)}}:{}),
    body:includeBody ? m.body ?? '' : '', deliveries:[],
    ...(includeBody && m.link ? {link:{title:m.link.title ?? '',desc:m.link.description ?? '',source:m.link.sourceName ?? ''}}:{}),
    ...(includeBody && m.location ? {location:{name:m.location.name ?? '',address:m.location.address ?? '',lat:m.location.latitude,lng:m.location.longitude}}:{}),
    ...(kind === 'M99' ? {unsupported:{type:String(m.type),...(m.appMessageType === null ? {}:{app:String(m.appMessageType)})}}:{}),
  };
}
export function messageDeliveries(message: Message, accountId: string, store: PanelStorePort): Message {
  const deliveries: Delivery[] = store.deliveries(accountId,message.id).map(row => ({endpoint:row.endpoint_id,
    state:row.state === 'accepted' || row.state === 'delivered' ? 'delivered' : row.state === 'filtered' ? 'filtered' : row.state === 'pending' ? 'pending':'unknown',
    ...(row.reason ? {reason:row.reason}:{})}));
  return {...message,deliveries};
}

/** NativeMessage.media is untyped upstream; narrow only the display fields here. */
export function projectMedia(m: NativeMessage): Message['media'] {
  const kind = m.type === 3 || m.type === 47 ? 'image' : m.type === 34 ? 'voice' : m.type === 43 ? 'video' : m.type === 49 && m.appMessageType === 6 ? 'file' : undefined;
  if (!kind) return undefined;
  const assets = m.media.filter((v): v is Record<string,unknown> => typeof v === 'object' && v !== null && !Array.isArray(v));
  const matching = assets.filter(v => v.kind === kind || kind === 'image' && v.kind === 'sticker');
  const asset = matching.find(v => v.state === 'available') ?? matching[0];
  const size = asset?.byteLength ?? asset?.advertisedByteLength;
  const duration = asset?.durationMs ?? asset?.durationSeconds;
  return {kind,state:typeof asset?.state === 'string' ? asset.state : 'unknown',
    ...(typeof size === 'number' ? {size:`${size} B`}:{}),
    ...(typeof duration === 'number' ? {duration:`${asset?.durationMs != null ? duration / 1000 : duration} s`}:{}),
    ...(typeof asset?.filename === 'string' ? {name:asset.filename}:{})};
}
