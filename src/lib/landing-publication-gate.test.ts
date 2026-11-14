import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { adminRequest } from "./testing/admin-request";
import { syncCampaignFlows, type FlowConfig } from "./flow-config";
import { loadLiveClickConfig } from "./live-click-config";

type Row = Record<string, unknown>;
const origin = "https://tracker.example";
const localHtml = '<a href="{offer}">Continue</a>';

describe("Landing reader2 publisher1 compatibility stage", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let values: Map<string, string>;
  let kv: KVNamespace;
  beforeEach(async () => {
    DB = await createTestD1();
    DB.raw.exec(`
      INSERT INTO campaigns(id,name,state,default_offer_id) VALUES(1,'Campaign','active','1');
      INSERT INTO offers(id,name,url) VALUES(1,'Offer','https://offer.example/first'),(2,'Second','https://offer.example/second');
      INSERT INTO landings(id,name,type,html,url,redirect_type) VALUES
        (1,'Controlled local','local','${localHtml}',NULL,'302'),
        (2,'External','redirect',NULL,'https://landing.example/page','302');
    `);
    values = new Map();
    kv = {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => void values.set(key, value),
      delete: async (key: string) => void values.delete(key),
    } as unknown as KVNamespace;
  });
  afterEach(() => DB.close());
  const call = (method: string, path: string, body?: unknown, publisher?: string) =>
    adminRequest(
      `${origin}${path}`,
      {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      },
      {
        DB,
        DOMAIN_CONFIG_CACHE: kv,
        TRACKER_ORIGIN: origin,
        ...(publisher === undefined ? {} : { LANDING_DELIVERY_PUBLISHER: publisher }),
      },
    );
  const paired = (overrides: Row = {}) => ({
    name: "After local",
    campaign_id: "1",
    state: "active",
    landing_offer_mode: "paired",
    offer_selection: "after_click",
    rows: [{ landing_id: "1", offer_id: "1" }],
    ...overrides,
  });
  const seedLegacy = () =>
    DB.raw.exec(`
    INSERT INTO flows(id,campaign_id,name,state,landing_offer_mode,offer_selection,schema_revision)
      VALUES(10,'1','Legacy After','active','paired','after_click','legacy-after');
    INSERT INTO flow_schema_rows(flow_id,landing_id,offer_id,weight,position) VALUES(10,'1','1',100,0);
  `);
  const deliveryRows = () => Number(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_landing_delivery_versions").get().n);
  const v2Flows = () =>
    Number(
      DB.raw.prepare("SELECT COUNT(*) n FROM runtime_flow_versions WHERE json_extract(payload_json,'$.v')=2").get().n,
    );

  it.each([undefined, "invalid", "1"])(
    "rejects new active paired After before mutable writes with publisher %s",
    async (publisher) => {
      const response = await call("POST", "/api/admin/flows", paired(), publisher);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "landing_delivery_publisher_required" });
      expect(DB.raw.prepare("SELECT COUNT(*) n FROM flows").get().n).toBe(0);
      expect(deliveryRows()).toBe(0);
      expect(v2Flows()).toBe(0);
    },
  );

  it.each(["paired", "independent"])("rejects new active %s Redirect publication in stage A", async (mode) => {
    const response = await call(
      "POST",
      "/api/admin/flows",
      paired({
        landing_offer_mode: mode,
        offer_selection: "before_click",
        ...(mode === "paired"
          ? { rows: [{ landing_id: "2", offer_id: "1" }] }
          : { rows: [], landing_pool: [{ landing_id: "2" }], offer_pool: [{ offer_id: "1" }] }),
      }),
      "1",
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "landing_delivery_publisher_required" });
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM flows").get().n).toBe(0);
    expect(deliveryRows()).toBe(0);
  });

  it("allows an inactive v2 draft without creating executable v2 history", async () => {
    const response = await call("POST", "/api/admin/flows", paired({ state: "inactive" }), "1");
    expect(response.status).toBe(201);
    expect(deliveryRows()).toBe(0);
    expect(v2Flows()).toBe(0);
  });

  it("does not let an inactive draft bypass the new active v2 publication gate", async () => {
    const draft = await call("POST", "/api/admin/flows", paired({ state: "inactive" }), "1");
    expect(draft.status).toBe(201);
    const row = ((await draft.json()) as { row: Row }).row;
    const activated = await call(
      "PUT",
      `/api/admin/flows/${row.id}`,
      paired({ schema_revision: row.schema_revision }),
      "1",
    );
    expect(activated.status).toBe(409);
    expect(await activated.json()).toMatchObject({ code: "landing_delivery_publisher_required" });
    expect(DB.raw.prepare("SELECT state FROM flows WHERE id=?").get(row.id).state).toBe("inactive");
  });

  it("preserves the live legacy path for an existing local paired After with no v2 pointer", async () => {
    seedLegacy();
    const live = await loadLiveClickConfig(DB, "1");
    expect(live!.flows[0]).toMatchObject({ flowId: "10", offerSelection: "after_click" });
    expect(live!.flows[0].flowDeliveryVersion).toBeUndefined();
    expect(v2Flows()).toBe(0);
  });

  it("never treats an unsupported After Landing as an eligible local legacy Flow", async () => {
    seedLegacy();
    DB.raw.exec("UPDATE landings SET type='preload' WHERE id=1");
    await expect(loadLiveClickConfig(DB, "1")).rejects.toThrow(/immutable runtime|delivery/i);
  });

  it("allows an unrelated legacy After Flow edit without silently publishing v2", async () => {
    seedLegacy();
    const response = await call(
      "PUT",
      "/api/admin/flows/10",
      {
        ...paired({ name: "Renamed legacy", schema_revision: "legacy-after" }),
      },
      "1",
    );
    expect(response.status).toBe(200);
    expect(v2Flows()).toBe(0);
    expect(deliveryRows()).toBe(0);
    expect((await loadLiveClickConfig(DB, "1"))!.flows[0].flowVersionId ?? null).toBeNull();
  });

  it("allows reactivating a legacy local After Campaign without silently publishing v2", async () => {
    seedLegacy();
    DB.raw.exec("UPDATE campaigns SET state='inactive' WHERE id=1");
    const response = await call(
      "PUT",
      "/api/admin/campaigns/1",
      { name: "Campaign", state: "active", default_offer_id: "1" },
      "1",
    );
    expect(response.status).toBe(200);
    expect(v2Flows()).toBe(0);
    expect(deliveryRows()).toBe(0);
  });

  it("keeps the default snapshot repair sink from upgrading legacy After to v2", async () => {
    seedLegacy();
    await syncCampaignFlows(kv, DB, "1");
    const published = JSON.parse(values.get("flows:1")!) as FlowConfig[];
    expect(published[0].flowVersionId ?? null).toBeNull();
    expect(published[0].flowDeliveryVersion).toBeUndefined();
    expect(v2Flows()).toBe(0);
    expect(deliveryRows()).toBe(0);
  });

  it("preserves a previously published v2 reader while rejecting new Landing content in stage A", async () => {
    const created = await call("POST", "/api/admin/flows", paired(), "2");
    expect(created.status).toBe(201);
    const live = await loadLiveClickConfig(DB, "1");
    expect(live!.flows[0].flowDeliveryVersion).toBe(2);
    const firstVersion = live!.flows[0].flowVersionId;
    const count = v2Flows();
    const edited = await call(
      "PUT",
      "/api/admin/landings/1",
      { name: "Changed", type: "local", html: '<a href="{offer}">Changed</a>', state: "active" },
      "1",
    );
    expect(edited.status).toBe(409);
    expect(await edited.json()).toMatchObject({ code: "landing_delivery_publisher_required" });
    expect(DB.raw.prepare("SELECT html FROM landings WHERE id=1").get().html).toBe(localHtml);
    expect(v2Flows()).toBe(count);
    expect((await loadLiveClickConfig(DB, "1"))!.flows[0].flowVersionId).toBe(firstVersion);
  });

  it("allows a metadata-only Landing edit to reuse its existing immutable v2 pointer in stage A", async () => {
    expect((await call("POST", "/api/admin/flows", paired(), "2")).status).toBe(201);
    const before = (await loadLiveClickConfig(DB, "1"))!.flows[0].flowVersionId;
    const count = v2Flows();
    const edited = await call(
      "PUT",
      "/api/admin/landings/1",
      { name: "Renamed", type: "local", html: localHtml, state: "active" },
      "1",
    );
    expect(edited.status).toBe(200);
    expect(v2Flows()).toBe(count);
    expect((await loadLiveClickConfig(DB, "1"))!.flows[0].flowVersionId).toBe(before);
  });

  it("rejects a Campaign fallback edit requiring a new v2 tuple while publisher remains 1", async () => {
    expect(
      (await call("POST", "/api/admin/flows", paired({ rows: [{ landing_id: "1", offer_id: null }] }), "2")).status,
    ).toBe(201);
    const before = v2Flows();
    const response = await call(
      "PUT",
      "/api/admin/campaigns/1",
      { name: "Campaign", state: "active", default_offer_id: "2" },
      "1",
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "landing_delivery_publisher_required" });
    expect(DB.raw.prepare("SELECT default_offer_id FROM campaigns WHERE id=1").get().default_offer_id).toBe("1");
    expect(v2Flows()).toBe(before);
  });

  it("allows an unrelated domain edit for legacy After without upgrading its publication", async () => {
    seedLegacy();
    DB.raw.exec(
      "INSERT INTO domains(id,hostname,status) VALUES(1,'old.example','active'); UPDATE campaigns SET domain_id='1' WHERE id=1",
    );
    const response = await call("PUT", "/api/admin/domains/1", { hostname: "new.example", status: "active" }, "1");
    expect(response.status).toBe(200);
    expect(v2Flows()).toBe(0);
    expect(deliveryRows()).toBe(0);
  });
});
