import { describe, expect, it } from "vitest";
import { queryD7ZeroPersisted } from "./cache-hitrate-query";

function anSql(rows: unknown[]): {
  query: (q: { query: string; params: Record<string, unknown> }) => Promise<unknown>;
} {
  return { query: async () => rows };
}

describe("queryD7ZeroPersisted (#1091-AE)", () => {
  it("aggregates absent/valueZero/cfgMemo/capMemo from CACHE_AE __d7zero namespace", async () => {
    const env = {
      ENVIRONMENT: "test",
      ANALYTICS_SQL: anSql([{ total: 12, absent: 9, cfgMemo: 8, capMemo: 8 }]),
    } as never;
    const r = await queryD7ZeroPersisted(env, 3600_000, Date.parse("2026-12-08T00:00:00Z"));
    expect(r).toMatchObject({ total: 12, absent: 9, valueZero: 3, cfgMemo: 8, capMemo: 8, windowMs: 3600_000 });
  });
  it("returns null when ANALYTICS_SQL binding is missing", async () => {
    expect(await queryD7ZeroPersisted({ ENVIRONMENT: "test" } as never, 3600_000)).toBeNull();
  });
  it("returns null when the query throws (timeout/unavailable)", async () => {
    const env = {
      ENVIRONMENT: "test",
      ANALYTICS_SQL: {
        query: async () => {
          throw new Error("boom");
        },
      },
    } as never;
    expect(await queryD7ZeroPersisted(env, 3600_000)).toBeNull();
  });
});
