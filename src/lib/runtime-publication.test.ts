import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { adminRequest } from "./testing/admin-request";
import { syncCampaignFlows, type FlowConfig } from "./flow-config";
import { loadFlowRuntimeVersion, loadLandingRuntimeVersion } from "./runtime-versions";
import { loadLiveClickConfig } from "./live-click-config";

describe("immutable independent runtime publication", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let values: Map<string, string>;
  let kv: KVNamespace;
  beforeEach(async () => {
    DB = await createTestD1();
    DB.raw.exec(`
      INSERT INTO campaigns(id,name) VALUES(1,'Campaign');
      INSERT INTO offers(id,name,url) VALUES(1,'Offer','https://offer.example/');
      INSERT INTO landings(id,name,html) VALUES(1,'Landing','<a href="{offer}">Old content</a>');
      INSERT INTO flows(id,campaign_id,name,landing_offer_mode,schema_revision)
        VALUES(1,'1','Flow','independent','edit-1');
      INSERT INTO flow_landing_pool(flow_id,landing_id) VALUES(1,1);
      INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES(1,1);
    `);
    values = new Map();
    kv = {
      put: async (key: string, value: string) => {
        values.set(key, value);
      },
      delete: async (key: string) => {
        values.delete(key);
      },
      get: async (key: string) => values.get(key) ?? null,
    } as unknown as KVNamespace;
  });
  afterEach(() => DB.close());
  const snapshot = () => JSON.parse(values.get("flows:1")!)[0] as FlowConfig & { flowVersionId?: string | null };

  it.each([2, 3, "1", null])("does not let a newer version %j shadow an executable v1 Flow", async (format) => {
    await syncCampaignFlows(kv, DB, "1");
    const old = snapshot().flowVersionId!;
    const stored = DB.raw
      .prepare("SELECT payload_json FROM runtime_flow_versions WHERE flow_id='1' AND flow_version_id=?")
      .get(old);
    const next = { ...JSON.parse(stored.payload_json), v: format, mode: "independent" };
    DB.raw
      .prepare(
        "INSERT INTO runtime_flow_versions(flow_id,flow_version_id,schema_revision,payload_json,created_at) VALUES(?,?,?,?,?)",
      )
      .run("1", "f".repeat(64), "edit-1", JSON.stringify(next), "2099-01-01T00:00:00.000Z");

    const live = await loadLiveClickConfig(DB, "1");
    expect(live!.flows[0].flowVersionId).toBe(old);
    expect(await loadFlowRuntimeVersion(DB, "1", live!.flows[0].flowVersionId!)).toMatchObject({ v: 1 });
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM runtime_flow_versions").get().n).toBe(2);
  });

  it.each(["flow", "landing", "create"])(
    "prepares latest %s runtime even while the KV publication lease is occupied",
    async (kind) => {
      await syncCampaignFlows(kv, DB, "1");
      const old = snapshot().flowVersionId;
      DB.raw.exec(
        "UPDATE flow_campaign_publications SET lease_token='other-writer',lease_until='2099-01-01' WHERE campaign_id='1'",
      );
      const body =
        kind === "landing"
          ? { name: "Landing", html: '<a href="{offer}">New content</a>' }
          : {
              name: "Flow",
              campaign_id: "1",
              state: "active",
              landing_offer_mode: "independent",
              offer_selection: "after_click",
              landing_pool: [{ landing_id: "1" }],
              offer_pool: [{ offer_id: "1" }],
              ...(kind === "flow" ? { schema_revision: "edit-1" } : {}),
            };
      const response = await adminRequest(
        kind === "landing" ? "/api/admin/landings/1" : `/api/admin/flows${kind === "flow" ? "/1" : ""}`,
        {
          method: kind === "create" ? "POST" : "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
        { DB, DOMAIN_CONFIG_CACHE: kv },
      );
      expect(response.status).toBe(kind === "create" ? 201 : 200);
      const { row } = (await response.json()) as { row: { id: string } };
      const live = await loadLiveClickConfig(DB, "1");
      const flow = live!.flows.find((entry) => entry.flowId === (kind === "landing" ? "1" : row.id))!;
      expect(flow.flowVersionId).toMatch(/^[a-f0-9]{64}$/);
      expect(flow.flowVersionId).not.toBe(old);
      expect(snapshot().flowVersionId).toBe(old);
    },
  );

  it.each(["flow", "landing"])("keeps the previous active %s unchanged if immutable storage fails", async (kind) => {
    await syncCampaignFlows(kv, DB, "1");
    const old = snapshot().flowVersionId;
    const prepare = DB.prepare;
    DB.prepare = ((sql: string) => {
      if (sql.startsWith("INSERT INTO runtime_")) throw new Error("Runtime storage offline");
      return prepare(sql);
    }) as typeof DB.prepare;
    const response = await adminRequest(
      kind === "flow" ? "/api/admin/flows/1" : "/api/admin/landings/1",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          kind === "flow"
            ? { name: "Flow", schema_revision: "edit-1", offer_selection: "after_click" }
            : { name: "Landing", html: '<a href="{offer}">New</a>' },
        ),
      },
      { DB, DOMAIN_CONFIG_CACHE: kv },
    );
    expect(response.status).toBe(500);
    const live = await loadLiveClickConfig(DB, "1");
    expect(live!.flows[0].flowVersionId).toBe(old);
    expect(live!.flows[0].offerSelection).toBe("before_click");
    expect(DB.raw.prepare("SELECT html FROM landings WHERE id=1").get()).toEqual({
      html: '<a href="{offer}">Old content</a>',
    });
  });

  it("returns 409 for a concurrent candidate ID winner without altering either existing Flow", async () => {
    await syncCampaignFlows(kv, DB, "1");
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("INSERT INTO flows (id,")) {
        injected = true;
        DB.raw.exec(
          "INSERT INTO flows(id,campaign_id,name,offer_id,schema_revision) VALUES(2,'1','Concurrent winner','1','winner-revision')",
        );
      }
      return prepare(sql);
    }) as typeof DB.prepare;
    const response = await adminRequest(
      "/api/admin/flows",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Loser",
          campaign_id: "1",
          landing_offer_mode: "independent",
          landing_pool: [{ landing_id: "1" }],
          offer_pool: [{ offer_id: "1" }],
        }),
      },
      { DB, DOMAIN_CONFIG_CACHE: kv },
    );
    expect(response.status).toBe(409);
    expect(DB.raw.prepare("SELECT id,name,schema_revision FROM flows ORDER BY id").all()).toEqual([
      { id: 1, name: "Flow", schema_revision: "edit-1" },
      { id: 2, name: "Concurrent winner", schema_revision: "winner-revision" },
    ]);
    const live = await loadLiveClickConfig(DB, "1");
    expect(live!.flows.find((flow) => flow.flowId === "2")!.landingOfferMode).toBe("paired");
  });

  it("persists original Landing and Flow versions before publishing their content pointer", async () => {
    expect(await syncCampaignFlows(kv, DB, "1")).toBe(true);
    const flow = snapshot();
    expect(flow.flowVersionId).toMatch(/^[a-f0-9]{64}$/);
    const version = await loadFlowRuntimeVersion(DB, flow.flowId, flow.flowVersionId!);
    expect(version).toMatchObject({ schemaRevision: "edit-1", offerPool: [{ offerId: "1" }] });
    expect(await loadLandingRuntimeVersion(DB, "1", version!.landingPool[0].landingVersionId)).toMatchObject({
      html: '<a href="{offer}">Old content</a>',
    });
  });

  it("Landing-only edits republish referring Flow content while retaining the earlier version", async () => {
    await syncCampaignFlows(kv, DB, "1");
    const old = snapshot();
    const response = await adminRequest(
      "/api/admin/landings/1",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Landing", html: '<a href="{offer}">New content</a>' }),
      },
      { DB, DOMAIN_CONFIG_CACHE: kv },
    );
    expect(response.status).toBe(200);
    const current = snapshot();
    expect(current.flowVersionId).toMatch(/^[a-f0-9]{64}$/);
    expect(current.flowVersionId).not.toBe(old.flowVersionId);
    expect(current.schemaRevision).toBe(old.schemaRevision);
    const oldVersion = await loadFlowRuntimeVersion(DB, "1", old.flowVersionId!);
    expect(await loadLandingRuntimeVersion(DB, "1", oldVersion!.landingPool[0].landingVersionId)).toMatchObject({
      html: '<a href="{offer}">Old content</a>',
    });
  });

  it("publishes an unavailable pointer for unsupported content instead of using mutable HTML", async () => {
    DB.raw.exec("UPDATE landings SET html='<p>No controlled CTA</p>' WHERE id=1");
    await syncCampaignFlows(kv, DB, "1");
    expect(snapshot().flowVersionId).toBeNull();
    expect(DB.raw.prepare("SELECT * FROM runtime_flow_versions").all()).toEqual([]);
  });

  it("supports Offer-only independent flows and idempotent republishing", async () => {
    DB.raw.exec("DELETE FROM flow_landing_pool");
    await syncCampaignFlows(kv, DB, "1");
    const first = snapshot();
    expect(first.flowVersionId).toMatch(/^[a-f0-9]{64}$/);
    await syncCampaignFlows(kv, DB, "1");
    expect(snapshot().flowVersionId).toBe(first.flowVersionId);
    expect(DB.raw.prepare("SELECT * FROM runtime_flow_versions").all()).toHaveLength(1);
  });

  it("rejects an active independent Flow without a Campaign instead of saving an unusable configuration", async () => {
    const response = await adminRequest(
      "/api/admin/flows",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Orphan",
          state: "active",
          landing_offer_mode: "independent",
          offer_pool: [{ offer_id: "1" }],
        }),
      },
      { DB, DOMAIN_CONFIG_CACHE: kv },
    );
    expect(response.status).toBe(400);
    expect(DB.raw.prepare("SELECT id FROM flows WHERE name='Orphan'").all()).toEqual([]);
  });

  it("activates an independent Flow only with a runnable Offer pool and controlled local Landing", async () => {
    const create = (over: Record<string, unknown> = {}) =>
      adminRequest(
        "/api/admin/flows",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "Runnable",
            campaign_id: "1",
            state: "active",
            landing_offer_mode: "independent",
            landing_pool: [{ landing_id: "1" }],
            offer_pool: [{ offer_id: "1" }],
            ...over,
          }),
        },
        { DB, DOMAIN_CONFIG_CACHE: kv },
      );
    const response = await create();
    expect(response.status).toBe(201);
    const created = (await response.json()) as { row: { id: string } };
    const flows = JSON.parse(values.get("flows:1")!);
    expect(flows.find((flow: FlowConfig) => flow.flowId === created.row.id).flowVersionId).toMatch(/^[a-f0-9]{64}$/);
    expect((await create({ offer_pool: [] })).status).toBe(400);
    DB.raw.exec("UPDATE landings SET html='<p>No CTA</p>' WHERE id=1");
    expect((await create()).status).toBe(400);
  });
});
