import * as React from "react";
import { ChevronDown, Eye, EyeOff } from "lucide-react";
import { Input, Textarea } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApplyBadge, Field } from "@/components/common";
import { CONFIG, type ConfigItem } from "@/lib/config-schema";
import { MESSAGE_KINDS, PEER_KINDS, THREAD_KINDS, EVENT_KINDS } from "@/lib/catalog";
import { cn } from "@/lib/utils";

/** 枚举值的界面文案；未列出的值原样显示。 */
export const ENUM_LABEL: Record<string, string> = {
  managed: "托管（内置 daemon）",
  headless: "外部 daemon",
  auto: "自动",
  "saved-device": "已保存设备",
  qr: "扫码",
  manual: "手动",
  off: "关闭",
  on_inbound: "收到即已读",
  on_reply: "回复后已读",
  httpServer: "HTTP 服务",
  httpPost: "HTTP 上报",
  wsServer: "正向 WebSocket",
  wsClient: "反向 WebSocket",
  array: "消息段数组",
  string: "CQ 码字符串",
  Universal: "Universal（API + 事件）",
  Api: "仅 API",
  Event: "仅事件",
  pause_endpoint: "暂停该端点",
  drop_oldest: "丢弃最旧的",
  drop_new: "丢弃新来的",
  keep: "继续存，启用后补发",
  skip: "不存，启用后只收新消息",
  inherit: "沿用全局",
  all: "全部转发",
  allowlist: "仅白名单",
  blocklist: "排除黑名单",
  none: "不转发群消息",
  notice: "以 notice 转发",
  placeholder_text: "转成占位文本",
  drop: "丢弃",
  reject: "整条拒绝",
  queue: "排队等待",
  any: "不限制",
  mapped_only: "仅已映射的会话",
  replied_only: "仅回复入站过的会话",
  hash_persist: "哈希 + 落库",
  manager_port: "管理端口",
  dedicated_port: "独立端口",
  endpoint: "各端点自身",
  token_url: "令牌 URL",
  file_path: "本地路径",
  base64: "Base64",
  zero: "从头（回放保留的历史）",
  newest: "从最新（只收此后的消息）",
  halt_inbound: "停止入站并告警",
  all_outboxes_persisted: "所有端点 outbox 落库后",
  light: "浅色",
  dark: "深色",
  system: "跟随系统",
  cozy: "舒适",
  compact: "紧凑",
  normal: "正常",
  reduce: "减弱",
  panel: "面板",
  follow: "跟随背景",
  accent: "强调色",
  inter: "Inter",
  serif: "衬线",
  mono: "等宽",
  snowluma: "SnowLuma（过渡测试）",
  before_push: "推送前先下载好",
  on_request: "后端来取时才下载",
  raw: "原始格式（不转码）",
  link: "和 url 相同的链接",
  name: "只填文件名",
  text_only: "只给文件名和大小",
  napcat: "NapCat（过渡测试）",
  solwind: "SolWind（如实）",
  solid: "纯色",
  gradient: "渐变",
  "12h": "12 小时制",
  "24h": "24 小时制",
};

const CATALOG_OPTIONS: Record<string, { id: string; name: string }[]> = {
  messageTypes: MESSAGE_KINDS.map((k) => ({ id: k.id, name: k.name })),
  peerTypes: PEER_KINDS.map((k) => ({ id: k.id, name: k.name })),
  conversationTypes: THREAD_KINDS.map((k) => ({ id: k.id, name: k.short })),
  eventTypes: EVENT_KINDS.map((k) => ({ id: k.id, name: k.kind })),
};
const catalogFor = (key: string) => {
  const last = key.split(".").pop() ?? "";
  return CATALOG_OPTIONS[last];
};

export type Values = Record<string, unknown>;

/** 后端推算的自动值（ConfigSnapshot.automatic），覆盖浏览器侧的推算。 */
let AUTO: Record<string, string> = {};
export function setAutoValues(values: Record<string, string>) {
  AUTO = values;
}

/** 由运行环境推算的默认值（回显给用户看，保存时仍记为“自动”） */
export function autoValue(item: ConfigItem): string | undefined {
  if (AUTO[item.key] !== undefined) return AUTO[item.key];
  if (item.auto === "media-base") return `${location.origin}/media/`;
  return undefined;
}

