// SSE 订阅：/api/state/stream、/api/logs/stream、/api/debug/stream。
// 每次（重新）连接服务端先发 ready 快照，调用方用它替换本地状态；断线后自动重连，
// 重连期间由调用方标“连接中断，正在重连”，不清空已有数据。会话失效时回到登录页，不再重连。
import { checkSession } from "@/lib/api";

export type StreamStatus = "connecting" | "live" | "reconnecting";
export type StreamHandlers = Record<string, (data: unknown, id?: string) => void>;

const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];

export function openStream(path: () => string, handlers: StreamHandlers, onStatus?: (s: StreamStatus) => void): () => void {
  let es: EventSource | null = null;
  let closed = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const connect = () => {
    if (closed) return;
    onStatus?.(attempt === 0 ? "connecting" : "reconnecting");
    es = new EventSource(path(), { withCredentials: true });
    for (const [event, fn] of Object.entries(handlers)) {
      es.addEventListener(event, (e) => {
        const m = e as MessageEvent<string>;
        let data: unknown;
        try {
          data = JSON.parse(m.data);
        } catch {
          return; // 无法解析的帧跳过
        }
        if (event === "ready") {
          attempt = 0;
          onStatus?.("live");
        }
        fn(data, m.lastEventId || undefined);
      });
    }
    es.onerror = () => {
      es?.close();
      es = null;
      if (closed) return;
      onStatus?.("reconnecting");
      const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
      attempt++;
      timer = setTimeout(async () => {
        if (closed) return;
        if (await checkSession()) connect();
      }, wait);
    };
  };
  connect();
  return () => {
    closed = true;
    clearTimeout(timer);
    es?.close();
  };
}
