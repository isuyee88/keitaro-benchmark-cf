import { afterEach, describe, expect, it, vi } from "vitest";
import { loadEligiblePairedRows } from "./paired-candidate-eligibility";
import { pairedRows, pairedVisitorBinding } from "./paired-visitor-binding";
import { toFlowConfig } from "./flow-config";
import { createTestD1 } from "./testing/sqlite-d1";
import type { VisitorPairedRow } from "./visitor-binding";

afterEach(() => vi.restoreAllMocks());

describe("current paired candidate metadata", () => {
  it("preserves original order, weights, empty content and Offer-only tuples in one primary metadata batch", async () => {
    const db = await createTestD1();
    try {
      db.raw.exec(
        "INSERT INTO landings(id,name,html,state,archived_at) VALUES" +
          "(1,'Empty HTML','','active',NULL),(2,'Null HTML',NULL,'active',NULL)," +
          "(3,'Archived state','','archived',NULL),(4,'Archived date','','active','2026-11-13');" +
          "INSERT INTO offers(id,name,url,status,archived_at) VALUES" +
          "(11,'Empty original URL','','active',NULL),(12,'Healthy','https://example.com','active',NULL)," +
          "(13,'Paused','https://example.com/paused','paused',NULL)," +
          "(14,'Archived state','https://example.com/archived','archived',NULL);",
      );
      const rows: readonly VisitorPairedRow[] = Object.freeze(
        [
          { landingId: "1", offerId: "11", weight: 3 },
          { landingId: "2", offerId: "12", weight: 1 },
          { landingId: "", offerId: "12", weight: 5 },
          { landingId: "3", offerId: "12", weight: 1 },
          { landingId: "4", offerId: "12", weight: 1 },
          { landingId: "999", offerId: "12", weight: 1 },
          { landingId: "1", offerId: "13", weight: 1 },
          { landingId: "1", offerId: "14", weight: 1 },
          { landingId: "1", offerId: "999", weight: 1 },
          { landingId: "1", offerId: "", weight: 1 },
        ].map((row) => Object.freeze(row)),
      );
      const before = JSON.stringify(rows);
      const session = { prepare: vi.fn(db.prepare.bind(db)), batch: vi.fn(db.batch.bind(db)) };
      const database = { withSession: vi.fn(() => session) } as unknown as D1Database;
      const eligible = await loadEligiblePairedRows(database, rows);
      expect(eligible).toEqual(rows.slice(0, 3));
      expect(eligible[0]).toBe(rows[0]);
      expect(JSON.stringify(rows)).toBe(before);
      expect(database.withSession).toHaveBeenCalledExactlyOnceWith("first-unconstrained");
      expect(session.batch).toHaveBeenCalledOnce();
      expect(session.batch.mock.calls[0][0]).toHaveLength(2);
      expect(session.prepare).toHaveBeenCalledTimes(2);
      expect(session.prepare.mock.calls.every(([sql]) => /^SELECT id FROM /.test(String(sql)))).toBe(true);
    } finally {
      db.close();
    }
  });

  it("retains the original all-zero fallback but never rebuilds it after all positive tuples are excluded", async () => {
    const db = await createTestD1();
    try {
      db.raw.exec("INSERT INTO offers(id,name,url) VALUES(1,'Fallback','https://example.com');");
      const flow = toFlowConfig({ id: "2", campaign_id: "3", offer_id: "1" });
      const zeroRows = { ...flow, rows: [{ landingId: "missing", offerId: "missing", weight: 0, position: 0 }] };
      expect(await loadEligiblePairedRows(db, pairedRows(zeroRows, ""))).toEqual([
        { landingId: "", offerId: "1", weight: 1 },
      ]);
      const positiveRows = { ...flow, rows: [{ landingId: "missing", offerId: "missing", weight: 1, position: 0 }] };
      const eligible = await loadEligiblePairedRows(db, pairedRows(positiveRows, ""));
      expect(eligible).toEqual([]);
      const stub = { selectVisitorBundle: vi.fn() };
      await expect(
        pairedVisitorBinding(
          stub,
          {
            visitorKey: "a".repeat(64),
            generation: "test",
            flowId: "2",
            policy: "slo",
            ttlSeconds: 60,
            privacy: true,
            trackingCookies: true,
          },
          positiveRows,
          "1",
          0,
          eligible,
        ),
      ).rejects.toThrow("No eligible paired targets");
      expect(stub.selectVisitorBundle).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });

  it.each(
    [
      undefined,
      [],
      [{ success: true, results: [] }],
      [
        { success: true, results: [] },
        { success: false, results: [] },
      ],
      [{ success: true, results: [] }, { success: true }],
      [null, { success: true, results: [] }],
    ].map((result) => ({ result })),
  )(
    "rejects incomplete or failed metadata responses rather than treating them as no candidates (%#)",
    async ({ result }) => {
      const db = await createTestD1();
      try {
        vi.spyOn(db, "batch").mockResolvedValue(result);
        await expect(loadEligiblePairedRows(db, [{ landingId: "1", offerId: "2", weight: 1 }])).rejects.toThrow(
          "Live paired target storage unavailable",
        );
      } finally {
        db.close();
      }
    },
  );

  it("propagates a rejected metadata batch as storage failure", async () => {
    const db = await createTestD1();
    try {
      vi.spyOn(db, "batch").mockRejectedValue(new Error("D1 unavailable"));
      await expect(loadEligiblePairedRows(db, [{ landingId: "1", offerId: "2", weight: 1 }])).rejects.toThrow(
        "D1 unavailable",
      );
    } finally {
      db.close();
    }
  });
});
