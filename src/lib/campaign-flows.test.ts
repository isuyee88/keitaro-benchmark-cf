import { beforeEach, describe, expect, it } from "vitest";

import {
  attachFlows,
  backfillCampaignFlows,
  countFlowCampaigns,
  detachFlow,
  listCampaignFlowIds,
  listFlowCampaigns,
  updateCampaignFlow,
} from "./campaign-flows";
import { createTestD1 } from "./testing/sqlite-d1";

describe("campaign flow associations", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;

  beforeEach(async () => {
    db = await createTestD1();
    await db.prepare("INSERT INTO campaigns (id, name) VALUES (1, 'Campaign One'), (2, 'Campaign Two')").run();
    await db
      .prepare(
        `INSERT INTO flows (id, campaign_id, name, is_default, weight, position)
         VALUES (10, '1', 'Legacy Flow', 1, 100, 0),
                (11, '1', 'Duplicate Default', 1, 100, 1)`,
      )
      .run();
  });

  it("backfills legacy flows once and demotes a duplicate default", async () => {
    expect(await backfillCampaignFlows(db)).toBe(2);
    expect(await backfillCampaignFlows(db)).toBe(0);
    const rows = await db
      .prepare("SELECT flow_id, is_default FROM campaign_flows WHERE campaign_id = '1' ORDER BY flow_id")
      .all();
    expect(rows.results.map((row: any) => [String(row.flow_id), Number(row.is_default)])).toEqual([
      ["10", 0],
      ["11", 1],
    ]);
  });

  it("attaches a shared flow to multiple campaigns and lists both sides", async () => {
    await backfillCampaignFlows(db);
    await db.prepare("UPDATE flows SET campaign_id = NULL WHERE id = 10").run();
    expect(await attachFlows(db, "10", ["1", "2", "2", "missing"])).toEqual({ attached: 1, skipped: 1 });
    expect(await attachFlows(db, "10", ["1", "2"])).toEqual({ attached: 0, skipped: 2 });
    expect(await listFlowCampaigns(db, "10")).toEqual(["1", "2"]);
    expect(await listCampaignFlowIds(db, "2")).toEqual(["10"]);
    expect(await countFlowCampaigns(db, "10")).toBe(2);
  });

  it("keeps per-campaign fields independent and rejects a second default/forced", async () => {
    await backfillCampaignFlows(db);
    await attachFlows(db, "10", ["2"]);
    expect(await updateCampaignFlow(db, "10", "2", { weight: 25, state: "inactive" })).toEqual({ ok: true });
    expect(await updateCampaignFlow(db, "10", "1", { is_default: 1 })).toEqual({
      ok: false,
      reason: "conflict",
      field: "default",
    });
    expect(await updateCampaignFlow(db, "10", "2", { is_default: 2 })).toEqual({ ok: true });
    expect(await updateCampaignFlow(db, "10", "missing", { weight: 1 })).toEqual({
      ok: false,
      reason: "not_found",
    });
    const row = await db
      .prepare("SELECT weight, state, is_default FROM campaign_flows WHERE campaign_id = '2' AND flow_id = '10'")
      .first();
    expect(row).toMatchObject({ weight: 25, state: "inactive", is_default: 2 });
  });

  it("fans flow revisions out to every referencing campaign and association edits to one", async () => {
    await backfillCampaignFlows(db);
    await attachFlows(db, "10", ["2"]);
    const generation = async () =>
      Object.fromEntries(
        (
          await db
            .prepare("SELECT campaign_id, generation FROM flow_campaign_publications WHERE campaign_id IN ('1','2')")
            .all()
        ).results.map((row: any) => [String(row.campaign_id), Number(row.generation)]),
      );
    const before = await generation();
    await db.prepare("UPDATE flows SET runtime_revision = 'rev-2' WHERE id = 10").run();
    const afterFlow = await generation();
    expect(afterFlow["1"]).toBeGreaterThan(before["1"]);
    expect(afterFlow["2"]).toBeGreaterThan(before["2"]);
    await db.prepare("UPDATE campaign_flows SET weight = weight + 1 WHERE flow_id = 10 AND campaign_id = '2'").run();
    const afterLink = await generation();
    expect(afterLink["1"]).toBe(afterFlow["1"]);
    expect(afterLink["2"]).toBeGreaterThan(afterFlow["2"]);
  });

  it("detaches only one campaign", async () => {
    await backfillCampaignFlows(db);
    await attachFlows(db, "10", ["2"]);
    expect(await detachFlow(db, "10", "2")).toBe(true);
    expect(await detachFlow(db, "10", "2")).toBe(false);
    expect(await listFlowCampaigns(db, "10")).toEqual(["1"]);
  });
});
