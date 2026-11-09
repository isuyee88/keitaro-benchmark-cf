import { describe, expect, it, vi } from "vitest";
import { queryAllClickGroups, queryAllDimensionClicks } from "./report-object";
import { mergeGroupedMetrics } from "./report-metrics";

describe("#140 complete click group collection", () => {
  it("reads every page with stable group ordering and a half-open campaign window", async () => {
    const data = Array.from({ length: 2002 }, (_, i) => ({ blob2: String(i), clicks: 1, uniques: 1, cost: 0.1 }));
    const query = vi.fn().mockImplementation(async ({ query: sql }: { query: string }) => ({
      data: data.slice(Number(sql.match(/OFFSET (\d+)/)?.[1] ?? 0), Number(sql.match(/OFFSET (\d+)/)?.[1] ?? 0) + 2001),
    }));
    const rows = await queryAllClickGroups(
      { query } as any,
      ["offerId"],
      "2026-11-01",
      { campaignId: "c1" },
      "2026-11-03",
    );
    expect(rows).toHaveLength(2002);
    expect(new Set(rows.map((r) => r.values[0])).size).toBe(2002);
    expect(rows[0].values).toEqual(["0"]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0].query).toContain("blob2,");
    expect(query.mock.calls[0][0].query).not.toContain("AS d0");
    expect(query.mock.calls[0][0].query).toContain("ORDER BY clicks DESC, blob2");
    expect(query.mock.calls[0][0].params).toEqual({ since: "2026-11-01", until: "2026-11-03", f_campaignId: "c1" });
  });
  it("collects a single dimension beyond the old 200-row limit", async () => {
    const data = Array.from({ length: 2002 }, (_, i) => ({ blob5: String(i), clicks: 1 }));
    const query = vi.fn().mockImplementation(async ({ query: sql }: { query: string }) => ({
      data: data.slice(Number(sql.match(/OFFSET (\d+)/)?.[1] ?? 0), Number(sql.match(/OFFSET (\d+)/)?.[1] ?? 0) + 2001),
    }));
    const rows = await queryAllDimensionClicks({ query } as any, "sourceId", "2026-11-01", "2026-11-03", "c1");
    expect(rows).toHaveLength(2002);
    expect(rows[0].sourceId).toBe("0");
    expect(query.mock.calls[0][0].query).toContain("blob5,");
    expect(query.mock.calls[0][0].query).not.toContain("AS sourceId");
    expect(query.mock.calls[0][0].query).toContain("GROUP BY blob5");
    expect(query.mock.calls[1][0].query).toContain("OFFSET 2000");
    expect(query.mock.calls[1][0].params).toMatchObject({ campaign: "c1", from: "2026-11-01", until: "2026-11-03" });
  });
  it("fails instead of silently returning a 20000-group partial total", async () => {
    const query = vi.fn().mockResolvedValue({ data: Array.from({ length: 2001 }, () => ({ d0: "o", clicks: 1 })) });
    await expect(queryAllClickGroups({ query } as any, ["offerId"], "2026-11-01")).rejects.toThrow("20000 groups");
    await expect(queryAllDimensionClicks({ query } as any, "offerId", "2026-11-01")).rejects.toThrow("20000 groups");
  });
  it("does not collide group keys containing the old delimiter", () => {
    const rows = [
      { values: ["a\u0001b", "c"], clicks: 1, uniques: 1, cost: 0, bots: 0 },
      { values: ["a", "b\u0001c"], clicks: 1, uniques: 1, cost: 0, bots: 0 },
    ];
    const out = mergeGroupedMetrics(rows, [
      { values: rows[1].values, conversions: 1, sales: 1, revenue: 5, payout: 0 },
    ]);
    expect(out.map((r) => r.sales)).toEqual([0, 1]);
  });
});
