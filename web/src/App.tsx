import * as React from "react";
import {
  Activity,
  ChevronDown,
  Loader2,
  Unplug,
  ArrowUpRight,
  Cable,
  LayoutDashboard,
  LogOut,
  Menu,
  MessagesSquare,
  Moon,
  ScrollText,
  Send,
  Settings2,
  Smartphone,
  Sun,
  Users,
  Bug,
} from "lucide-react";
import { Toaster } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Dot } from "@/components/common";
import { SCENARIOS, REASON, setDaemon, useDaemon, useSession } from "@/lib/session";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { account, endpoints, sends } from "@/lib/mock";
import { OverviewPage } from "@/pages/overview";
import { MessagesPage } from "@/pages/messages";
import { SendsPage } from "@/pages/sends";
import { LogsPage } from "@/pages/logs";
import { ClientPage } from "@/pages/client";
import { EndpointsPage } from "@/pages/endpoints";
import { ChatsPage } from "@/pages/chats";
import { SystemPage } from "@/pages/system";
import { DebugPage } from "@/pages/debug";

export type Route = "overview" | "messages" | "sends" | "logs" | "client" | "endpoints" | "chats" | "system" | "debug";

interface NavItem {
  route: Route;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  count?: () => number | null;
  countLevel?: "review" | "error";
}

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "运行",
    items: [
      { route: "overview", label: "总览", icon: LayoutDashboard },
      { route: "messages", label: "消息", icon: MessagesSquare },
      {
        route: "sends",
        label: "发送记录",
        icon: Send,
        count: () => sends.filter((s) => s.state === "needs_review").length || null,
        countLevel: "review",
      },
      { route: "logs", label: "运行日志", icon: ScrollText },
    ],
  },
  {
    group: "接入",
    items: [
      { route: "client", label: "微信客户端", icon: Smartphone },
      {
        route: "endpoints",
        label: "OneBot 端点",
        icon: Cable,
        count: () => endpoints.filter((e) => e.enabled && ["reconnecting", "error", "auth_failed"].includes(e.state)).length || null,
        countLevel: "error",
      },
      { route: "chats", label: "会话与 ID", icon: Users },
    ],
  },
  {
    group: "系统",
    items: [
      { route: "system", label: "设置", icon: Settings2 },
      { route: "debug", label: "调试", icon: Bug },
    ],
  },
];

