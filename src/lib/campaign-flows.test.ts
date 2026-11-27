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
import { loadFlowDeliveryVersion } from "./runtime-delivery-versions";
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

  it("does not clear a legacy mirror when an unrelated Campaign detaches", async () => {
    expect(await detachFlow(db, "10", "2")).toBe(false);
    expect(await db.prepare("SELECT campaign_id FROM flows WHERE id = 10").first()).toMatchObject({ campaign_id: "1" });
  });

  it("reports a legacy mirror-only detach as a successful mutation", async () => {
    expect(await detachFlow(db, "10", "1")).toBe(true);
    expect(await db.prepare("SELECT campaign_id FROM flows WHERE id = 10").first()).toMatchObject({
      campaign_id: null,
    });
    expect(await detachFlow(db, "10", "1")).toBe(false);
  });

  it("patches a legacy mirror only within its own Campaign without changing the global Flow", async () => {
    expect(await updateCampaignFlow(db, "10", "2", { weight: 42 })).toEqual({ ok: false, reason: "not_found" });
    expect(await updateCampaignFlow(db, "10", "1", { weight: 42, state: "inactive" })).toEqual({ ok: true });
    expect(await listFlowCampaigns(db, "10")).toEqual(["1"]);
    expect(await db.prepare("SELECT weight, state, is_default FROM campaign_flows WHERE flow_id=10").first()).toEqual({
      weight: 42,
      state: "inactive",
      is_default: 1,
    });
    expect(await db.prepare("SELECT weight, state FROM flows WHERE id=10").first()).toEqual({
      weight: 100,
      state: "active",
    });
  });

  it("does not attach a Flow archived after the attachment preflight", async () => {
    const prepare = db.prepare;
    let injected = false;
    db.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("INSERT INTO campaign_flows")) {
        injected = true;
        db.raw.exec("UPDATE flows SET archived_at='archived' WHERE id=10");
      }
      return prepare(sql);
    }) as typeof db.prepare;
    expect(await attachFlows(db, "10", ["2"])).toEqual({ attached: 0, skipped: 1 });
    expect(await listFlowCampaigns(db, "10")).toEqual([]);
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

  it("counts requested attachments independently of D1 trigger changes", async () => {
    const batch = db.batch;
    db.batch = async (statements: unknown[]) =>
      (await batch(statements)).map((result: any) => ({
        ...result,
        meta: { ...result.meta, changes: Number(result.meta?.changes ?? 0) + 2 },
      }));
    expect(await attachFlows(db, "10", ["2"])).toEqual({ attached: 1, skipped: 0 });
    expect(await attachFlows(db, "10", ["2"])).toEqual({ attached: 0, skipped: 1 });
  });

  // The archive guard refuses a Flow that Campaigns still reference. Archived Campaigns serve no
  // traffic and cannot be detached from (attach only writes to live Campaigns), so counting them
  // blocked the Flow permanently while `referencedBy` named a Campaign the operator could not act on.
  it("does not count an archived Campaign as a live reference", async () => {
    await backfillCampaignFlows(db);
    await attachFlows(db, "10", ["2"]);
    expect(await listFlowCampaigns(db, "10")).toEqual(["1", "2"]);
    await db.prepare("UPDATE campaigns SET archived_at = '2026-11-10' WHERE id = 2").run();
    expect(await listFlowCampaigns(db, "10")).toEqual(["1"]);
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
    // The pre-edit Flow row is what decides which associations are still un-overridden.
    await mirrorFlowRoutingToAssociation(db, "10", { state: "active", weight: 100 }, ["state"]);
    expect(
      await db.prepare("SELECT weight, state FROM campaign_flows WHERE campaign_id = '2' AND flow_id = '10'").first(),
    ).toEqual({ weight: 25, state: "inactive" });
  });

  // SET and WHERE placeholders are separate runs in the emitted SQL. Collecting their bindings
  // interleaved only lines up for a single changed field, so this pins the multi-field case.
  it("propagates several changed routing fields in one statement", async () => {
    await backfillCampaignFlows(db);
    await attachFlows(db, "10", ["2"]);
    await db.prepare("UPDATE flows SET state='inactive', weight=40, position=7, collect_clicks=0 WHERE id=10").run();
    await mirrorFlowRoutingToAssociation(db, "10", { state: "active", weight: 100, position: 0, collect_clicks: 1 }, [
      "state",
      "weight",
      "position",
      "collect_clicks",
    ]);
    const rows = await db
      .prepare(
        "SELECT campaign_id, weight, position, state, collect_clicks FROM campaign_flows WHERE flow_id = '10' ORDER BY campaign_id",
      )
      .all();
    expect(rows.results).toEqual([
      { campaign_id: "1", weight: 40, position: 7, state: "inactive", collect_clicks: 0 },
      { campaign_id: "2", weight: 40, position: 7, state: "inactive", collect_clicks: 0 },
    ]);
  });

  // P2-1: a shared Flow has one association per Campaign, so a Flow-row edit that reaches only the
  // mirror owner leaves every other Campaign routing on stale values.
  it("propagates a Flow edit to every Campaign that has not overridden the field", async () => {
    await backfillCampaignFlows(db);
    await db.prepare("INSERT INTO campaigns (id, name) VALUES (3, 'Campaign Three')").run();
    await attachFlows(db, "10", ["2", "3"]);
    await updateCampaignFlow(db, "10", "2", { weight: 25 });
    await db.prepare("UPDATE flows SET state = 'inactive' WHERE id = 10").run();
    await mirrorFlowRoutingToAssociation(db, "10", { state: "active", weight: 100 }, ["state"]);
    const rows = await db
      .prepare("SELECT campaign_id, weight, state FROM campaign_flows WHERE flow_id = '10' ORDER BY campaign_id")
      .all();
    // Campaign 2 kept its tuned weight but received the state; Campaign 3 had no override at all.
    expect(rows.results).toEqual([
      { campaign_id: "1", weight: 100, state: "inactive" },
      { campaign_id: "2", weight: 25, state: "inactive" },
      { campaign_id: "3", weight: 100, state: "inactive" },
    ]);
  });

  // The Default/Forced slot exclusion must scope to the is_default CASE, not the whole row: a
  // combined `campaign_id <> ?` WHERE predicate excluded the entire row, so the Campaign whose
  // slot was blocked also silently kept its old weight/position/state.
  it("propagates other routing fields into a Campaign whose Default slot is blocked", async () => {
    await backfillCampaignFlows(db); // Flow 11 is Campaign 1's Default.
    await attachFlows(db, "10", ["2"]);
    // Normalize both associations to the pre-edit state so the previous-value guards match.
    await db.prepare("UPDATE campaign_flows SET weight=100, position=0, is_default=0 WHERE flow_id = '10'").run();
    await db.prepare("UPDATE flows SET weight=40, position=7, is_default=1 WHERE id = 10").run();
    await mirrorFlowRoutingToAssociation(db, "10", { weight: 100, position: 0, is_default: 0 }, [
      "weight",
      "position",
      "is_default",
    ]);
    const rows = await db
      .prepare(
        "SELECT campaign_id, weight, position, is_default FROM campaign_flows WHERE flow_id = '10' ORDER BY campaign_id",
      )
      .all();
    // Campaign 1 takes the weight/position but keeps Regular (Flow 11 holds its Default slot);
    // Campaign 2 takes everything including the Default slot.
    expect(rows.results).toEqual([
      { campaign_id: "1", weight: 40, position: 7, is_default: 0 },
      { campaign_id: "2", weight: 40, position: 7, is_default: 1 },
    ]);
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

    // The mirror picks the numerically smallest association. Campaign ids are INTEGER-backed but
    // stored as TEXT, so a bare `ORDER BY campaign_id` would call '10' smaller than '2'. Both
    // writers (attach and detach) share one statement, so this pins that shared rule — a
    // hand-written second copy that ordered by TEXT would fail here.
    it("recomputes the mirror by numeric id, not lexicographic TEXT order", async () => {
      await db
        .prepare("INSERT OR IGNORE INTO campaigns (id, name) VALUES ('2','Two'),('10','Ten'),('11','Eleven')")
        .run();
      await db.prepare("INSERT INTO flows (id, campaign_id, name) VALUES (12, NULL, 'Shared Flow')").run();
      await attachFlows(db, "12", ["10", "11", "2"]);
      const mirrorOf = async () =>
        ((await db.prepare("SELECT campaign_id FROM flows WHERE id = 12").first()) as { campaign_id: string } | null)
          ?.campaign_id;
      expect(await mirrorOf()).toBe("2");
      expect(await detachFlow(db, "12", "11")).toBe(true);
      expect(await mirrorOf()).toBe("2");
    });

    it("keeps a legacy Flow with no association visible only to its mirror Campaign", async () => {
      await db.prepare("INSERT INTO flows (id, campaign_id, name) VALUES (13, '1', 'Legacy')").run();
      expect(await visibleFlowIds("1")).toContain("13");
      expect(await visibleFlowIds("2")).not.toContain("13");
    });

    // P2-3: the hot-path SELECT must expose exactly one column per name. The old shape
    // (`SELECT f.*, COALESCE(cf.weight, f.weight) AS weight, …`) emitted the mirror values FIRST
    // under the same name, so whichever duplicate the SQL engine resolves a bare name to decides
    // whether a per-Campaign override survives the read. A duplicate-free projection cannot lose.
    it("serves a per-Campaign association override on the click hot path", async () => {
      await db.prepare("UPDATE flows SET state='active' WHERE id=10").run();
      await backfillCampaignFlows(db); // Campaign 1 gets a real association for both 10 and 11.
      await attachFlows(db, "10", ["2"]);
      await updateCampaignFlow(db, "10", "2", { weight: 25, is_default: 2 });
      const live1 = (await loadLiveClickConfig(db, "1"))!.flows.find((entry) => entry.flowId === "10");
      const live2 = (await loadLiveClickConfig(db, "2"))!.flows.find((entry) => entry.flowId === "10");
      // Campaign 1's association keeps the seeded values; Campaign 2's override must win the read.
      expect(live1).toMatchObject({ weight: 100, isDefault: 0 });
      expect(live2).toMatchObject({ weight: 25, isDefault: 2 });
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

    // P0 regression guard. The first shared-Flow tests all attached to a single Campaign, so the
    // mirror column (`flows.campaign_id`, which names one arbitrary association) happened to agree
    // with the request Campaign and every mirror-keyed reader passed. Attach to two Campaigns and
    // read the *non-mirror* one: any reader that authorizes a (Flow, Campaign) pair by joining
    // `campaigns` on `flow.campaign_id` silently drops the Flow here.
    it("serves immutable runtime versions in the Campaign that is not named by the mirror", async () => {
      await db
        .prepare(
          "INSERT INTO landings (id, name, type, html, url, redirect_type) VALUES (1,'Local','local','<a href=\"{offer}\">L</a>',NULL,'302')",
        )
        .run();
      await db.prepare("INSERT INTO offers (id, name, url) VALUES (1, 'Offer', 'https://offer.example/')").run();
      // 15: independent local delivery (v1 pool contract). 16: paired after_click (v2 contract).
      await db
        .prepare(
          `INSERT INTO flows (id, campaign_id, name, state, landing_offer_mode, offer_selection, schema_revision, runtime_revision)
           VALUES (15, NULL, 'Shared Independent', 'active', 'independent', 'before_click', 'edit-15', 'run-15'),
                  (16, NULL, 'Shared Paired',      'active', 'paired',      'after_click',  'edit-16', 'run-16')`,
        )
        .run();
      await db.prepare("INSERT INTO flow_landing_pool (flow_id, landing_id, weight) VALUES (15, 1, 100)").run();
      await db.prepare("INSERT INTO flow_offer_pool (flow_id, offer_id, weight) VALUES (15, 1, 100)").run();
      await db
        .prepare(
          "INSERT INTO flow_schema_rows (flow_id, landing_id, offer_id, weight, position) VALUES (16, 1, 1, 100, 0)",
        )
        .run();

      await attachFlows(db, "15", ["1", "2"]);
      await attachFlows(db, "16", ["1", "2"]);
      // Campaign 1 is deliberately the mirror owner; Campaign 2 is the one that used to break.
      expect(
        (await db.prepare("SELECT campaign_id FROM flows WHERE id = 15").first()) as { campaign_id: string },
      ).toMatchObject({ campaign_id: "1" });
      expect(
        (await db.prepare("SELECT campaign_id FROM flows WHERE id = 16").first()) as { campaign_id: string },
      ).toMatchObject({ campaign_id: "1" });

      const values = new Map<string, string>();
      const kv = {
        put: async (key: string, value: string) => void values.set(key, value),
        delete: async (key: string) => void values.delete(key),
        get: async (key: string) => values.get(key) ?? null,
      } as unknown as KVNamespace;
      // Each Campaign publishes its own immutable versions, keyed by that Campaign.
      // Publisher 2 is required to mint the v2 (paired after_click) payload.
      for (const campaignId of ["1", "2"])
        await syncCampaignFlows(kv, db, campaignId, { LANDING_DELIVERY_PUBLISHER: "2" });

      for (const campaignId of ["1", "2"]) {
        const live = await loadLiveClickConfig(db, campaignId);
        const independent = live!.flows.find((entry) => entry.flowId === "15");
        const paired = live!.flows.find((entry) => entry.flowId === "16");
        expect(independent?.flowVersionId, `independent Flow in Campaign ${campaignId}`).toMatch(/^[a-f0-9]{64}$/);
        expect(paired?.flowDeliveryVersion, `paired Flow in Campaign ${campaignId}`).toBe(2);
        expect(paired?.flowVersionId, `paired Flow in Campaign ${campaignId}`).toMatch(/^[a-f0-9]{64}$/);
      }

      // The versions are genuinely per-Campaign: the v2 payload names the Campaign it was built
      // for, so selecting Campaign 1's version while serving Campaign 2 must not happen.
      // This paired assertion is what carries the regression: the v1 independent lookup above was
      // already Campaign-keyed (`json_extract(v.payload_json,'$.campaignId')=?`), so Flow 15's
      // assertions hold under the old mirror-keyed reader too. Flow 16's v2 version is resolved
      // through the delivery match, which was the mirror-keyed part.
      const campaignTwo = (await loadLiveClickConfig(db, "2"))!.flows.find((entry) => entry.flowId === "16");
      const version = await loadFlowDeliveryVersion(db, "16", campaignTwo!.flowVersionId!);
      expect(version!.campaignId).toBe("2");
    });
  });
});
