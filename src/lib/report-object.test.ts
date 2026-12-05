import { describe, expect, it, vi } from "vitest";
import { queryAllClickGroups, queryAllDimensionClicks, readWorkbenchMembers } from "./report-object";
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
    expect(query.mock.calls[0][0].query).toContain("GROUP BY blob2");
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

describe("#46-C20 readWorkbenchMembers bounded D1 batch", () => {
  function membershipDb() {
    const prepare = vi.fn((sql: string) => ({
      sql,
      params: [] as unknown[],
      bind: (...params: unknown[]) => ({ sql, params }),
    }));
    const batch = vi.fn(async (stmts: Array<{ sql: string; params: unknown[] }>) =>
      stmts.map((statement) => {
        const chunk = JSON.parse(String(statement.params[statement.params.length - 1])) as string[];
        return { results: chunk.map((id) => ({ id, legacy_id: null })) };
      }),
    );
    return { db: { prepare, batch } as any, batch };
  }

  it("5000+ active candidates: every statement ≤99, 20-per-call bounded batch, all results merged", async () => {
    const candidates = Array.from({ length: 5001 }, (_, i) => String(i + 1));
    const { db, batch } = membershipDb();
    const out = await readWorkbenchMembers(db, "campaigns", {}, candidates);
    expect(out.size).toBe(5001); // 无截断，全部合并
    expect(out.get("5001")).toBe("5001");
    // ceil(5001/99)=51 条语句 → 20/20/11 共 3 次 batch RPC（不是 51 次串行 .all()）
    expect(batch).toHaveBeenCalledTimes(3);
    for (const [stmts] of batch.mock.calls) {
      expect(stmts.length).toBeLessThanOrEqual(20);
      for (const statement of stmts as Array<{ sql: string; params: unknown[] }>) {
        expect(statement.sql).toContain("json_each");
        const chunk = JSON.parse(String(statement.params[statement.params.length - 1])) as unknown[];
        expect(chunk.length).toBeGreaterThan(0);
        expect(chunk.length).toBeLessThanOrEqual(99);
      }
    }
  });

  it("conversion-only large candidate set: bounded batches + merged result", async () => {
    const candidates = Array.from({ length: 2021 }, (_, i) => String(i + 1));
    const { db, batch } = membershipDb();
    const out = await readWorkbenchMembers(db, "offers", {}, candidates);
    expect(out.size).toBe(2021);
    // ceil(2021/99)=21 条 → 20+1 共 2 次 batch RPC
    expect(batch).toHaveBeenCalledTimes(2);
  });

  it("empty candidate list performs no D1 calls", async () => {
    const { db, batch } = membershipDb();
    await expect(readWorkbenchMembers(db, "landings", {}, [])).resolves.toEqual(new Map<string, string>());
    expect(batch).not.toHaveBeenCalled();
  });
});
