import { describe, expect, it } from "vitest";

import { pushLayer, topLayer } from "./dialog-layer";

/** 用最小结构体替代 hook 内部的 Layer：单测只锁定「谁有权消费 Escape」的栈序规则。 */
type TestLayer = { depth: number; element: object | null };
const dialog = (depth: number): TestLayer => ({ depth, element: {} });
const popup = (depth: number): TestLayer => ({ depth, element: null });

describe("dialog-layer 弹层栈（Escape 归属）", () => {
  it("空栈没有上层，Escape 归页面自身处理", () => {
    expect(topLayer([])).toBeUndefined();
  });

  it("下拉展开后压在整页编辑器之上，编辑器不得抢 Escape", () => {
    const editor = dialog(1);
    const dropdown = popup(2);
    const stack = pushLayer(pushLayer([], editor), dropdown);
    expect(topLayer(stack)).toBe(dropdown);
  });

  it("在弹层之上再打开更高层 dialog 时，Escape 归新 dialog 而不是下拉", () => {
    const editor = dialog(1);
    const dropdown = popup(2);
    const nested = dialog(3);
    const stack = pushLayer(pushLayer(pushLayer([], editor), dropdown), nested);
    expect(topLayer(stack)).toBe(nested);
  });

  it("同 depth 时后注册的层在上（后打开的浮层先消费 Escape，关闭后回退到先开的）", () => {
    const first = popup(2);
    const second = dialog(2);
    const stack = pushLayer(pushLayer([], first), second);
    expect(topLayer(stack)).toBe(second);
    expect(topLayer(stack.filter((layer) => layer !== second))).toBe(first);
  });

  it("下层关闭不影响上层：移除编辑器层后下拉仍独占 Escape", () => {
    const editor = dialog(1);
    const dropdown = popup(2);
    const stack = pushLayer(pushLayer([], editor), dropdown);
    expect(topLayer(stack.filter((layer) => layer !== editor))).toBe(dropdown);
  });

  it("压栈是纯操作，不修改调用方已有的栈", () => {
    const stack = pushLayer([], dialog(1));
    const next = pushLayer(stack, popup(2));
    expect(stack).toHaveLength(1);
    expect(next).toHaveLength(2);
  });
});
