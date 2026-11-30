import type { NativeMessage } from '../contract/native.ts';
import type { Message, Delivery } from '../contract/panel-api.ts';
import type { StorePort, PanelStorePort, PreparedInbound } from '../contract/store.ts';
import { classifyPeerAndThread } from './dto-mapper.ts';

const TYPES: Record<number,string> = { 1:'M01',3:'M02',34:'M03',42:'M04',43:'M05',47:'M06',48:'M07',10000:'M19',10002:'M20' };
const APPS: Record<number,string> = { 1:'M08',3:'M09',4:'M09',5:'M09',6:'M10',8:'M11',17:'M12',19:'M13',40:'M14',51:'M15',57:'M16',74:'M17',87:'M18' };
export function projectMessage(m: NativeMessage, store: Pick<StorePort,'peer'|'message'>, includeBody: boolean, prepared?: PreparedInbound): Message {
  const thread = classifyPeerAndThread(m.threadId), group = thread.kind === 'T02' || thread.kind === 'T03';
  const sender = m.senderId;
  const kind = m.recall ? 'M21' : m.type === 49 ? APPS[m.appMessageType ?? 0] ?? 'M99' : TYPES[m.type] ?? 'M99';
  return { id:m.id,num:store.message(m.accountId,m.id,{threadId:m.threadId,serverId:m.serverId}).num,
    at:m.createdAt ?? prepared?.event.createdAt ?? '',kind,
    thread:{id:m.threadId,num:store.peer(group ? 'group':'user',m.threadId).num,name:prepared?.group?.name ?? m.threadId,...thread},
    sender:sender ? {id:sender,num:store.peer('user',sender).num,name:prepared?.contact?.nickname ?? sender,peer:classifyPeerAndThread(sender).peer}:null,
    direction:m.direction === 'incoming' || m.direction === 'outgoing' ? m.direction:null,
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
