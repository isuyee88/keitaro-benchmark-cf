// comparison.test.ts —— #51 对比区间差值纯函数（除零/null/flat 边界）。
import { describe, it, expect } from "vitest";

import { summaryDeltas, deltaText, type Delta } from "./comparison";
import type { Summary } from "./stats";

const mk = (o: Partial<Summary>): Summary => ({
  since: "",
  clicks: 0,
  uniques: 0,
  conversions: 0,
  rejected: 0,
  cost: 0,
  revenue: 0,
  payout: 0,
  profit: 0,
  roi: 0,
  conversionRate: 0,
  ...o,
});

describe("summaryDeltas", () => {
  it("正常对比：绝对差 + 相对差 + 方向", () => {
    const cur = mk({ clicks: 125, uniques: 100, conversions: 10, cost: 4, revenue: 50, profit: 46, roi: 11.5 });
    const prev = mk({ clicks: 100, uniques: 80, conversions: 5, cost: 5, revenue: 40, profit: 35, roi: 7 });
    const ds = summaryDeltas(cur, prev);
    expect(ds).toHaveLength(7);
    const clicks = ds.find((d) => d.key === "clicks")!;
    expect(clicks.abs).toBe(25);
    expect(clicks.rel).toBeCloseTo(0.25);
    expect(clicks.dir).toBe("up");
    const conv = ds.find((d) => d.key === "conversions")!;
    expect(conv.abs).toBe(5);
    expect(conv.rel).toBe(1);
    expect(conv.dir).toBe("up");
    const cost = ds.find((d) => d.key === "cost")!;
    expect(cost.abs).toBe(-1);
    expect(cost.dir).toBe("down");
  });

  it("全部相等 → dir=flat、rel=0", () => {
    const s = mk({ clicks: 10, revenue: 5, profit: 2, roi: 0.4 });
    const ds = summaryDeltas(s, s);
    for (const d of ds) {
      expect(d.dir).toBe("flat");
      expect(d.rel).toBe(0);
      expect(d.abs).toBe(0);
    }
  });

  it("prev=0 → rel=null（除零边界，不伪造 %）但绝对差保留", () => {
    const cur = mk({ clicks: 10, revenue: 5, profit: 2, roi: 0.4 });
    const prev = mk({});
    const ds = summaryDeltas(cur, prev);
    const clicks = ds.find((d) => d.key === "clicks")!;
    expect(clicks.rel).toBeNull();
    expect(clicks.abs).toBe(10);
    expect(clicks.dir).toBe("up");
    const revenue = ds.find((d) => d.key === "revenue")!;
    expect(revenue.rel).toBeNull();
    expect(revenue.abs).toBe(5);
  });

  it("cur 或 prev 未加载（undefined）→ 空数组", () => {
    expect(summaryDeltas(undefined, mk({}))).toEqual([]);
    expect(summaryDeltas(mk({}), undefined)).toEqual([]);
    expect(summaryDeltas(undefined, undefined)).toEqual([]);
  });
});

describe("deltaText", () => {
  it("up +25% → ▲ 25%", () => {
    const d: Delta = { key: "clicks", abs: 25, rel: 0.25, dir: "up" };
    expect(deltaText(d)).toBe("▲ 25%");
  });

  it("down -25% → ▼ 25%", () => {
    const d: Delta = { key: "clicks", abs: -25, rel: -0.25, dir: "down" };
    expect(deltaText(d)).toBe("▼ 25%");
  });

  it("rel=null → 绝对差带符号（prev=0 边界）", () => {
    const d: Delta = { key: "clicks", abs: 10, rel: null, dir: "up" };
    expect(deltaText(d)).toBe("▲ +10");
    const d2: Delta = { key: "clicks", abs: -3, rel: null, dir: "down" };
    expect(deltaText(d2)).toBe("▼ -3");
  });

  it("flat → 空字符串（卡内无方向文本）", () => {
    const d: Delta = { key: "clicks", abs: 0, rel: 0, dir: "flat" };
    expect(deltaText(d)).toBe("");
  });
});
