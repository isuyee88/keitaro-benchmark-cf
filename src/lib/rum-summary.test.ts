// lib/rum-summary.test.ts —— 纯聚合函数（AE 行 → 分位摘要 + 达标率）与查询函数。
import { describe, expect, it, vi } from "vitest";

import {
  defaultWindowHours,
  nearestRankQuantile,
  queryRumSummary,
  RUM_SUMMARY_DEFAULT_HOURS,
  summarizeRumMetrics,
  summarizeRumPaths,
  type RumRow,
} from "./rum-summary";

describe("summarizeRumMetrics（AE 原始行 → 每 metric 摘要）", () => {
  it("LCP：n/均值/p75/p90/p95 + ≤2500ms 达标率", () => {
    const rows: RumRow[] = [
      { metric: "LCP", value: 1000 },
      { metric: "LCP", value: 1500 },
      { metric: "LCP", value: 2600 },
      { metric: "LCP", value: 3000 },
      { metric: "LCP", value: 2000 },
    ];
    const out = summarizeRumMetrics(rows);
    expect(out).toHaveLength(1);
    const lcp = out[0];
    expect(lcp.metric).toBe("LCP");
    expect(lcp.n).toBe(5);
    expect(lcp.mean).toBe(2020);
    // nearest-rank：sorted=[1000,1500,2000,2600,3000]
    expect(lcp.p75).toBe(2600);
    expect(lcp.p90).toBe(3000);
    expect(lcp.p95).toBe(3000);
    expect(lcp.good).toBe(3); // 1000/1500/2000 < 2500
    expect(lcp.goodRatio).toBe(0.6);
  });

  it("CLS：无量纲阈值 ≤0.1", () => {
    const rows: RumRow[] = [
      { metric: "CLS", value: 0.02 },
      { metric: "CLS", value: 0.05 },
      { metric: "CLS", value: 0.15 },
      { metric: "CLS", value: 0.3 },
    ];
    const out = summarizeRumMetrics(rows);
    expect(out[0].metric).toBe("CLS");
    expect(out[0].good).toBe(2);
    expect(out[0].goodRatio).toBe(0.5);
  });

  it("FCP/TTFB 的 good/goodRatio 为 null（仅 CWV 计算达标率）", () => {
    const rows: RumRow[] = [
      { metric: "FCP", value: 500 },
      { metric: "TTFB", value: 100 },
    ];
    const out = summarizeRumMetrics(rows);
    const byId = new Map(out.map((m) => [m.metric, m]));
    expect(byId.get("FCP")?.good).toBeNull();
    expect(byId.get("FCP")?.goodRatio).toBeNull();
    expect(byId.get("TTFB")?.good).toBeNull();
    expect(byId.get("TTFB")?.goodRatio).toBeNull();
    expect(byId.get("FCP")?.n).toBe(1);
  });

  it.each([
    ["LCP", 2499, 2500, 2501],
    ["INP", 199, 200, 201],
    ["CLS", 0.099, 0.1, 0.101],
  ] as const)("%s 的指标和路径摘要都计入等于 CWV 阈值的样本", (metric, below, threshold, above) => {
    const rows = [below, threshold, above].map((value) => ({ metric, value, path: "/campaigns" }));
    expect(summarizeRumMetrics(rows)[0]).toMatchObject({ n: 3, good: 2, goodRatio: 0.6667 });
    expect(summarizeRumPaths(rows, metric)[0]).toMatchObject({ n: 3, good: 2, goodRatio: 0.6667 });
  });

  it("按 RUM_METRIC_NAMES 固定顺序输出，缺数据的 metric 省略", () => {
    const rows: RumRow[] = [{ metric: "INP", value: 90 }];
    const out = summarizeRumMetrics(rows);
    expect(out.map((m) => m.metric)).toEqual(["INP"]);
  });

  it("丢弃未知 metric 与非法值（负数/NaN），不污染摘要", () => {
    const rows: RumRow[] = [
      { metric: "UNKNOWN", value: 9999 },
      { metric: "LCP", value: -5 },
      { metric: "LCP", value: Number.NaN },
      { metric: "LCP", value: 1000 },
    ];
    const out = summarizeRumMetrics(rows);
    expect(out).toHaveLength(1);
    expect(out[0].n).toBe(1);
    expect(out[0].mean).toBe(1000);
  });

  it("空输入 → 空数组", () => {
    expect(summarizeRumMetrics([])).toEqual([]);
  });
});