function initial(item: ConfigItem): unknown {
  if (item.auto) return autoValue(item);
  if (item.type === "list") {
    const opts = catalogFor(item.key);
    if (opts && typeof item.default === "string" && item.default.startsWith("全部")) return opts.map((o) => o.id);
    return Array.isArray(item.default) ? item.default : [];
  }
  return item.default ?? "";
}

/** 表单值 + 改动集合。reset 回到已保存的值（放弃修改），commit 把当前值记为已保存。 */
export function useConfigValues(items: ConfigItem[], seed?: Values) {
  const [base, setBase] = React.useState<Values>(() => {
    const v: Values = {};
    for (const i of items) v[i.key] = seed && i.key in seed && seed[i.key] !== undefined ? seed[i.key] : initial(i);
    return v;
  });
  const [values, setValues] = React.useState<Values>(base);
  const [dirty, setDirty] = React.useState<Set<string>>(new Set());
  const set = (key: string, value: unknown) => {
    setValues((v) => ({ ...v, [key]: value }));
    setDirty((d) => new Set(d).add(key));
  };
  return {
    values,
    set,
    dirty,
    reset: () => {
      setValues(base);
      setDirty(new Set());
    },
    commit: () => {
      setBase(values);
      setDirty(new Set());
    },
  };
}

function Chips({ options, value, onChange, disabled }: { options: { id: string; name: string }[]; value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((o) => {
        const on = value.includes(o.id);
        return (
          <button
            key={o.id}
            type="button"
            disabled={disabled}
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== o.id) : [...value, o.id])}
            className={cn(
              "rounded-lg border px-2.5 py-1.5 text-sm transition-colors disabled:opacity-60",
              on ? "border-primary/40 bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-accent",
            )}
            title={o.id}
          >
            <span className="mr-1 font-mono text-[10.5px] opacity-60">{o.id}</span>
            {o.name}
          </button>
        );
      })}
    </div>
  );
}

