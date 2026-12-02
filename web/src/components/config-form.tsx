import * as React from "react";
import { ChevronDown, Eye, EyeOff } from "lucide-react";
import { Input, Textarea } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApplyBadge, Field } from "@/components/common";
import { CONFIG, type ConfigItem } from "@/lib/config-schema";
import { MESSAGE_KINDS, THREAD_KINDS } from "@/lib/catalog";
import { cn } from "@/lib/utils";

const BYTES_PER_MB = 1024 * 1024;

/** 通用端点类型等枚举文案（供端点页标题/卡片等处复用）。 */
export const ENUM_LABEL: Record<string, string> = {
  httpServer: "HTTP 服务",
  httpPost: "HTTP 上报",
  wsServer: "正向 WebSocket",
  wsClient: "反向 WebSocket",
};

/** 按配置键 + 枚举值映射的界面文案，避免同名枚举值跨字段冲突。 */
const FIELD_ENUM_LABEL: Record<string, Record<string, string>> = {
  "upstream.mode": {
    managed: "内置微信客户端（托管）",
    headless: "外部微信服务",
  },
  "upstream.login.strategy": {
    auto: "自动",
    "saved-device": "优先重连已保存设备",
    qr: "直接扫码",
  },
  "upstream.login.qrRefreshMode": {
    auto: "自动刷新",
    manual: "手动刷新",
  },
  "endpoints[].type": {
    httpServer: "HTTP 服务",
    httpPost: "HTTP 上报",
    wsServer: "正向 WebSocket",
    wsClient: "反向 WebSocket",
  },
  "endpoints[].host": {
    "127.0.0.1": "仅本机（127.0.0.1）",
    "::1": "仅本机 IPv6（::1）",
    "0.0.0.0": "全部网卡（0.0.0.0）",
  },
  "manager.host": {
    "127.0.0.1": "仅本机（127.0.0.1）",
    "::1": "仅本机 IPv6（::1）",
    "0.0.0.0": "全部网卡（0.0.0.0）",
  },
  "endpoints[].messageFormat": {
    array: "消息段数组（推荐）",
    string: "CQ 码字符串",
  },
  "endpoints[].role": {
    Universal: "双向收发（Universal）",
    Api: "仅发送与查询（API）",
    Event: "仅接收推送（Event）",
  },
  "endpoints[].outbox.onFull": {
    drop_oldest: "丢弃最早的消息",
    drop_new: "丢弃新来的消息",
    pause_endpoint: "暂停此端点",
  },
  "endpoints[].outbox.whileDisabled": {
    skip: "不暂存，启用后只收新消息",
    keep: "继续暂存，启用后补发",
  },
  "endpoints[].compat.identity": {
    solwind: "SolWind（推荐）",
    snowluma: "SnowLuma（仅兼容测试）",
    napcat: "NapCat（仅兼容测试）",
  },
  "endpoints[].compat.voiceFormat": {
    inherit: "沿用全局",
    mp3: "MP3",
    wav: "WAV",
    ogg: "OGG",
    amr: "AMR",
    raw: "原始格式（不推荐）",
  },
  "endpoints[].policy.inbound.groupMode": {
    all: "全部群",
    allowlist: "仅白名单",
    blocklist: "排除黑名单",
    none: "不转发群消息",
  },
  "endpoints[].policy.outbound.targetScope": {
    mapped_only: "所有已知联系人与群",
    replied_only: "仅回复近期发来消息的会话",
  },
  "endpoints[].policy.rateLimit.onExceed": {
    queue: "排队等待",
    reject: "直接拒绝",
  },
  "endpoints[].policy.unsupportedSegment": {
    reject: "整条拒发",
    drop: "去掉不支持部分后发送",
  },
  "media.download.when": {
    before_push: "推送前先下载好",
    on_request: "机器人来取时再下载",
  },
  "media.voice.transcodeFormat": {
    mp3: "MP3（推荐）",
    wav: "WAV",
    ogg: "OGG",
    amr: "AMR",
    raw: "原始格式（不推荐）",
  },
  "media.video.mode": {
    token_url: "提供下载链接",
    text_only: "只给文件名和大小",
  },
  "media.sticker.mode": {
    image: "按图片提供下载链接",
    text_only: "仅转为文字占位",
  },
  "reliability.initialCursor": {
    newest: "仅接收启动后的新消息",
    zero: "从头补拉保留的历史消息",
  },
  "manager.logLevel": {
    debug: "调试（debug）",
    info: "常规（info）",
    warn: "警告（warn）",
    error: "仅错误（error）",
  },
  "preferences.appearance.mode": {
    light: "浅色",
    dark: "深色",
    system: "跟随系统",
  },
  "preferences.appearance.timeFormat": {
    "24h": "24 小时制",
    "12h": "12 小时制",
  },
  "preferences.layout.defaultRoute": {
    overview: "总览",
    wechat: "微信客户端",
    endpoints: "OneBot 端点",
    messages: "消息",
    logs: "运行日志",
    settings: "设置",
  },
  "preferences.logs.levels": {
    debug: "调试",
    info: "常规",
    warn: "警告",
    error: "错误",
  },
};

