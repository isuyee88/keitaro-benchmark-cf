import { afterEach, describe, expect, it } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";
import { deleteSavedReport, listSavedReports, MAX_SAVED_REPORTS, saveSavedReport } from "./saved-reports";

describe("saved-reports persistence (#492)", () => {
  let db: Awaited<ReturnType<typeof createTestD1>> | null = null;

  afterEach(async () => {
    await db?.close();
    db = null;
  });

  it("creates, lists, overwrites by name, and deletes saved report presets", async () => {
    db = await createTestD1();
    expect(await listSavedReports(db)).toEqual([]);

    const first = await saveSavedReport(db, {
      name: "Top Campaigns",
      dims: ["campaign_id"],
      filters: { country: "US" },
      range: "7d",
      since: null,
      until: null,
      timeBasis: "conversion",
      columns: ["clicks", "revenue"],
    });
    expect(first.reports).toHaveLength(1);
    expect(first.report.name).toBe("Top Campaigns");

    const updated = await saveSavedReport(db, {
      name: "top campaigns",
      dims: ["campaign_id", "country"],
      filters: {},
      range: "24h",
      since: null,
      until: null,
      timeBasis: "click",
    });
    expect(updated.reports).toHaveLength(1);
    expect(updated.report.id).toBe(first.report.id);
    expect(updated.report.dims).toEqual(["campaign_id", "country"]);

    const removed = await deleteSavedReport(db, first.report.id);
    expect(removed.deleted).toBe(true);
    expect(removed.reports).toEqual([]);
    expect((await deleteSavedReport(db, "missing")).deleted).toBe(false);
  });

  it("enforces MAX_SAVED_REPORTS cap", async () => {
    db = await createTestD1();
    for (let i = 0; i < MAX_SAVED_REPORTS; i += 1) {
      await saveSavedReport(db, {
        name: `Preset ${i}`,
        dims: ["campaign_id"],
        filters: {},
        range: "24h",
        since: null,
        until: null,
        timeBasis: "conversion",
      });
    }
    await expect(
      saveSavedReport(db, {
        name: "Overflow",
        dims: ["campaign_id"],
        filters: {},
        range: "24h",
        since: null,
        until: null,
        timeBasis: "conversion",
      }),
    ).rejects.toThrow(/limit/);
  });
});