function SecretInput({ id, value, onChange, disabled }: { id: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const [show, setShow] = React.useState(false);
  return (
    <div className="relative">
      <Input id={id} type={show ? "text" : "password"} value={value} onChange={(e) => onChange(e.target.value)} placeholder="已设置 · 留空保留现值" disabled={disabled} className="pr-9 font-mono" autoComplete="off" />
      <button type="button" className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground" onClick={() => setShow(!show)} aria-label={show ? "隐藏" : "显示"}>
        {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}

export function ConfigControl({ item, value, onChange }: { item: ConfigItem; value: unknown; onChange: (v: unknown) => void }) {
  const id = `cfg-${item.key.replace(/[^a-zA-Z0-9]/g, "-")}`;
  const disabled = item.apply === "readonly";
  if (item.type === "bool") return <Switch id={id} checked={!!value} onCheckedChange={onChange} disabled={disabled} />;
  if (item.type === "enum" && item.enum) {
    // 分段按钮只用于 ≤3 个短选项（每项 ≤6 字）；长选项一律下拉，避免折行（2026-11-28 定）
    if (item.enum.length <= 3 && item.enum.every((e) => [...(ENUM_LABEL[e] ?? e)].length <= 6)) {
      return (
        <div role="radiogroup" aria-labelledby={id} className="inline-flex flex-wrap rounded-md border p-0.5">
          {item.enum.map((e) => (
            <button
              key={e}
              type="button"
              role="radio"
              aria-checked={value === e}
              disabled={disabled}
              onClick={() => onChange(e)}
              className={cn("rounded-md px-3.5 py-1.5 text-sm disabled:opacity-60", value === e ? "bg-primary font-medium text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
            >
              {ENUM_LABEL[e] ?? e}
            </button>
          ))}
        </div>
      );
    }
    return (
      <Select value={String(value)} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {item.enum.map((e) => (
            <SelectItem key={e} value={e}>
              {ENUM_LABEL[e] ?? e}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  if (item.type === "list") {
    const opts = catalogFor(item.key) ?? (item.enum ? item.enum.map((e) => ({ id: e, name: ENUM_LABEL[e] ?? e })) : null);
    if (opts) return <Chips options={opts} value={(value as string[]) ?? []} onChange={onChange} disabled={disabled} />;
    return (
      <Textarea
        id={id}
        value={((value as string[]) ?? []).join("\n")}
        onChange={(e) => onChange(e.target.value.split("\n"))}
        placeholder="每行一个"
        disabled={disabled}
        className="font-mono text-[12.5px]"
        rows={3}
      />
    );
  }
  if (item.secret || item.type === "secret") return <SecretInput id={id} value={String(value ?? "")} onChange={onChange} disabled={disabled} />;
  return (
    <Input
      id={id}
      type={item.type === "int" ? "number" : "text"}
      value={String(value ?? "")}
      onChange={(e) => onChange(item.type === "int" ? Number(e.target.value) : e.target.value)}
      disabled={disabled}
      className={cn(item.type !== "string" && "font-mono text-[12.5px]", item.type === "int" && "max-w-48 tabular")}
    />
  );
}

/** 取 0 时有特殊含义的数字项：沿用“自动”标记的样式说明当前值。 */
const ZERO_MEANING: Record<string, string> = {
  "media.upload.maxBytes": "0 · 跟随上游（agent-wechat 报告的各类型上限）",
  "endpoints[].maxPayloadBytes": "0 · 自动（上传上限 ×1.4 + 64 KiB）",
};

export function ConfigField({ item, value, onChange, dirty }: { item: ConfigItem; value: unknown; onChange: (v: unknown) => void; dirty?: boolean }) {
  const hint = [item.range, item.why].filter(Boolean).join(" · ");
  return (
    <Field
      id={`cfg-${item.key.replace(/[^a-zA-Z0-9]/g, "-")}`}
      label={item.label}
      hint={hint}
      badge={
        <>
          <ApplyBadge apply={item.apply} />
          {item.phase !== "P1" && <span className="rounded bg-muted px-1 text-[10.5px] text-muted-foreground">{item.phase}</span>}
          {dirty && <span className="size-1.5 rounded-full bg-warn" title="未保存" />}
        </>
      }
    >
      <ConfigControl item={item} value={value} onChange={onChange} />
      {ZERO_MEANING[item.key] && Number(value) === 0 && (
        <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="rounded-md bg-ok/10 px-1.5 py-0.5 text-ok ring-1 ring-ok/20 ring-inset">{ZERO_MEANING[item.key]}</span>
        </div>
      )}
      {item.auto && (
        <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
          {value === autoValue(item) ? (
            <span className="rounded-md bg-ok/10 px-1.5 py-0.5 text-ok ring-1 ring-ok/20 ring-inset">自动 · 跟随管理面板地址</span>
          ) : (
            <button type="button" className="font-medium text-primary hover:underline" onClick={() => onChange(autoValue(item))}>
              恢复自动（{autoValue(item)}）
            </button>
          )}
        </div>
      )}
    </Field>
  );
}

/** 一组配置：P1/P2 直接展示，P3 收在“后续阶段”折叠里。 */
export function ConfigGroup({
  items,
  values,
  set,
  dirty,
}: {
  items: ConfigItem[];
  values: Values;
  set: (k: string, v: unknown) => void;
  dirty: Set<string>;
}) {
  const [more, setMore] = React.useState(false);
  const main = items.filter((i) => i.phase !== "P3");
  const later = items.filter((i) => i.phase === "P3");
  return (
    <div className="divide-y">
      {main.map((i) => (
        <ConfigField key={i.key} item={i} value={values[i.key]} onChange={(v) => set(i.key, v)} dirty={dirty.has(i.key)} />
      ))}
      {later.length > 0 && (
        <div className="py-2">
          <button type="button" onClick={() => setMore(!more)} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            <ChevronDown className={cn("size-3.5 transition-transform", more && "rotate-180")} />
            后续阶段的配置（{later.length}）
          </button>
          {more && (
            <div className="mt-1 divide-y opacity-80">
              {later.map((i) => (
                <ConfigField key={i.key} item={i} value={values[i.key]} onChange={(v) => set(i.key, v)} dirty={dirty.has(i.key)} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export const byKeys = (prefixes: string[], scope?: ConfigItem["scope"]) =>
  CONFIG.filter((c) => prefixes.some((p) => c.key.startsWith(p)) && (!scope || c.scope === scope));
export const byGroup = (group: string) => CONFIG.filter((c) => c.group === group);