export function enumLabel(key: string, value: string): string {
  return FIELD_ENUM_LABEL[key]?.[value] ?? ENUM_LABEL[value] ?? value;
}

const CATALOG_OPTIONS: Record<string, { id: string; name: string }[]> = {
  messageTypes: MESSAGE_KINDS.map((k) => ({ id: k.id, name: k.name })),
  conversationTypes: THREAD_KINDS.map((k) => ({ id: k.id, name: k.short })),
};
const catalogFor = (key: string) => {
  const last = key.split(".").pop() ?? "";
  return CATALOG_OPTIONS[last];
};

/** 校验并解析重连退避字符串，与服务端规则一致。 */
export function parseBackoffPreview(raw: string): { ok: true; sequence: number[] } | { ok: false; message: string } {
  const s = raw.trim();
  if (!s) return { ok: false, message: "请填写重连间隔，例如 1000..30000 或 1000, 3000, 10000" };
  const range = /^(\d+)\s*\.\.\s*(\d+)$/.exec(s);
  if (range) {
    const min = Number(range[1]);
    const max = Number(range[2]);
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 10 || max > 300000) {
      return { ok: false, message: "数值需在 10 到 300000 毫秒之间" };
    }
    if (min > max) return { ok: false, message: "最小值不能大于最大值" };
    const sequence = [min];
    while (sequence.at(-1)! < max) sequence.push(Math.min(max, sequence.at(-1)! * 2));
    return { ok: true, sequence };
  }
  const parts = s.split(",").map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length === 0 || parts.length > 20 || parts.some((p) => !/^\d+$/.test(p))) {
    return { ok: false, message: "格式无效：请填写“最小..最大”（如 1000..30000）或逗号分隔的毫秒数（最多 20 项）" };
  }
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isSafeInteger(n) || n < 10 || n > 300000)) {
    return { ok: false, message: "每一项需在 10 到 300000 毫秒之间" };
  }
  return { ok: true, sequence: nums };
}

function fmtWaitMs(ms: number): string {
  if (ms < 1000) return `${ms} 毫秒`;
  if (ms % 1000 === 0) return `${ms / 1000} 秒`;
  return `${(ms / 1000).toFixed(1)} 秒`;
}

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

/** 从后端返回的脱敏 values 中提取密钥字段的 configured 状态。 */
export function configuredOf(values: Record<string, unknown> | undefined | null): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!values) return out;
  for (const [k, v] of Object.entries(values)) {
    if (v !== null && typeof v === "object" && !Array.isArray(v) && "configured" in v) {
      out[k] = Boolean((v as { configured: unknown }).configured);
    }
  }
  return out;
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
    <div className="flex flex-wrap gap-1.5">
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
          >
            {o.name}
          </button>
        );
      })}
    </div>
  );
}

