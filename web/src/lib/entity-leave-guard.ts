// entity-leave-guard.ts —— #612/C05 编辑器树统一离开守卫。
// react-router 只会询问「最后注册」的 useBlocker；Campaign 整页会内嵌完整的 Flow 编辑器
// （独立 EntityEditor 实例），若各实例各自判定，内层实例会覆盖外层的守卫。因此把整个编辑树
// 的脏判定注册为组合谓词，由唯一顶层 blocker（SingleLeaveBlocker）在每次导航时评估：
// 仅当「某实例有未保存变更」且「该导航会让该实例离开其编辑树」时才拦截——打开/切换同页
// ?flow 子编辑器（父实例仍挂载）不算离开，干净子关闭/保存回父不误问。

export interface EditTreeGuard {
  /** 该实例是否有未保存变更（form 或 Flow rows/pools/monitoring 草稿）。 */
  isDirty(): boolean;
  /** next 导航后该实例是否仍保持编辑（true = 仍在树内，不因它触发离开提示）。 */
  stillEditing(next: { pathname: string; search: string }): boolean;
}

const guards = new Set<EditTreeGuard>();

/** 注册一个编辑树守卫；返回注销函数。实例挂载时注册、卸载时注销。 */
export function registerEditTreeGuard(guard: EditTreeGuard): () => void {
  guards.add(guard);
  return () => {
    guards.delete(guard);
  };
}

/** 编辑树任一实例有未保存变更（不区分导航目标；测试与组合断言用）。 */
export function anyLeaveDirty(): boolean {
  for (const guard of guards) {
    if (guard.isDirty()) return true;
  }
  return false;
}

/** blocker shouldBlock：任一 dirty 实例在给定导航下会离开其编辑树 → 拦截。 */
export function shouldBlockNavigation(next: { pathname: string; search: string }): boolean {
  for (const guard of guards) {
    if (guard.isDirty() && !guard.stillEditing(next)) return true;
  }
  return false;
}

/** 供测试断言既有注册已被清理。 */
export function leaveGuardCount(): number {
  return guards.size;
}
