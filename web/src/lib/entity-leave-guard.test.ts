import { describe, expect, it, vi } from "vitest";

import {
  anyLeaveDirty,
  beforeUnloadPrompt,
  createBeforeUnloadGuard,
  DEFAULT_LEAVE_MESSAGE,
  leaveGuardCount,
  registerEditTreeGuard,
  shouldBlockNavigation,
  shouldBlockUnsavedLeave,
  type BeforeUnloadEventLike,
  type BeforeUnloadTarget,
} from "./entity-leave-guard";

// #612/C05：编辑树组合守卫——多实例注册、任一 dirty 即拦、按 nextLocation 判定是否离开该树、卸载注销。

describe("entity-leave-guard（#612 组合守卫）", () => {
  it("无注册时不 dirty 且不拦截", () => {
    expect(anyLeaveDirty()).toBe(false);
    expect(shouldBlockNavigation({ pathname: "/offers", search: "" })).toBe(false);
  });

  it("任一注册判定 dirty 即整体 dirty；全部干净时不 dirty", () => {
    const outer = registerEditTreeGuard({ isDirty: () => false, stillEditing: () => true });
    const inner = registerEditTreeGuard({ isDirty: () => true, stillEditing: () => true });
    expect(anyLeaveDirty()).toBe(true);
    expect(leaveGuardCount()).toBeGreaterThanOrEqual(2);
    outer();
    inner();
    expect(anyLeaveDirty()).toBe(false);
  });

  it("注销后不再参与判定（卸载实例的守卫被清理）", () => {
    const unregister = registerEditTreeGuard({ isDirty: () => true, stillEditing: () => true });
    expect(anyLeaveDirty()).toBe(true);
    unregister();
    expect(leaveGuardCount()).toBe(0);
    expect(anyLeaveDirty()).toBe(false);
  });

  it("脏实例在 next 仍留其编辑树时不拦截（父脏开 ?flow 子不提示）", () => {
    const parent = registerEditTreeGuard({
      isDirty: () => true,
      stillEditing: (next) => next.pathname === "/campaigns/1",
    });
    expect(
      shouldBlockNavigation({ pathname: "/campaigns/1", search: "flow=f1" }),
      "pathname 相同（仍父编辑树）不应拦截",
    ).toBe(false);
    expect(shouldBlockNavigation({ pathname: "/offers", search: "" }), "pathname 离开应拦截").toBe(true);
    parent();
  });

  it("脏子在其 flow 参数被移除时拦截；干净子不拦截", () => {
    const child = registerEditTreeGuard({
      isDirty: () => true,
      stillEditing: (next) => next.pathname === "/campaigns/1" && new URLSearchParams(next.search).get("flow") === "f1",
    });
    expect(shouldBlockNavigation({ pathname: "/campaigns/1", search: "" })).toBe(true); // 关闭子 → 拦截
    expect(shouldBlockNavigation({ pathname: "/campaigns/1", search: "flow=f1" })).toBe(false);
    child();
    expect(shouldBlockNavigation({ pathname: "/campaigns/1", search: "" })).toBe(false); // 干净子不拦
  });

  it("组合：脏父 + 干净子共同注册时，离开父才拦截", () => {
    const parent = registerEditTreeGuard({
      isDirty: () => true,
      stillEditing: (next) => next.pathname === "/campaigns/1",
    });
    const child = registerEditTreeGuard({
      isDirty: () => false,
      stillEditing: (next) => next.pathname === "/campaigns/1" && new URLSearchParams(next.search).get("flow") === "f1",
    });
    expect(shouldBlockNavigation({ pathname: "/campaigns/1", search: "flow=f1" })).toBe(false);
    expect(shouldBlockNavigation({ pathname: "/offers", search: "" })).toBe(true);
    parent();
    child();
  });
});

// #1546：共享离开保护 hook 的可测试纯函数面——路由拦截判定 + beforeunload 注册/清理。
describe("useUnsavedChangesGuard 纯函数部分（#1546）", () => {
  it("dirty 且启用时拦截路由导航；干净或显式禁用时不拦截", () => {
    expect(shouldBlockUnsavedLeave({ dirty: true })).toBe(true);
    expect(shouldBlockUnsavedLeave({ dirty: false })).toBe(false);
    expect(shouldBlockUnsavedLeave({ dirty: true, enabled: false })).toBe(false);
  });

  it("beforeunload 提示只在 active 时出现（保存/删除成功 dirty=false 即静默）", () => {
    expect(beforeUnloadPrompt({ active: true })).toBe(DEFAULT_LEAVE_MESSAGE);
    expect(beforeUnloadPrompt({ active: false })).toBeNull();
    expect(beforeUnloadPrompt({ active: true, message: "custom leave message" })).toBe("custom leave message");
  });

  it("createBeforeUnloadGuard 按 active 状态阻止/放行 beforeunload 并清理监听", () => {
    const target = fakeBeforeUnloadTarget();
    const guard = createBeforeUnloadGuard({ target });
    expect(target.listeners.size).toBe(1);

    // 干净表单：不阻止刷新/关标签，也不写 returnValue。
    const clean = fakeEvent();
    target.dispatch(clean);
    expect(clean.preventDefault).not.toHaveBeenCalled();

    guard.setActive(true);
    expect(guard.isActive()).toBe(true);
    const dirty = fakeEvent();
    target.dispatch(dirty);
    expect(dirty.preventDefault).toHaveBeenCalledTimes(1);
    expect(dirty.returnValue).toBe(DEFAULT_LEAVE_MESSAGE);

    // 保存成功 → setActive(false) 后连 beforeunload 也不再提示。
    guard.setActive(false);
    expect(guard.isActive()).toBe(false);
    const saved = fakeEvent();
    target.dispatch(saved);
    expect(saved.preventDefault).not.toHaveBeenCalled();

    // 卸载清理：监听移除后事件不再触达 guard。
    guard.dispose();
    expect(target.listeners.size).toBe(0);
    guard.setActive(true);
    const afterDispose = fakeEvent();
    target.dispatch(afterDispose);
    expect(afterDispose.preventDefault).not.toHaveBeenCalled();
  });

  it("createBeforeUnloadGuard 使用自定义文案，并在无 window 环境安全降级", () => {
    const target = fakeBeforeUnloadTarget();
    const guard = createBeforeUnloadGuard({ target, message: "unsaved draft" });
    guard.setActive(true);
    const event = fakeEvent();
    target.dispatch(event);
    expect(event.returnValue).toBe("unsaved draft");
    guard.dispose();

    // node 单测没有 window：不注入 target 时应为 no-op，不得抛错。
    const noWindow = createBeforeUnloadGuard();
    expect(() => noWindow.setActive(true)).not.toThrow();
    expect(() => noWindow.dispose()).not.toThrow();
  });
});

function fakeEvent() {
  return { preventDefault: vi.fn(), returnValue: "" } as BeforeUnloadEventLike & {
    preventDefault: ReturnType<typeof vi.fn>;
  };
}

function fakeBeforeUnloadTarget() {
  const listeners = new Set<(event: BeforeUnloadEventLike) => void>();
  const target: BeforeUnloadTarget & {
    listeners: typeof listeners;
    dispatch: (event: BeforeUnloadEventLike) => void;
  } = {
    listeners,
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
    dispatch: (event) => {
      for (const listener of listeners) listener(event);
    },
  };
  return target;
}
