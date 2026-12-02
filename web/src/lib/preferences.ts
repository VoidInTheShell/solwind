// 界面偏好只存在当前浏览器（不经后端）：solwind.preferences 保存设置页里的偏好值，
// 显示模式另存 solwind.theme，index.html 在首屏渲染前读它，避免闪烁。
export const PREFS_KEY = "solwind.preferences";
const THEME_KEY = "solwind.theme";

// fmtTime 等每行都会读偏好：解析一次，保存时失效
let cache: Record<string, unknown> | null = null;
export function loadPrefs(): Record<string, unknown> {
  if (cache) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Record<string, unknown>;
  } catch {
    cache = {};
  }
  return cache;
}

/** 读一项偏好；没存过或类型不对时用默认值。 */
export function pref<T>(key: string, fallback: T): T {
  const v = loadPrefs()[key];
  return v !== undefined && typeof v === typeof fallback && Array.isArray(v) === Array.isArray(fallback) ? (v as T) : fallback;
}

export function savePrefs(v: Record<string, unknown>) {
  const next = { ...loadPrefs(), ...v };
  cache = next;
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    /* 存储不可用时只在本次会话生效 */
  }
  if ("preferences.appearance.mode" in v) saveTheme(v["preferences.appearance.mode"] as ThemeMode);
}

export type ThemeMode = "light" | "dark" | "system";
export function themeMode(): ThemeMode {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === "dark" || t === "light" ? t : "system";
  } catch {
    return "system";
  }
}
export function saveTheme(mode: ThemeMode) {
  try {
    if (mode === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, mode);
  } catch {
    /* 同上 */
  }
}
export const applyTheme = (mode: ThemeMode) =>
  document.documentElement.classList.toggle("dark", mode === "dark" || (mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches));

/** 面板界面偏好键（仅保存在当前浏览器 localStorage）。 */
export const WIRED_PREFERENCES = [
  "preferences.appearance.mode",
  "preferences.appearance.timeFormat",
  "preferences.layout.defaultRoute",
  "preferences.logs.levels",
  "preferences.logs.autoScrollWrap",
  "preferences.messageLog.autoRefresh",
];
