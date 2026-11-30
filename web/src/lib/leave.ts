// 未保存改动的离开确认（规范 §6）：关闭/刷新页面用浏览器原生 beforeunload；
// 面板内切换路由（hash 变化）用原生 confirm，取消时退回原地址。
import * as React from "react";

type Guard = { dirty: boolean; leaves: (next: URL, prev: URL) => boolean };
const guards = new Set<{ current: Guard }>();
let last = location.href;

const blocking = (next: URL, prev: URL) => [...guards].some((g) => g.current.dirty && g.current.leaves(next, prev));

// 模块加载时注册，先于页面自己的 hashchange 监听执行
window.addEventListener("hashchange", (e) => {
  const next = new URL(location.href);
  const prev = new URL(last);
  if (blocking(next, prev) && !window.confirm("有未保存的修改，离开后会丢失。确定离开？")) {
    e.stopImmediatePropagation();
    history.replaceState(history.state, "", last);
    return;
  }
  last = location.href;
});
window.addEventListener("beforeunload", (e) => {
  if ([...guards].some((g) => g.current.dirty)) e.preventDefault();
});

export const routeOf = (u: URL) => u.hash.replace(/^#\/?/, "").split("?")[0];
const routeChanged = (next: URL, prev: URL) => routeOf(next) !== routeOf(prev);

/** dirty 为真时拦截离开；leaves 判断某次 hash 变化是否算离开（默认：路由变了）。 */
export function useLeaveGuard(dirty: boolean, leaves: Guard["leaves"] = routeChanged) {
  const ref = React.useRef<Guard>({ dirty, leaves });
  ref.current = { dirty, leaves };
  React.useEffect(() => {
    guards.add(ref);
    return () => {
      guards.delete(ref);
    };
  }, []);
}

/** 关闭编辑浮层等面板内动作前确认。 */
export const confirmDiscard = (dirty: boolean) => !dirty || window.confirm("有未保存的修改，确定放弃？");
