import * as React from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Columns3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * 通用数据表：可选显示列 + 排序 + 分页。
 * 列显示偏好按 storageKey 存在浏览器里（失败时只在本次会话生效）。
 */
export interface Column<T> {
  id: string;
  header: string;
  cell: (row: T) => React.ReactNode;
  /** 返回可比较的值即可排序 */
  sort?: (row: T) => string | number;
  align?: "left" | "right" | "center";
  /** 不允许隐藏（如主列、操作列） */
  pinned?: boolean;
  /** 默认隐藏 */
  hidden?: boolean;
  className?: string;
}

export interface RemotePaging {
  total: number;
  /** 从 0 开始 */
  page: number;
  size: number;
  onPage: (p: number) => void;
  onSize: (s: number) => void;
  sort: { id: string; dir: 1 | -1 } | null;
  onSort: (s: { id: string; dir: 1 | -1 } | null) => void;
}

function loadHidden(key: string, cols: Column<unknown>[]): Set<string> {
  try {
    const raw = localStorage.getItem(`solwind.cols.${key}`);
    if (raw) return new Set(JSON.parse(raw) as string[]);
  } catch {
    /* 存储不可用 */
  }
  return new Set(cols.filter((c) => c.hidden).map((c) => c.id));
}

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  storageKey,
  toolbar,
  empty = "没有数据。",
  pageSizes = [10, 20, 50],
  rowClassName,
  minWidth = 760,
  remote,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  storageKey: string;
  toolbar?: React.ReactNode;
  empty?: React.ReactNode;
  pageSizes?: number[];
  rowClassName?: (row: T) => string | undefined;
  minWidth?: number;
  /** 服务端分页/排序：rows 即当前页，排序和翻页交给调用方取数。 */
  remote?: RemotePaging;
}) {
  const [hidden, setHidden] = React.useState(() => loadHidden(storageKey, columns as Column<unknown>[]));
  const [sort, setSort] = React.useState<{ id: string; dir: 1 | -1 } | null>(null);
  const [size, setSize] = React.useState(pageSizes[0]);
  const [page, setPage] = React.useState(0);

  const saveHidden = (next: Set<string>) => {
    setHidden(next);
    try {
      localStorage.setItem(`solwind.cols.${storageKey}`, JSON.stringify([...next]));
    } catch {
      /* 存储不可用 */
    }
  };

  const visible = columns.filter((c) => c.pinned || !hidden.has(c.id));
  const sorted = React.useMemo(() => {
    if (remote) return rows;
    const col = sort && columns.find((c) => c.id === sort.id);
    if (!col?.sort) return rows;
    return [...rows].sort((a, b) => {
      const x = col.sort!(a);
      const y = col.sort!(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort!.dir;
    });
  }, [rows, sort, columns, remote]);

  const pages = Math.max(1, Math.ceil(sorted.length / size));
  const cur = Math.min(page, pages - 1);
  const slice = remote ? rows : sorted.slice(cur * size, cur * size + size);
  React.useEffect(() => {
    if (!remote) setPage(0);
  }, [rows.length, size, remote]);

  const activeSort = remote ? remote.sort : sort;
  const toggleSort = (id: string) => {
    const next = (s: { id: string; dir: 1 | -1 } | null) => (s?.id !== id ? { id, dir: 1 as const } : s.dir === 1 ? { id, dir: -1 as const } : null);
    if (remote) remote.onSort(next(remote.sort));
    else setSort(next);
  };

  return (
    <div className="overflow-hidden rounded-xl border bg-card shadow-xs">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{toolbar}</div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              <Columns3 />
              显示列
              <span className="rounded bg-muted px-1 text-[11px] tabular text-muted-foreground">
                {visible.length}/{columns.length}
              </span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>选择要显示的列</DropdownMenuLabel>
            {columns.map((c) => (
              <DropdownMenuCheckboxItem
                key={c.id}
                checked={c.pinned || !hidden.has(c.id)}
                disabled={c.pinned}
                onSelect={(e) => e.preventDefault()}
                onCheckedChange={(v) => {
                  const next = new Set(hidden);
                  if (v) next.delete(c.id);
                  else next.add(c.id);
                  saveHidden(next);
                }}
              >
                {c.header}
                {c.pinned && <span className="ml-auto text-[11px] text-muted-foreground">固定</span>}
              </DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => saveHidden(new Set(columns.filter((c) => c.hidden).map((c) => c.id)))}>恢复默认</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-[14.5px]" style={{ minWidth }}>
          <thead>
            <tr className="border-b bg-muted/50 text-left text-[13px] text-muted-foreground">
              {visible.map((c, i) => (
                <th
                  key={c.id}
                  scope="col"
                  className={cn("h-11 px-3 font-medium whitespace-nowrap", i === 0 && "pl-4", c.align === "right" && "text-right", c.align === "center" && "text-center")}
                  aria-sort={activeSort?.id === c.id ? (activeSort.dir === 1 ? "ascending" : "descending") : undefined}
                >
                  {c.sort ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(c.id)}
                      className={cn("inline-flex items-center gap-1 rounded hover:text-foreground", activeSort?.id === c.id && "text-foreground", c.align === "right" && "flex-row-reverse")}
                    >
                      {c.header}
                      {activeSort?.id === c.id ? activeSort.dir === 1 ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" /> : <ArrowUpDown className="size-3.5 opacity-40" />}
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {slice.map((r) => (
              <tr key={rowKey(r)} className={cn("transition-colors hover:bg-muted/40", rowClassName?.(r))}>
                {visible.map((c, i) => (
                  <td key={c.id} className={cn("px-3 py-3 align-middle", i === 0 && "pl-4", c.align === "right" && "text-right", c.align === "center" && "text-center", c.className)}>
                    {c.cell(r)}
                  </td>
                ))}
              </tr>
            ))}
            {slice.length === 0 && (
              <tr>
                <td colSpan={visible.length} className="px-4 py-12 text-center text-sm text-muted-foreground">
                  {empty}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {remote ? (
        <Pager total={remote.total} page={remote.page} size={remote.size} sizes={pageSizes} onPage={remote.onPage} onSize={remote.onSize} />
      ) : (
        <Pager total={sorted.length} page={cur} size={size} sizes={pageSizes} onPage={setPage} onSize={setSize} />
      )}
    </div>
  );
}

/** 分页栏：DataTable、运行日志、实时活动共用。固定在卡片底部。 */
export function Pager({
  total,
  page,
  size,
  sizes,
  onPage,
  onSize,
  className,
}: {
  total: number;
  page: number;
  size: number;
  sizes: number[];
  onPage: (p: number) => void;
  onSize: (s: number) => void;
  className?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / size));
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm text-muted-foreground", className)}>
      <span className="tabular">
        共 {total} 条{total > 0 && `，第 ${page * size + 1}–${Math.min(total, page * size + size)} 条`}
      </span>
      <div className="flex items-center gap-3">
        <span className="flex items-center gap-1.5">
          每页
          <Select value={String(size)} onValueChange={(v) => { onSize(Number(v)); onPage(0); }}>
            <SelectTrigger className="h-9 w-20 text-sm" aria-label="每页条数">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {sizes.map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </span>
        <span className="tabular">
          {page + 1} / {pages} 页
        </span>
        <div className="flex gap-1">
          {(
            [
              [ChevronsLeft, "第一页", 0],
              [ChevronLeft, "上一页", page - 1],
              [ChevronRight, "下一页", page + 1],
              [ChevronsRight, "最后一页", pages - 1],
            ] as const
          ).map(([I, label, t]) => (
            <Button key={label} variant="outline" size="icon-sm" aria-label={label} disabled={t < 0 || t >= pages || t === page} onClick={() => onPage(t)}>
              <I />
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
