// 首次引导（规范 §7 登录卡）：在本浏览器完成初始化后进入“扫码登录微信 → 完成”，
// 结束前不进管理面板。标记放在 sessionStorage，刷新页面后继续引导；存储不可用时只在内存里。
import * as React from "react";

const KEY = "solwind.onboarding";
const read = () => {
  try {
    return sessionStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};
let active = read();
const subs = new Set<() => void>();
function set(next: boolean) {
  active = next;
  try {
    if (next) sessionStorage.setItem(KEY, "1");
    else sessionStorage.removeItem(KEY);
  } catch {
    /* 存储不可用：只在本页生效 */
  }
  subs.forEach((f) => f());
}
export const beginOnboarding = () => set(true);
export const finishOnboarding = () => set(false);
export function useOnboarding() {
  return React.useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => active,
  );
}