const ROUTES = NAV.flatMap((g) => g.items.map((i) => i.route));
const readRoute = (): Route => {
  const h = location.hash.replace(/^#\/?/, "").split("?")[0] as Route;
  return ROUTES.includes(h) ? h : "overview";
};

export function navigate(route: Route, query?: string) {
  location.hash = `/${route}${query ? `?${query}` : ""}`;
}

function useRoute() {
  const [route, setRoute] = React.useState<Route>(readRoute);
  React.useEffect(() => {
    const on = () => setRoute(readRoute());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

function useTheme() {
  const [dark, setDark] = React.useState(() => document.documentElement.classList.contains("dark"));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("solwind.theme", next ? "dark" : "light");
    } catch {
      /* 存储不可用时只在本次会话生效 */
    }
    setDark(next);
  };
  return { dark, toggle };
}

function Brand() {
  return (
    <div className="flex items-center gap-2 px-3 py-3">
      <svg viewBox="0 0 24 24" className="size-6 text-primary" aria-hidden>
        <circle cx="8" cy="8" r="3.2" fill="currentColor" opacity="0.9" />
        <path d="M3 14.5c4-2 7 2 11 0s5-2 7-1" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M5 19c3-1.4 6 1.2 9 0s4.5-1.2 6-.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" opacity="0.55" />
      </svg>
      <div className="leading-tight">
        <div className="text-[15px] font-semibold tracking-tight">Solwind</div>
        <div className="text-[11px] text-muted-foreground">WeChat · OneBot v11</div>
      </div>
    </div>
  );
}

function Nav({ route, onNavigate }: { route: Route; onNavigate?: () => void }) {
  return (
    <nav className="flex flex-col gap-5 px-3 py-3">
      {NAV.map((g) => (
        <div key={g.group}>
          <div className="px-3 pb-1.5 text-xs font-medium tracking-wider text-muted-foreground uppercase">{g.group}</div>
          <ul className="flex flex-col gap-1">
            {g.items.map((item) => {
              const active = item.route === route;
              const count = item.count?.();
              return (
                <li key={item.route}>
                  <a
                    href={`#/${item.route}`}
                    onClick={onNavigate}
                    className={cn(
                      "flex h-10 items-center gap-3 rounded-lg px-3 text-[15px] transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                      active ? "bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <item.icon className={cn("size-[18px]", active && "text-primary")} />
                    <span className="flex-1">{item.label}</span>
                    {count ? (
                      <span
                        className={cn(
                          "rounded px-1.5 text-[11px] font-semibold tabular text-white",
                          item.countLevel === "review" ? "bg-review" : "bg-error",
                        )}
                      >
                        {count}
                      </span>
                    ) : null}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function SidebarFooter() {
  return (
    <div className="border-t p-3 text-xs text-muted-foreground">
      <div className="flex items-center justify-between">
        <span>solwind 0.1.0-mvp</span>
        <a className="inline-flex items-center gap-0.5 hover:text-foreground" href="#/system?cat=about">
          关于
          <ArrowUpRight className="size-3" />
        </a>
      </div>
    </div>
  );
}

function TopBar({ onMenu, theme }: { onMenu: () => void; theme: ReturnType<typeof useTheme> }) {
  const session = useSession();
  const daemon = useDaemon();
  const down = daemon.kind !== "ready";
  const online = !down && session.kind === "online";
  const statusText = down
    ? daemon.kind === "stopped"
      ? "微信客户端已停止"
      : "微信客户端重启中"
    : { online: "在线", first_run: "未登录", signed_out: "已退出登录", disconnected: "已断开", reconnecting: "重连中" }[session.kind];
  const bad = endpoints.filter((e) => e.enabled && ["reconnecting", "error", "auth_failed"].includes(e.state));
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur sm:px-5">
      <Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={onMenu} aria-label="打开导航">
        <Menu />
      </Button>
      <a href="#/client" className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent">
        <Dot
          level={online ? "ok" : down ? (daemon.kind === "stopped" ? "error" : "progress") : session.kind === "reconnecting" ? "progress" : session.kind === "disconnected" ? "neutral" : "error"}
          pulse={(down && daemon.kind !== "stopped") || (!down && session.kind === "reconnecting")}
        />
        <span className="truncate text-sm font-medium">{session.kind === "first_run" ? "未登录微信" : account.nickname}</span>
        <span className={cn("hidden truncate text-xs sm:inline", online ? "text-muted-foreground" : "font-medium text-error")}>{statusText}</span>
      </a>
      <span className="hidden h-4 w-px bg-border sm:block" />
      <a href="#/endpoints" className="hidden items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent sm:flex">
        <Activity className="size-3.5" />
        {endpoints.filter((e) => e.enabled).length - bad.length}/{endpoints.filter((e) => e.enabled).length} 端点正常
        {bad.length > 0 && <span className="text-error">· {bad.map((b) => b.name).join("、")} 异常</span>}
      </a>
      <div className="ml-auto flex items-center gap-1.5">
        <ScenarioMenu />
        <Button variant="ghost" size="icon-sm" onClick={theme.toggle} aria-label={theme.dark ? "切换到浅色" : "切换到深色"}>
          {theme.dark ? <Sun /> : <Moon />}
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="退出管理面板">
          <LogOut />
        </Button>
      </div>
    </header>
  );
}

/** 示例数据菜单：MVP 用来模拟上游事件，真实环境由 agent-wechat 事件触发。 */
function ScenarioMenu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="inline-flex items-center gap-1 rounded border border-dashed px-1.5 py-px text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground">
          示例数据
          <ChevronDown className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="font-normal">MVP 演示：模拟 agent-wechat 事件。真实环境中这些状态由上游事件自动触发。</DropdownMenuLabel>
        {(["账号", "登录过程", "内置 daemon"] as const).map((g) => (
          <React.Fragment key={g}>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{g}</DropdownMenuLabel>
            {SCENARIOS.filter((x) => x.group === g).map((x) => (
              <DropdownMenuItem key={x.id} onSelect={() => { x.run(); if (g !== "登录过程" && !["online", "d-ready"].includes(x.id)) navigate("overview"); }}>
                {x.label}
              </DropdownMenuItem>
            ))}
          </React.Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 账号不在线或内置 daemon 不可用时，其他页面顶部显示的状态条。总览和微信客户端页已有完整状态卡，不重复显示。 */
function SessionBanner({ route }: { route: Route }) {
  const s = useSession();
  const d = useDaemon();
  if (route === "client" || route === "overview") return null;
  if (d.kind !== "ready") {
    const stopped = d.kind === "stopped";
    return (
      <div className={cn("flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm sm:px-6", stopped ? "border-error/30 bg-error/8" : "border-progress/30 bg-progress/8")} role="status">
        {stopped ? <Unplug className="size-4 shrink-0 text-error" /> : <Loader2 className="size-4 shrink-0 animate-spin text-progress" />}
        <span className="min-w-0 flex-1">{stopped ? "微信客户端（agent-wechat）已停止，收发消息暂停。" : "微信客户端（agent-wechat）意外退出，正在自动重启。"}</span>
        <Button size="sm" variant={stopped ? "default" : "outline"} className="min-w-24" onClick={() => (stopped ? setDaemon({ kind: "ready" }) : navigate("client"))}>
          {stopped ? "重启" : "查看"}
        </Button>
      </div>
    );
  }
  if (s.kind === "online") return null;
  const cfg = {
    first_run: { cls: "border-primary/30 bg-primary/8 text-foreground", icon: Smartphone, text: "还没有登录微信。扫码登录后才能收发消息。", action: "去登录" },
    signed_out: { cls: "border-error/30 bg-error/8", icon: LogOut, text: s.kind === "signed_out" ? `微信已退出登录：${REASON[s.reason].title}。收发消息已暂停。` : "", action: "重新登录" },
    disconnected: { cls: "border-border bg-muted", icon: Unplug, text: "已手动断开与微信的连接，登录信息保留。", action: "重新连接" },
    reconnecting: { cls: "border-progress/30 bg-progress/8", icon: Loader2, text: "与微信的连接中断，正在自动重连，不需要操作。", action: "查看" },
  }[s.kind];
  return (
    <div className={cn("flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm sm:px-6", cfg.cls)} role="status">
      <cfg.icon className={cn("size-4 shrink-0", s.kind === "reconnecting" && "animate-spin text-progress", s.kind === "signed_out" && "text-error", s.kind === "first_run" && "text-primary")} />
      <span className="min-w-0 flex-1">{cfg.text}</span>
      <Button size="sm" variant={s.kind === "reconnecting" || s.kind === "disconnected" ? "outline" : "default"} className="min-w-24" onClick={() => navigate("overview")}>
        {cfg.action}
      </Button>
    </div>
  );
}

export default function App() {
  const route = useRoute();
  const theme = useTheme();
  const [menu, setMenu] = React.useState(false);
  React.useEffect(() => {
    window.scrollTo(0, 0);
  }, [route]);

  const page = {
    overview: <OverviewPage />,
    messages: <MessagesPage />,
    sends: <SendsPage />,
    logs: <LogsPage />,
    client: <ClientPage />,
    endpoints: <EndpointsPage />,
    chats: <ChatsPage />,
    system: <SystemPage />,
    debug: <DebugPage />,
  }[route];

  return (
    <TooltipProvider>
      <div className="flex min-h-full">
        <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-sidebar lg:flex">
          <Brand />
          <div className="flex-1 overflow-y-auto">
            <Nav route={route} />
          </div>
          <SidebarFooter />
        </aside>
        <Sheet open={menu} onOpenChange={setMenu}>
          <SheetContent side="left" className="w-64 bg-sidebar p-0" aria-describedby={undefined}>
            <SheetTitle className="sr-only">导航</SheetTitle>
            <Brand />
            <Nav route={route} onNavigate={() => setMenu(false)} />
          </SheetContent>
        </Sheet>
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar onMenu={() => setMenu(true)} theme={theme} />
          <SessionBanner route={route} />
          <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-5 sm:px-6">{page}</main>
        </div>
      </div>
      <Toaster position="bottom-right" richColors closeButton />
    </TooltipProvider>
  );
}
