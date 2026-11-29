import { describe, expect, it } from "vitest";

import { anyLeaveDirty, leaveGuardCount, registerEditTreeGuard, shouldBlockNavigation } from "./entity-leave-guard";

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
