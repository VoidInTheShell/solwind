import {
  AudioLines,
  Ban,
  Contact,
  FileText,
  Forward,
  Image as ImageIcon,
  Link2,
  MapPin,
  Megaphone,
  Play,
  Quote,
  Undo2,
  Video,
} from "lucide-react";
import { messageKind } from "@/lib/catalog";
import type { Message } from "@/lib/types";
import { StateBadge } from "@/components/common";
import { cn } from "@/lib/utils";

const EMOJI: Record<string, string> = { "[微笑]": "🙂", "[呲牙]": "😁", "[OK]": "👌", "[强]": "👍" };
function withEmoji(text: string) {
  return text.replace(/\[[^\]\s]{1,4}\]/g, (m) => EMOJI[m] ?? m);
}
function Highlight({ text }: { text: string }) {
  const parts = withEmoji(text).split(/(@\S+\s?)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("@") ? (
          <span key={i} className="rounded bg-primary/10 px-0.5 text-primary">
            {p}
          </span>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

function Tile({ icon: Icon, title, sub, right, className }: { icon: React.ComponentType<{ className?: string }>; title: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex max-w-md items-center gap-3 rounded-md border bg-background px-3 py-2", className)}>
      <Icon className="size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{title}</div>
        {sub && <div className="truncate text-xs text-muted-foreground">{sub}</div>}
      </div>
      {right}
    </div>
  );
}

/** 按类型目录的 render 字段渲染消息内容。compact 用于列表行。 */
export function MessageContent({ m, compact }: { m: Message; compact?: boolean }) {
  const kind = messageKind(m.kind);
  const media = m.media ? <StateBadge domain="media" state={m.media.state} /> : null;

  switch (kind.render) {
    case "text":
      return (
        <p className={cn("text-sm leading-relaxed whitespace-pre-wrap break-words", compact && "line-clamp-2")}>
          <Highlight text={m.body} />
        </p>
      );
    case "quote":
      return (
        <div className="flex flex-col gap-1.5">
          {m.quote && (
            <div className="flex max-w-md items-start gap-1.5 border-l-2 pl-2 text-xs text-muted-foreground">
              <Quote className="mt-0.5 size-3 shrink-0" />
              <span className="line-clamp-1">
                {m.quote.name}：{m.quote.text}
              </span>
            </div>
          )}
          <p className="text-sm leading-relaxed">
            <Highlight text={m.body} />
          </p>
        </div>
      );
    case "image":
      return (
        <div className="flex items-end gap-2">
          <div className="grid size-20 place-items-center rounded-md border bg-[repeating-linear-gradient(45deg,var(--muted),var(--muted)_6px,transparent_6px,transparent_12px)]">
            <ImageIcon className="size-6 text-muted-foreground" />
          </div>
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            {media}
            {m.media?.size}
          </div>
        </div>
      );
    case "sticker":
      return (
        <div className="flex items-center gap-2">
          <div className="grid size-12 place-items-center rounded-md border bg-muted text-xl">🐻</div>
          <span className="text-xs text-muted-foreground">动画表情</span>
          {media}
        </div>
      );
    case "voice":
      return (
        <div className="flex max-w-xs items-center gap-2 rounded-full border bg-background py-1 pr-3 pl-1">
          <span className="grid size-6 place-items-center rounded-full bg-primary text-primary-foreground">
            <Play className="size-3 fill-current" />
          </span>
          <AudioLines className="size-4 text-muted-foreground" />
          <span className="text-xs tabular">{m.media?.duration}</span>
          <span className="ml-auto">{media}</span>
        </div>
      );
    case "video":
      return <Tile icon={Video} title={`视频 · ${m.media?.duration ?? ""}`} sub={m.media?.size} right={media} />;
    case "file":
      return <Tile icon={FileText} title={m.media?.name ?? m.body} sub={m.media?.size} right={media} />;
    case "link":
    case "channels":
      return (
        <Tile
          icon={kind.render === "channels" ? Video : Link2}
          title={m.link?.title ?? m.body}
          sub={
            <>
              {m.link?.source}
              {m.link?.desc ? ` · ${m.link.desc}` : ""}
            </>
          }
        />
      );
    case "location":
      return <Tile icon={MapPin} title={m.location?.name ?? m.body} sub={m.location?.address} />;
    case "card":
      return <Tile icon={Contact} title={m.body.replace(/^\[名片\]\s*/, "")} sub="个人名片" />;
    case "forward":
      return (
        <div className="max-w-md rounded-md border bg-background px-3 py-2">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <Forward className="size-4 text-muted-foreground" />
            {m.forward?.title ?? "聊天记录"}
          </div>
          {!compact && (
            <ul className="mt-1.5 flex flex-col gap-0.5 text-xs text-muted-foreground">
              {m.forward?.lines.map((l, i) => <li key={i}>{l}</li>)}
            </ul>
          )}
          {compact && <div className="mt-0.5 truncate text-xs text-muted-foreground">{m.forward?.lines.join(" / ")}</div>}
        </div>
      );
    case "announcement":
      return (
        <div className="max-w-md rounded-md border border-warn/30 bg-warn/8 px-3 py-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-warn">
            <Megaphone className="size-3.5" />
            群公告
          </div>
          <p className="mt-1 text-sm">{m.body}</p>
        </div>
      );
    case "notice":
      return <p className="text-xs text-muted-foreground italic">{m.body}</p>;
    case "recalled":
      return (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Undo2 className="size-3.5" />
          {m.recalledBy ? `${m.recalledBy} 撤回了一条消息` : "消息已撤回"}
        </p>
      );
    case "unsupported":
    default:
      return (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Ban className="size-3.5" />
          不支持的消息
          <span className="font-mono">
            type {m.unsupported?.type}
            {m.unsupported?.app ? `/${m.unsupported.app}` : ""}
          </span>
          · {m.body}
        </p>
      );
  }
}
