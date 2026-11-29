// #539 对象列表分页的共享页数学：页码窗口、服务器 offset 预算、跳页解析。
// 期望值来自独立推演（已知总页数/当前位置下人工数出的页码序列），不是代码自身的重算。
import { describe, expect, it } from "vitest";

import {
  MAX_LIST_OFFSET,
  clampPage,
  clampUrlPage,
  maxOffsetPage,
  pageItems,
  parseJumpPage,
  totalPages,
} from "./pagination";

describe("pageItems (#539 页码窗口)", () => {
  it("renders every page when there are at most 7 pages", () => {
    expect(pageItems(1, 1)).toEqual([1]);
    expect(pageItems(1, 2)).toEqual([1, 2]);
    expect(pageItems(7, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("renders an empty window for zero pages", () => {
    expect(pageItems(1, 0)).toEqual([]);
  });

  it("collapses far edges with ellipses like DataTables/Ant keep-6", () => {
    // 9 页：当前 1 → 前 6 个数字 + … + 末页
    expect(pageItems(1, 9)).toEqual([1, 2, 3, 4, 5, 6, "ellipsis-right", 9]);
    // 当前 5 → 1 … 3 4 5 6 7 … 9
    expect(pageItems(5, 9)).toEqual([1, "ellipsis-left", 3, 4, 5, 6, 7, "ellipsis-right", 9]);
    // 当前 9 → 1 … 4 5 6 7 8 9
    expect(pageItems(9, 9)).toEqual([1, "ellipsis-left", 4, 5, 6, 7, 8, 9]);
  });

  it("keeps a 5-number window stable for middle pages of long lists", () => {
    expect(pageItems(8, 12)).toEqual([1, "ellipsis-left", 6, 7, 8, 9, 10, "ellipsis-right", 12]);
    expect(pageItems(4, 51)).toEqual([1, 2, 3, 4, 5, 6, "ellipsis-right", 51]);
    expect(pageItems(51, 51)).toEqual([1, "ellipsis-left", 46, 47, 48, 49, 50, 51]);
  });
});

describe("offset budget (#539 控件不得生成 API 预算外偏移)", () => {
  it("caps the 0-based page so offset = page * size stays within 0..100000", () => {
    expect(MAX_LIST_OFFSET).toBe(100_000);
    expect(maxOffsetPage(25)).toBe(4000);
    expect(maxOffsetPage(50)).toBe(2000);
    expect(maxOffsetPage(100)).toBe(1000);
    expect(maxOffsetPage(250)).toBe(400);
    expect(maxOffsetPage(500)).toBe(200);
    expect(maxOffsetPage(1000)).toBe(100);
  });

  it("totalPages caps the rendered page count at the budget, not the raw total", () => {
    expect(totalPages(51, 25)).toBe(3);
    expect(totalPages(26, 25)).toBe(2);
    expect(totalPages(0, 25)).toBe(0);
    expect(totalPages(150_000, 25)).toBe(4001); // 6000 原始页 → 预算截断
    expect(totalPages(110_000, 1000)).toBe(101); // 110 原始页 → 预算截断
  });

  it("clampPage bounds a requested 0-based page by both total and budget", () => {
    expect(clampPage(9, 51, 25)).toBe(2);
    expect(clampPage(2, 51, 25)).toBe(2);
    expect(clampPage(-1, 51, 25)).toBe(0);
    expect(clampPage(4001, 150_000, 25)).toBe(4000);
    expect(clampPage(9999, 26, 25)).toBe(1);
    expect(clampPage(0, 0, 25)).toBe(0);
  });

  it("clampUrlPage bounds a URL page by the budget only (total unknown yet)", () => {
    expect(clampUrlPage(99999999, 25)).toBe(4000);
    expect(clampUrlPage(4000, 25)).toBe(4000);
    expect(clampUrlPage(4001, 25)).toBe(4000);
    expect(clampUrlPage(100, 1000)).toBe(100);
    expect(clampUrlPage(101, 1000)).toBe(100);
    expect(clampUrlPage(-3, 25)).toBe(0);
  });
});

describe("parseJumpPage (#539 跳页输入)", () => {
  it("parses a 1-based page and clamps to the known page count", () => {
    expect(parseJumpPage("3", 10)).toBe(3);
    expect(parseJumpPage("10", 10)).toBe(10);
    expect(parseJumpPage("99", 10)).toBe(10);
  });

  it("rejects empty, non-numeric and below-1 input without jumping", () => {
    expect(parseJumpPage("", 10)).toBeNull();
    expect(parseJumpPage("abc", 10)).toBeNull();
    expect(parseJumpPage("0", 10)).toBeNull();
    expect(parseJumpPage("-2", 10)).toBeNull();
    expect(parseJumpPage("3.5", 10)).toBeNull();
    expect(parseJumpPage("1e3", 10)).toBeNull();
    expect(parseJumpPage("  4  ", 10)).toBe(4);
  });

  it("treats a zero-page list as not jumpable", () => {
    expect(parseJumpPage("1", 0)).toBeNull();
    expect(parseJumpPage("1", 1)).toBe(1);
  });
});
