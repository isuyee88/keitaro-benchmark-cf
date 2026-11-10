import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { adminRequest } from "./testing/admin-request";
import { syncCampaignFlows, type FlowConfig } from "./flow-config";
import { loadFlowRuntimeVersion, loadLandingRuntimeVersion } from "./runtime-versions";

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