describe("nearestRankQuantile / defaultWindowHours", () => {
  it("nearest-rank 与 click-latency-report 口径一致", () => {
    expect(nearestRankQuantile([], 0.9)).toBeNull();
    expect(nearestRankQuantile([5], 0.9)).toBe(5);
    expect(nearestRankQuantile([1, 2, 3, 4], 0.5)).toBe(2); // ceil(2)-1=1
    expect(nearestRankQuantile([1, 2, 3, 4], 1)).toBe(4);
  });

  it("defaultWindowHours 非法/缺失回落默认，合法取整", () => {
    expect(defaultWindowHours(undefined)).toBe(RUM_SUMMARY_DEFAULT_HOURS);
    expect(defaultWindowHours("abc")).toBe(RUM_SUMMARY_DEFAULT_HOURS);
    expect(defaultWindowHours("0")).toBe(RUM_SUMMARY_DEFAULT_HOURS);
    expect(defaultWindowHours("9999")).toBe(RUM_SUMMARY_DEFAULT_HOURS);
    expect(defaultWindowHours("168")).toBe(168);
  });
});

describe("summarizeRumPaths（按 path 分组 top N，限单 metric）", () => {
  it("按 LCP 样本量降序取前 N；匿名归 __anon", () => {
    const rows: RumRow[] = [
      { metric: "LCP", value: 1000, path: "/" },
      { metric: "LCP", value: 2600, path: "/" },
      { metric: "LCP", value: 900, path: "/login" },
      { metric: "LCP", value: 2000, path: "/login" },
      { metric: "LCP", value: 1500, path: "/login" },
      { metric: "LCP", value: 500 }, // path 缺失 → __anon
      { metric: "INP", value: 50, path: "/" }, // 非 LCP 不计入
    ];
    const out = summarizeRumPaths(rows, "LCP", 2);
    expect(out.map((p) => p.path)).toEqual(["/login", "/"]);
    expect(out[0].n).toBe(3);
    expect(out[0].good).toBe(3); // 900/2000/1500 均 < 2500
    expect(out[1].good).toBe(1); // 1000 < 2500
  });
});

describe("queryRumSummary（只读 AE 查询 + 降级）", () => {
  it("绑定缺失 → null", async () => {
    const env = { ENVIRONMENT: "production" } as any;
    expect(await queryRumSummary(env)).toBeNull();
  });

  it("查询成功 → 聚合摘要 + 窗口/数据集", async () => {
    const query = vi.fn(async () => ({
      data: [
        { metric: "LCP", value: 1000, path: "/" },
        { metric: "LCP", value: 2600, path: "/" },
        { metric: "INP", value: 90, path: "/login" },
      ],
    }));
    const env = { ENVIRONMENT: "production", ANALYTICS_SQL: { query }, RUM_SUMMARY_WINDOW_HOURS: "48" } as any;
    const out = await queryRumSummary(env, { now: Date.parse("2026-12-11T00:00:00Z") });
    expect(out).not.toBeNull();
    expect(out!.windowMs).toBe(48 * 3600_000);
    expect(out!.dataset).toBe("keitaro_rum_events");
    expect(out!.metrics.map((m) => m.metric)).toEqual(["LCP", "INP"]);
    expect(out!.metrics[0].goodRatio).toBe(0.5);
    const [q] =
      (query.mock.calls[0] as unknown as [{ query: string; params: Record<string, string> }] | undefined) ?? [];
    expect(q?.query).toContain("keitaro_rum_events");
    expect(q?.params.since).toBe("2026-12-09T00:00:00.000Z");
  });

  it("查询投影与写入字段一致，先按 AE 时间降序再截取最近样本", async () => {
    const query = vi.fn().mockResolvedValue({ data: [{ metric: "LCP", value: 2500, path: "/campaigns" }] });
    const env = { ENVIRONMENT: "production", ANALYTICS_SQL: { query } } as any;
    const result = await queryRumSummary(env, { limit: 1 });

    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        query: [
          "SELECT blob3 AS metric, double2 AS value, blob2 AS path, timestamp",
          'FROM events.analyticsEngine."keitaro_rum_events"',
          "WHERE index1 = '__rum' AND blob3 IN ('LCP','INP','CLS','FCP','TTFB')",
          "  AND timestamp >= $since AND timestamp < $until",
          "  AND double2 >= 0",
          "ORDER BY timestamp DESC",
          "LIMIT 1",
        ].join("\n"),
      }),
    );
    expect(result).toMatchObject({ sampled: true, fetchedRows: 1 });
  });

  it("查询失败/超时 → null（调用方降级，不当作空数据）", async () => {
    const query = vi.fn().mockRejectedValue(new Error("ae down"));
    const env = { ENVIRONMENT: "preview", ANALYTICS_SQL: { query } } as any;
    expect(await queryRumSummary(env)).toBeNull();
    expect(query).toHaveBeenCalled();
  });

  it("preview 环境指向 preview 数据集", async () => {
    const query = vi.fn(async () => ({ data: [] }));
    const env = { ENVIRONMENT: "preview", ANALYTICS_SQL: { query } } as any;
    await queryRumSummary(env);
    const [q] = (query.mock.calls[0] as unknown as [{ query: string }] | undefined) ?? [];
    expect(q?.query).toContain("keitaro_rum_events_preview");
  });
});
