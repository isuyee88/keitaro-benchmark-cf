// tab-navigation.test.ts —— #1547：自定义 Tab 的方向键 / Home / End 索引计算。
import { describe, expect, it } from "vitest";

import { nextTabIndex } from "./tab-navigation";

describe("nextTabIndex", () => {
  it("moves right and wraps around", () => {
    expect(nextTabIndex("ArrowRight", 0, 3)).toBe(1);
    expect(nextTabIndex("ArrowRight", 2, 3)).toBe(0);
  });

  it("moves left and wraps around", () => {
    expect(nextTabIndex("ArrowLeft", 2, 3)).toBe(1);
    expect(nextTabIndex("ArrowLeft", 0, 3)).toBe(2);
  });

  it("supports Home and End", () => {
    expect(nextTabIndex("Home", 2, 3)).toBe(0);
    expect(nextTabIndex("End", 0, 3)).toBe(2);
  });

  it("ignores unrelated keys and degenerate lists", () => {
    expect(nextTabIndex("Enter", 1, 3)).toBeNull();
    expect(nextTabIndex("ArrowRight", 0, 0)).toBeNull();
    expect(nextTabIndex("ArrowRight", 5, 3)).toBeNull();
  });
});
