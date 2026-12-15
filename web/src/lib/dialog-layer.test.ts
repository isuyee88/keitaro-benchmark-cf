import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { Z_INDEX, closeIntent, dropdownZIndex, layerZIndex, popupZIndex, pushLayer, topLayer } from "./dialog-layer";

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

describe("#1545 z-index 语义 token 与层级顺序", () => {
  const css = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");
  const cssToken = (name: string) => {
    const match = new RegExp(`${name}:\\s*(\\d+);`).exec(css);
    return match ? Number(match[1]) : undefined;
  };

  it("styles.css 声明 --z-* token，且与 Z_INDEX 单一真源等值", () => {
    expect(cssToken("--z-dropdown")).toBe(Z_INDEX.dropdown);
    expect(cssToken("--z-popover")).toBe(Z_INDEX.popover);
    expect(cssToken("--z-modal")).toBe(Z_INDEX.modal);
    expect(cssToken("--z-modal-popover")).toBe(Z_INDEX.modalPopover);
    expect(cssToken("--z-toast")).toBe(Z_INDEX.toast);
  });

  it("语义顺序：dropdown < popover < modal < modal-popover < toast", () => {
    expect(Z_INDEX.dropdown).toBeLessThan(Z_INDEX.popover);
    expect(Z_INDEX.popover).toBeLessThan(Z_INDEX.modal);
    expect(Z_INDEX.modal).toBeLessThan(Z_INDEX.modalPopover);
    expect(Z_INDEX.modalPopover).toBeLessThan(Z_INDEX.toast);
  });

  it("Modal/Actor 深度沿用 310/320…，且 Modal 内浮层始终压在所在 Modal 之上", () => {
    expect(layerZIndex(1)).toBe(310);
    expect(layerZIndex(2)).toBe(320);
    expect(popupZIndex(0)).toBe(Z_INDEX.popover);
    expect(dropdownZIndex(0)).toBe(Z_INDEX.dropdown);
    for (const depth of [1, 2, 3]) {
      expect(popupZIndex(depth)).toBeGreaterThan(layerZIndex(depth));
      expect(dropdownZIndex(depth)).toBeGreaterThan(layerZIndex(depth));
    }
    // 嵌套越深浮层越高，保证内层 Popover 不被外层 Modal 遮住。
    expect(popupZIndex(2)).toBeGreaterThan(popupZIndex(1));
  });
});

describe("#1545 浮层关闭守卫（F-MODAL-08）", () => {
  it("mutation/保存进行中：Esc/X/遮罩的关闭意图一律忽略（不能关掉进行中的浮层）", () => {
    expect(closeIntent(true)).toBe("ignore");
    expect(closeIntent(true, false)).toBe("ignore");
    expect(closeIntent(true, true)).toBe("ignore");
  });

  it("草稿未保存：要求确认；无草稿或已干净：直接关闭", () => {
    expect(closeIntent(false, true)).toBe("confirm");
    expect(closeIntent(false, false)).toBe("close");
    expect(closeIntent(false)).toBe("close");
  });
});