function SecretInput({
  id,
  value,
  onChange,
  disabled,
  configured,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  configured?: boolean;
}) {
  const [show, setShow] = React.useState(false);
  const placeholder = disabled
    ? configured
      ? "已设置"
      : "未设置"
    : configured
      ? "已设置 · 留空保留现值"
      : "未设置";
  return (
    <div className="relative">
      <Input
        id={id}
        type={show && !disabled ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className={cn("font-mono", !disabled && "pr-9")}
        autoComplete="off"
      />
      {!disabled && (
        <button
          type="button"
          className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
          onClick={() => setShow(!show)}
          aria-label={show ? "隐藏" : "显示"}
        >
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      )}
    </div>
  );
}

function bytesToMbDisplay(bytes: unknown): string {
  if (bytes === "" || bytes === undefined || bytes === null) return "";
  const n = Number(bytes);
  if (!Number.isFinite(n)) return "";
  if (n === 0) return "0";
  const mb = n / BYTES_PER_MB;
  return Number.isInteger(mb) ? String(mb) : String(Math.round(mb * 100) / 100);
}

function NumberInput({
  id,
  item,
  value,
  onChange,
  disabled,
}: {
  id: string;
  item: ConfigItem;
  value: unknown;
  onChange: (v: unknown) => void;
  disabled?: boolean;
}) {
  const isMb = item.unit === "mb";
  const formatExternal = React.useCallback(
    (v: unknown) => {
      if (v === "" || v === undefined || v === null) return "";
      return isMb ? bytesToMbDisplay(v) : String(v);
    },
    [isMb],
  );
  const [draft, setDraft] = React.useState<string>(() => formatExternal(value));
  const focusedRef = React.useRef(false);

  React.useEffect(() => {
    if (!focusedRef.current) {
      setDraft(formatExternal(value));
    }
  }, [value, formatExternal]);

  const min = item.min !== undefined ? (isMb ? Math.floor(item.min / BYTES_PER_MB) : item.min) : undefined;
  const max = item.max !== undefined ? (isMb ? Math.floor(item.max / BYTES_PER_MB) : item.max) : undefined;
  const step = item.step ?? 1;

  return (
    <div className="flex items-center gap-2">
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onBlur={() => {
          focusedRef.current = false;
          if (draft.trim() === "" || Number.isNaN(Number(draft))) {
            setDraft(formatExternal(value));
          } else {
            setDraft(formatExternal(value));
          }
        }}
        onChange={(e) => {
          const raw = e.target.value;
          setDraft(raw);
          if (raw.trim() === "") return;
          const num = Number(raw);
          if (!Number.isFinite(num)) return;
          onChange(isMb ? Math.round(num * BYTES_PER_MB) : Math.trunc(num));
        }}
        disabled={disabled}
        className="max-w-48 font-mono text-[12.5px] tabular"
      />
      {isMb && <span className="text-xs text-muted-foreground">MB</span>}
    </div>
  );
}

export function ConfigControl({
  item,
  value,
  onChange,
  configured,
}: {
  item: ConfigItem;
  value: unknown;
  onChange: (v: unknown) => void;
  configured?: boolean;
}) {
  const id = `cfg-${item.key.replace(/[^a-zA-Z0-9]/g, "-")}`;
  const disabled = item.apply === "readonly";
  if (item.type === "bool") return <Switch id={id} checked={!!value} onCheckedChange={onChange} disabled={disabled} />;
  if (item.type === "enum" && item.enum) {
    // 分段按钮只用于 ≤3 个短选项（每项 ≤6 字）；长选项一律下拉，避免折行（2026-11-28 定）
    if (item.enum.length <= 3 && item.enum.every((e) => [...enumLabel(item.key, e)].length <= 6)) {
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
              className={cn(
                "rounded-md px-3.5 py-1.5 text-sm disabled:opacity-60",
                value === e ? "bg-primary font-medium text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {enumLabel(item.key, e)}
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
              {enumLabel(item.key, e)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  if (item.type === "list") {
    const opts = catalogFor(item.key) ?? (item.enum ? item.enum.map((e) => ({ id: e, name: enumLabel(item.key, e) })) : null);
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
  // 文件路径（即使后端脱敏为 {configured}）始终用普通文本框，不渲染密码框
  if (item.type === "path") {
    const placeholder =
      item.key === "manager.bootstrapTokenFile"
        ? "初始化完成后已自动清除"
        : item.secret
          ? configured
            ? "已设置 · 留空保留现值"
            : "未设置"
          : undefined;
    return (
      <Input
        id={id}
        type="text"
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className="font-mono text-[12.5px]"
        autoComplete="off"
      />
    );
  }
  if (item.secret || item.type === "secret") {
    return <SecretInput id={id} value={String(value ?? "")} onChange={onChange} disabled={disabled} configured={configured} />;
  }
  if (item.type === "int") {
    return <NumberInput id={id} item={item} value={value} onChange={onChange} disabled={disabled} />;
  }
  return (
    <Input
      id={id}
      type="text"
      value={String(value ?? "")}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      className={cn(item.type !== "string" && "font-mono text-[12.5px]")}
    />
  );
}

/** 取 0 时有特殊含义的数字项：沿用“自动”标记的样式说明当前值。 */
const ZERO_MEANING: Record<string, string> = {
  "media.download.maxBytes": "0 · 不额外限制",
  "media.upload.maxBytes": "0 · 自动遵循微信上限",
  "endpoints[].maxPayloadBytes": "0 · 自动按发送上限推算",
};

export function ConfigField({
  item,
  value,
  onChange,
  dirty,
  configured,
}: {
  item: ConfigItem;
  value: unknown;
  onChange: (v: unknown) => void;
  dirty?: boolean;
  configured?: boolean;
}) {
  const backoffCheck = item.key === "upstream.sse.reconnectBackoffMs" ? parseBackoffPreview(String(value ?? "")) : null;
  return (
    <Field
      id={`cfg-${item.key.replace(/[^a-zA-Z0-9]/g, "-")}`}
      label={item.label}
      hint={item.why ?? ""}
      badge={
        <>
          <ApplyBadge apply={item.apply} />
          {dirty && <span className="size-1.5 rounded-full bg-warn" title="未保存" />}
        </>
      }
    >
      <ConfigControl item={item} value={value} onChange={onChange} configured={configured} />
      {backoffCheck && (
        <div className="mt-1.5 text-xs">
          {backoffCheck.ok ? (
            <span className="text-muted-foreground">
              实际等待序列：{backoffCheck.sequence.map(fmtWaitMs).join(" → ")}
            </span>
          ) : (
            <span className="text-error">{backoffCheck.message}</span>
          )}
        </div>
      )}
      {ZERO_MEANING[item.key] && typeof value === "number" && value === 0 && (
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

/** 本次会话内记住各分组“高级设置”的展开状态（刷新页面后恢复默认收起）。 */
const expandedGroups = new Set<string>();

/** 一组配置：上方直接展示常用项，下方在同组内收起“高级设置（N）”。 */
export function ConfigGroup({
  groupId,
  common,
  advanced,
  values,
  set,
  dirty,
  configured,
  customFields,
}: {
  groupId: string;
  common: ConfigItem[];
  advanced: ConfigItem[];
  values: Values;
  set: (k: string, v: unknown) => void;
  dirty: Set<string>;
  configured?: Record<string, boolean>;
  customFields?: Record<string, React.ReactNode>;
}) {
  const [more, setMore] = React.useState(() => expandedGroups.has(groupId));
  React.useEffect(() => {
    setMore(expandedGroups.has(groupId));
  }, [groupId]);
  const toggleMore = () => {
    setMore((prev) => {
      const next = !prev;
      if (next) expandedGroups.add(groupId);
      else expandedGroups.delete(groupId);
      return next;
    });
  };
  const renderItem = (i: ConfigItem) =>
    customFields && i.key in customFields ? (
      <React.Fragment key={i.key}>{customFields[i.key]}</React.Fragment>
    ) : (
      <ConfigField
        key={i.key}
        item={i}
        value={values[i.key]}
        onChange={(v) => set(i.key, v)}
        dirty={dirty.has(i.key)}
        configured={configured?.[i.key]}
      />
    );
  const advancedDirty = advanced.some((i) => dirty.has(i.key));
  return (
    <div className="divide-y">
      {common.map(renderItem)}
      {advanced.length > 0 && (
        <div className="py-2.5">
          <button
            type="button"
            aria-expanded={more}
            onClick={toggleMore}
            className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronDown className={cn("size-3.5 transition-transform", more && "rotate-180")} />
            <span>高级设置（{advanced.length}）</span>
            {advancedDirty && !more && <span className="size-1.5 rounded-full bg-warn" title="包含未保存的修改" />}
          </button>
          {more && <div className="mt-1 divide-y">{advanced.map(renderItem)}</div>}
        </div>
      )}
    </div>
  );
}

export const byKeys = (prefixes: string[], scope?: ConfigItem["scope"]) =>
  CONFIG.filter((c) => prefixes.some((p) => c.key.startsWith(p)) && (!scope || c.scope === scope));
export const byGroup = (group: string) => CONFIG.filter((c) => c.group === group);
