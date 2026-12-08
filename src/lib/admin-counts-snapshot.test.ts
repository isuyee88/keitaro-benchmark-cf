import { describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  ENTITY_COUNTS_SNAPSHOT_KEY,
  parseEntityCountsSnapshot,
  readEntityCountsSnapshot,
  refreshEntityCountsSnapshot,
} from "./admin-counts-snapshot";

describe("admin-counts-snapshot & #974 EXPLAIN QUERY PLAN", () => {
  it("writes entity_counts_snapshot to app_meta and reads without running 7x COUNT(*)", async () => {
    const db = await createTestD1();
    const nowISO = "2026-12-08T03:00:00.000Z";
    const snap = await refreshEntityCountsSnapshot(db, nowISO);
    expect(snap).not.toBeNull();
    expect(snap?.asOf).toBe(nowISO);

    const row = (await db
      .prepare("SELECT value FROM app_meta WHERE key = ?")
      .bind(ENTITY_COUNTS_SNAPSHOT_KEY)
      .first()) as { value: string } | null;
    expect(parseEntityCountsSnapshot(row?.value)).toEqual(snap);

    const readBack = await readEntityCountsSnapshot(db);
    expect(readBack).toEqual(snap);
  });

  it("uses covering/prefix indexes (no SCAN) on group reference count & retention date range", async () => {
    const db = await createTestD1();
    const tables = ["campaigns", "offers", "landings", "sources", "networks", "domains"];
    for (const t of tables) {
      const plan = (await db
        .prepare(`EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM ${t} WHERE group_name = ? AND archived_at IS NULL`)
        .bind("g1")
        .all()) as { results: Array<{ detail: string }> };
      const details = plan.results.map((r) => r.detail).join(" | ");
      expect(details).toMatch(/USING (COVERING )?INDEX/i);
      expect(details).not.toMatch(/\bSCAN\b/i);
    }

    const flowsPlan = (await db
      .prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM flows WHERE archived_at IS NULL")
      .all()) as { results: Array<{ detail: string }> };
    expect(flowsPlan.results.map((r) => r.detail).join(" | ")).toMatch(/USING (COVERING )?INDEX/i);

    const adminPlan = (await db
      .prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) AS expired FROM admin_logs WHERE created_at < ?")
      .bind("2026-01-01T00:00:00.000Z")
      .all()) as { results: Array<{ detail: string }> };
    expect(adminPlan.results.map((r) => r.detail).join(" | ")).toMatch(/USING (COVERING )?INDEX/i);
  });
});
