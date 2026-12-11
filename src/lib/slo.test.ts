// lib/slo.test.ts —— #1196 构造指标值 → SLO 判定（纯函数，无 IO）。
import { describe, it, expect } from "vitest";

import { evaluateSlo } from "./slo";

describe("#1196 evaluateSlo 纯判定", () => {
  it("upper（P95 延迟）：current < target → ok；current > target → breached", () => {
    const ok = evaluateSlo({
      id: "click_p95_ms",
      label: "302 P95",
      unit: "ms",
      current: 150,
      target: 200,
      direction: "upper",
    });
    expect(ok.status).toBe("ok");
    expect(ok.ok).toBe(true);
    expect(ok.breached).toBe(false);
    expect(ok.errorBudget.balance).toBeCloseTo((200 - 150) / 200);

    const breached = evaluateSlo({
      id: "click_p95_ms",
      label: "302 P95",
      unit: "ms",
      current: 403,
      target: 200,
      direction: "upper",
    });
    expect(breached.status).toBe("breached");
    expect(breached.breached).toBe(true);
    expect(breached.ok).toBe(false);
    // 超支 → 余额为负
    expect(breached.errorBudget.balance).toBeLessThan(0);
  });

  it("upper 临界：current === target → ok（边界含等号）", () => {
    const r = evaluateSlo({
      id: "rollup_freshness_ms",
      label: "Rollup age",
      unit: "ms",
      current: 10_800_000,
      target: 10_800_000,
      direction: "upper",
    });
    expect(r.status).toBe("ok");
    expect(r.errorBudget.balance).toBe(0);
  });

  it("lower（命中率 %）：current >= target → ok；低于 → breached", () => {
    const ok = evaluateSlo({
      id: "cache_hit_pct",
      label: "Cache hit",
      unit: "%",
      current: 99.7,
      target: 99.5,
      direction: "lower",
    });
    expect(ok.status).toBe("ok");
    expect(ok.breached).toBe(false);
    // 余量 = (0.5 - 0.3)/0.5 = 0.4
    expect(ok.errorBudget.balance).toBeCloseTo(0.4);

    const breached = evaluateSlo({
      id: "cache_hit_pct",
      label: "Cache hit",
      unit: "%",
      current: 99.0,
      target: 99.5,
      direction: "lower",
    });
    expect(breached.status).toBe("breached");
    expect(breached.breached).toBe(true);
    expect(breached.errorBudget.balance).toBeCloseTo((0.5 - 1.0) / 0.5);
  });

  it("无数据 current=null → no-data：不算 ok、不算 breached", () => {
    const r = evaluateSlo({
      id: "click_p95_ms",
      label: "302 P95",
      unit: "ms",
      current: null,
      target: 200,
      direction: "upper",
    });
    expect(r.status).toBe("no-data");
    expect(r.ok).toBe(false);
    expect(r.breached).toBe(false);
    expect(r.errorBudget.balance).toBeNull();
  });

  it("保留小数 threshold：99.5 不被取整为 100", () => {
    const r = evaluateSlo({
      id: "cache_hit_pct",
      label: "Cache hit",
      unit: "%",
      current: 99.5,
      target: 99.5,
      direction: "lower",
    });
    expect(r.status).toBe("ok");
    expect(r.target).toBe(99.5);
  });
});
