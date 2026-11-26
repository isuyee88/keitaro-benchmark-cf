import { beforeEach, describe, expect, it } from "vitest";

import {
  attachFlows,
  backfillCampaignFlows,
  countFlowCampaigns,
  detachFlow,
  listCampaignFlowIds,
  listFlowCampaigns,
  mirrorFlowRoutingToAssociation,
  updateCampaignFlow,
} from "./campaign-flows";
import { loadLiveClickConfig } from "./live-click-config";
import { syncCampaignFlows } from "./flow-config";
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

  // The hot path prefers the association's routing fields, so a new association seeded with the
  // column defaults silently demotes a Default Flow to Regular and changes which Flow gets picked.
  it("seeds a new association with the Flow's own routing fields", async () => {
    await db
      .prepare(
        `INSERT INTO flows (id, campaign_id, name, is_default, weight, position, state, collect_clicks)
         VALUES (15, NULL, 'Forced Flow', 2, 40, 3, 'inactive', 0)`,
      )
      .run();
    await attachFlows(db, "15", ["2"]);
    expect(
      await db
        .prepare("SELECT weight, position, is_default, state, collect_clicks FROM campaign_flows WHERE flow_id = '15'")
        .first(),
    ).toEqual({ weight: 40, position: 3, is_default: 2, state: "inactive", collect_clicks: 0 });
  });

  // A Campaign can tune its own weight through the association API. Editing the Flow's state must
  // not revert that tuning, or a per-campaign setting silently disappears on an unrelated save.
  it("propagates only the routing fields the Flow row changed", async () => {
    await backfillCampaignFlows(db);
    await attachFlows(db, "10", ["2"]);
    expect(await updateCampaignFlow(db, "10", "2", { weight: 25 })).toEqual({ ok: true });
    await db.prepare("UPDATE flows SET state = 'inactive' WHERE id = 10").run();
    await mirrorFlowRoutingToAssociation(db, "10", "2", ["state"]);
    expect(
      await db.prepare("SELECT weight, state FROM campaign_flows WHERE campaign_id = '2' AND flow_id = '10'").first(),
    ).toEqual({ weight: 25, state: "inactive" });
  });

  it("keeps the Flow attached as Regular when the Campaign already holds that Default", async () => {
    await backfillCampaignFlows(db); // Flow 11 is Campaign 1's Default.
    expect(await detachFlow(db, "10", "1")).toBe(true);
    await db.prepare("UPDATE flows SET is_default = 1 WHERE id = 10").run();
    expect(await attachFlows(db, "10", ["1"])).toEqual({ attached: 1, skipped: 0 });
    const rows = await db
      .prepare("SELECT flow_id, is_default FROM campaign_flows WHERE campaign_id = '1' ORDER BY flow_id")
      .all();
    expect(rows.results.map((row: any) => [String(row.flow_id), Number(row.is_default)])).toEqual([
      ["10", 0],
      ["11", 1],
    ]);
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

  // The four readers of the visibility rule each had their own spelling; these assertions run
  // through the click hot path, which is the one that actually serves traffic.
  describe("click hot path reads the same association rule", () => {
    const visibleFlowIds = async (campaignId: string) =>
      ((await loadLiveClickConfig(db, campaignId))?.flows ?? []).map((flow) => flow.flowId).sort();

    it("sees a Flow in the Campaign it was attached to and not in one it was never attached to", async () => {
      await db.prepare("INSERT INTO flows (id, campaign_id, name) VALUES (12, NULL, 'Shared Flow')").run();
      await attachFlows(db, "12", ["2"]);
      expect(await visibleFlowIds("2")).toContain("12");
      // Campaign 1 still sees only its own mirror-owned legacy Flows.
      expect(await visibleFlowIds("1")).not.toContain("12");
    });

    it("drops the detached Flow from the Campaign even though another Campaign keeps an association", async () => {
      await db.prepare("INSERT INTO flows (id, campaign_id, name) VALUES (12, NULL, 'Shared Flow')").run();
      await attachFlows(db, "12", ["1", "2"]);
      expect(await visibleFlowIds("1")).toContain("12");
      expect(await detachFlow(db, "12", "1")).toBe(true);
      expect(await visibleFlowIds("1")).not.toContain("12");
      expect(await visibleFlowIds("2")).toContain("12");
    });

    it("does not resurrect a Flow in its old mirror Campaign once it belongs to another", async () => {
      // The P0 shape: a stale mirror still names Campaign 1 while the Flow actually belongs to
      // Campaign 2. The legacy branch must require "no association at all" globally, otherwise
      // Campaign 1 keeps serving a Flow the API already reported as detached.
      await db.prepare("INSERT INTO flows (id, campaign_id, name) VALUES (12, NULL, 'Shared Flow')").run();
      await attachFlows(db, "12", ["2"]);
      await db.prepare("UPDATE flows SET campaign_id = '1' WHERE id = 12").run(); // stale mirror
      expect(await visibleFlowIds("1")).not.toContain("12");
      expect(await visibleFlowIds("2")).toContain("12");
    });

    it("recomputes the mirror so a detached Campaign can no longer resolve the Flow", async () => {
      await db.prepare("INSERT INTO flows (id, campaign_id, name) VALUES (12, NULL, 'Shared Flow')").run();
      await attachFlows(db, "12", ["1", "2"]);
      expect(await detachFlow(db, "12", "2")).toBe(true);
      const mirror = (await db.prepare("SELECT campaign_id FROM flows WHERE id = 12").first()) as {
        campaign_id: string;
      } | null;
      expect(mirror?.campaign_id).toBe("1");
      expect(await visibleFlowIds("2")).not.toContain("12");
      expect(await visibleFlowIds("1")).toContain("12");
    });

    it("keeps a legacy Flow with no association visible only to its mirror Campaign", async () => {
      await db.prepare("INSERT INTO flows (id, campaign_id, name) VALUES (13, '1', 'Legacy')").run();
      expect(await visibleFlowIds("1")).toContain("13");
      expect(await visibleFlowIds("2")).not.toContain("13");
    });

    // An independent Flow created without a Campaign gets no immutable runtime at creation time
    // (flow-drafts gates on campaign_id). Attach must close that gap, otherwise the hot path
    // throws "immutable runtime is not ready" and every click 503s.
    it("prepares the immutable runtime for an independent Flow that had no Campaign at creation", async () => {
      // Targets must exist before the pool rows: the DB enforces "invalid independent pool target".
      await db
        .prepare("INSERT INTO landings (id, name, html) VALUES (1, 'Landing', '<a href=\"{offer}\">L</a>')")
        .run();
      await db.prepare("INSERT INTO offers (id, name, url) VALUES (1, 'Offer', 'https://offer.example/')").run();
      await db
        .prepare(
          `INSERT INTO flows (id, campaign_id, name, state, landing_offer_mode, schema_revision)
           VALUES (14, NULL, 'Orphan', 'active', 'independent', 'edit-1')`,
        )
        .run();
      await db.prepare("INSERT INTO flow_landing_pool (flow_id, landing_id, weight) VALUES (14, 1, 100)").run();
      await db.prepare("INSERT INTO flow_offer_pool (flow_id, offer_id, weight) VALUES (14, 1, 100)").run();

      const runtimeCount = async () =>
        Number(
          (
            (await db.prepare("SELECT COUNT(*) AS n FROM runtime_flow_versions WHERE flow_id = '14'").first()) as {
              n: number;
            }
          ).n,
        );
      expect(await runtimeCount()).toBe(0);

      await attachFlows(db, "14", ["1"]);
      const values = new Map<string, string>();
      const kv = {
        put: async (key: string, value: string) => void values.set(key, value),
        delete: async (key: string) => void values.delete(key),
        get: async (key: string) => values.get(key) ?? null,
      } as unknown as KVNamespace;
      await syncCampaignFlows(kv, db, "1");

      const flow = (await loadLiveClickConfig(db, "1"))!.flows.find((entry) => entry.flowId === "14");
      expect(flow?.flowVersionId).toMatch(/^[a-f0-9]{64}$/);
    });
  });
});
