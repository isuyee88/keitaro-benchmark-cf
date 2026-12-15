// entity-leave-guard.ts —— #612/C05 编辑器树统一离开守卫 + #1546 页面级未保存离开保护。
// react-router 只会询问「最后注册」的 useBlocker；Campaign 整页会内嵌完整的 Flow 编辑器
// （独立 EntityEditor 实例），若各实例各自判定，内层实例会覆盖外层的守卫。因此把整个编辑树
// 的脏判定注册为组合谓词，由唯一顶层 blocker（SingleLeaveBlocker）在每次导航时评估：
// 仅当「某实例有未保存变更」且「该导航会让该实例离开其编辑树」时才拦截——打开/切换同页
// ?flow 子编辑器（父实例仍挂载）不算离开，干净子关闭/保存回父不误问。
// 页面级表单（SettingsShell 等）使用文件尾部的 useUnsavedChangesGuard：同一页面只会挂一个
// 页面级表单，所以它独立注册 blocker，不与编辑树实例同页共存。

import { useEffect, useRef } from "react";
import { useBlocker } from "react-router";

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

// ── #1546 共享未保存离开保护（useUnsavedChangesGuard）──────────────────────────
// 设置页等「页面级表单」用这一层：dirty 时同时拦截 SPA 路由导航（React Router blocker +
// 确认弹窗）与浏览器 beforeunload（刷新/关标签）。保存/删除成功后调用方把 dirty 置 false，
// 两个出口立即静默；已弹出的路由确认也会自动收敛。编辑树（EntityEditor）仍用上面的组合
// 守卫，避免两套 blocker 互抢（react-router 只询问最后注册的 blocker）。

/** 默认 beforeunload / 路由确认文案（SettingsShell 等英文文案面）。 */
export const DEFAULT_LEAVE_MESSAGE = "You have unsaved changes. If you leave this page, your changes will be lost.";
export const DEFAULT_LEAVE_TITLE = "Unsaved changes";
export const DEFAULT_LEAVE_CONFIRM_LABEL = "Discard changes";
export const DEFAULT_LEAVE_CANCEL_LABEL = "Keep editing";

/** 纯判定：本次路由导航是否应被未保存变更拦截。 */
export function shouldBlockUnsavedLeave({ dirty, enabled = true }: { dirty: boolean; enabled?: boolean }): boolean {
  return enabled && dirty;
}

/** 纯判定：beforeunload 是否应弹浏览器离开提示（active 时返回文案，否则 null）。 */
export function beforeUnloadPrompt({
  active,
  message = DEFAULT_LEAVE_MESSAGE,
}: {
  active: boolean;
  message?: string;
}): string | null {
  return active ? message : null;
}

/** beforeunload 事件的最小结构（node 单测可注入 fake）。 */
export interface BeforeUnloadEventLike {
  preventDefault: () => void;
  returnValue?: unknown;
}

/** beforeunload 目标的最小结构（window 或测试 fake）。 */
export interface BeforeUnloadTarget {
  addEventListener: (type: "beforeunload", listener: (event: BeforeUnloadEventLike) => void) => void;
  removeEventListener: (type: "beforeunload", listener: (event: BeforeUnloadEventLike) => void) => void;
}

export interface BeforeUnloadGuard {
  /** 同步 dirty 状态：true = 刷新/关标签出现浏览器离开提示。 */
  setActive: (active: boolean) => void;
  isActive: () => boolean;
  /** 卸载时移除监听（幂等）。 */
  dispose: () => void;
}

/**
 * 注册真实 beforeunload 监听并按 active 状态决定是否阻止离开。返回句柄供 React effect 使用；
 * 不传 target 且无 window（node 单测）时安全降级为 no-op。
 */
export function createBeforeUnloadGuard({
  message = DEFAULT_LEAVE_MESSAGE,
  target = typeof window !== "undefined" ? (window as unknown as BeforeUnloadTarget) : null,
}: {
  message?: string;
  target?: BeforeUnloadTarget | null;
} = {}): BeforeUnloadGuard {
  let active = false;
  const handler = (event: BeforeUnloadEventLike) => {
    const prompt = beforeUnloadPrompt({ active, message });
    if (prompt === null) return;
    // 兼容旧浏览器：preventDefault + returnValue 才会触发「离开此页面？」提示。
    event.preventDefault();
    event.returnValue = prompt;
    return prompt;
  };
  target?.addEventListener("beforeunload", handler);
  return {
    setActive(next) {
      active = next;
    },
    isActive: () => active,
    dispose() {
      target?.removeEventListener("beforeunload", handler);
    },
  };
}

export interface UnsavedChangesGuardOptions {
  /** 表单是否有未保存变更；保存/删除成功后由调用方置 false。 */
  dirty: boolean;
  /** false = 两个出口都关闭（只读页/测试）。 */
  enabled?: boolean;
  message?: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

/** ConfirmDialog 可直接展开的受控属性（hook 不依赖 JSX，可在 .ts 内复用）。 */
export interface UnsavedChangesConfirmProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  tone: "danger";
  onConfirm: () => void;
  onCancel: () => void;
}

export interface UnsavedChangesGuardState {
  /** 路由导航被拦截、应显示确认弹窗。 */
  blocked: boolean;
  /** 放弃未保存变更并继续离开。 */
  proceed: () => void;
  /** 留在当前页继续编辑。 */
  reset: () => void;
  confirmProps: UnsavedChangesConfirmProps;
}

/**
 * #1546：页面级未保存离开保护。dirty 时注册 React Router useBlocker（确认弹窗由调用方用
 * `confirmProps` 渲染 ConfirmDialog）与 beforeunload；dirty 转 false（保存成功）后自动清理。
 * 必须在数据路由（createBrowserRouter）内使用，与 EntityEditor 的 SingleLeaveBlocker 不同页。
 */
export function useUnsavedChangesGuard({
  dirty,
  enabled = true,
  message = DEFAULT_LEAVE_MESSAGE,
  title = DEFAULT_LEAVE_TITLE,
  confirmLabel = DEFAULT_LEAVE_CONFIRM_LABEL,
  cancelLabel = DEFAULT_LEAVE_CANCEL_LABEL,
}: UnsavedChangesGuardOptions): UnsavedChangesGuardState {
  const active = shouldBlockUnsavedLeave({ dirty, enabled });
  const blocker = useBlocker(() => active);
  const beforeUnloadRef = useRef<BeforeUnloadGuard | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const guard = createBeforeUnloadGuard({ message });
    beforeUnloadRef.current = guard;
    return () => {
      guard.dispose();
      beforeUnloadRef.current = null;
    };
  }, [enabled, message]);

  useEffect(() => {
    beforeUnloadRef.current?.setActive(active);
  }, [active]);

  // 保存/删除成功（dirty → false）时收敛已弹出的路由确认，避免「已保存却仍被拦」。
  useEffect(() => {
    if (!active && blocker.state === "blocked") blocker.reset();
  }, [active, blocker]);

  return {
    blocked: blocker.state === "blocked",
    proceed: () => {
      if (blocker.state === "blocked") blocker.proceed();
    },
    reset: () => {
      if (blocker.state === "blocked") blocker.reset();
    },
    confirmProps: {
      open: blocker.state === "blocked",
      title,
      message,
      confirmLabel,
      cancelLabel,
      tone: "danger",
      onConfirm: () => {
        if (blocker.state === "blocked") blocker.proceed();
      },
      onCancel: () => {
        if (blocker.state === "blocked") blocker.reset();
      },
    },
  };
}
