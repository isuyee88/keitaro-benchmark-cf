import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adminRequest } from "./testing/admin-request";
import { createTestD1 } from "./testing/sqlite-d1";
import { loadLiveClickConfig } from "./live-click-config";
import { syncCampaignFlows, type FlowConfig } from "./flow-config";
import { attachFlows } from "./campaign-flows";
import { loadFlowDeliveryVersion, loadLandingDeliveryVersion } from "./runtime-delivery-versions";
import { loadFlowRuntimeVersion } from "./runtime-versions";
import { independentLandingGuard } from "./independent-activation";
import { prepareLandingRuntimeUpdate } from "./runtime-publication";

type Row = Record<string, unknown>;
const origin = "https://tracker.example";
const destination = "https://landing.example/page?keyword={keyword}#offer";
const localHtml = '<a href="{offer}">Continue</a>';

describe("Landing delivery management and immutable publication", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let values: Map<string, string>;
  let kv: KVNamespace;
  beforeEach(async () => {
    DB = await createTestD1();
    DB.raw.exec(`
      INSERT INTO campaigns(id,name,state,default_offer_id) VALUES(1,'Campaign','active','1');
      INSERT INTO offers(id,name,url) VALUES(1,'First','https://offer.example/first'),(2,'Second','https://offer.example/second');
      INSERT INTO landings(id,name,type,html,url,redirect_type)
        VALUES(1,'External','redirect',NULL,'${destination}','302'),(2,'Local','local','${localHtml}',NULL,'302');
    `);
    values = new Map();
    kv = {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => {
        values.set(key, value);
      },
      delete: async (key: string) => {
        values.delete(key);
      },
    } as unknown as KVNamespace;
  });
  afterEach(() => DB.close());
  const call = (method: string, path: string, body?: unknown) =>
    adminRequest(
      `${origin}${path}`,
      {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      },
      { DB, DOMAIN_CONFIG_CACHE: kv, TRACKER_ORIGIN: origin, LANDING_DELIVERY_PUBLISHER: "2" },
    );
  const flow = (mode: "paired" | "independent", selection: "before_click" | "after_click", overrides: Row = {}) => ({
    name: "Deliverable",
    campaign_id: "1",
    state: "active",
    landing_offer_mode: mode,
    offer_selection: selection,
    ...(mode === "independent"
      ? { landing_pool: [{ landing_id: "1" }], offer_pool: [{ offer_id: "1" }] }
      : { rows: [{ landing_id: "1", offer_id: "1", weight: 75, position: 2 }] }),
    ...overrides,
  });
  const latest = (id: string): FlowConfig =>
    JSON.parse(values.get("flows:1")!).find((row: FlowConfig) => row.flowId === id);
  const create = async (body: Row) => {
    const response = await call("POST", "/api/admin/flows", body);
    expect(response.status).toBe(201);
    return ((await response.json()) as { row: Row }).row;
  };
  const captureParentBindings = (pattern: RegExp) => {
    const counts: number[] = [];
    const prepare = DB.prepare;
    DB.prepare = ((sql: string) => {
      const statement = prepare(sql);
      const bind = statement.bind.bind(statement);
      statement.bind = (...params: unknown[]) => {
        if (pattern.test(sql)) counts.push(params.length);
        return bind(...params);
      };
      return statement;
    }) as typeof DB.prepare;
    return counts;
  };
  const seedSharedLocalFlows = (count: number) => {
    for (let index = 0; index < count; index++) {
      const id = 1000 + index;
      DB.raw
        .prepare(
          "INSERT INTO flows(id,campaign_id,name,state,landing_offer_mode,schema_revision) VALUES(?,'1',?,'active','independent',?)",
        )
        .run(id, `Shared ${index}`, `shared-${index}`);
      DB.raw.prepare("INSERT INTO flow_landing_pool(flow_id,landing_id,weight,position) VALUES(?,'2',100,0)").run(id);
      DB.raw.prepare("INSERT INTO flow_offer_pool(flow_id,offer_id,weight,position) VALUES(?,'1',100,0)").run(id);
    }
  };

  it("keeps the final 50-Landing independent Flow write within D1's 100 parameter limit", async () => {
    const prefix = '<a href="{offer}">Continue</a>';
    const largestHtml = prefix + '"'.repeat(1_048_576 - new TextEncoder().encode(prefix).length);
    const landingPool = Array.from({ length: 50 }, (_value, index) => ({ landing_id: String(100 + index) }));
    for (const [index, row] of landingPool.entries())
      DB.raw
        .prepare("INSERT INTO landings(id,name,type,html) VALUES(?,'Pool','local',?)")
        .run(row.landing_id, index === 0 ? largestHtml : localHtml);
    const counts = captureParentBindings(/^INSERT INTO flows\b/);
    await create(flow("independent", "before_click", { landing_pool: landingPool }));
    expect(counts.length).toBeGreaterThan(0);
    expect(Math.max(...counts)).toBeLessThanOrEqual(100);
  });

  it("keeps a multi-Flow Campaign activation write within D1's 100 parameter limit", async () => {
    seedSharedLocalFlows(40);
    DB.raw.exec("UPDATE campaigns SET state='inactive' WHERE id=1");
    const counts = captureParentBindings(/^UPDATE campaigns SET/);
    const response = await call("PUT", "/api/admin/campaigns/1", {
      name: "Activated together",
      state: "active",
      default_offer_id: "1",
    });
    expect(response.status).toBe(200);
    expect(counts.length).toBeGreaterThan(0);
    expect(Math.max(...counts)).toBeLessThanOrEqual(100);
  });

  it("keeps a shared Landing update across many live Flows within D1's 100 parameter limit", async () => {
    seedSharedLocalFlows(40);
    const counts = captureParentBindings(/^UPDATE landings SET/);
    const response = await call("PUT", "/api/admin/landings/2", {
      name: "Shared edited local",
      type: "local",
      html: '<a href="{offer}">Updated</a>',
      state: "active",
    });
    expect(response.status).toBe(200);
    expect(counts.length).toBeGreaterThan(0);
    expect(Math.max(...counts)).toBeLessThanOrEqual(100);
  });

  it("preserves the documented one MiB UTF-8 local HTML boundary without JSON-escape inflation", async () => {
    const prefix = '<a href="{offer}">Continue</a>';
    const html = prefix + '"'.repeat(1_048_576 - new TextEncoder().encode(prefix).length);
    expect(new TextEncoder().encode(html).length).toBe(1_048_576);
    const response = await call("POST", "/api/admin/landings", { name: "Large local", type: "local", html });
    expect(response.status).toBe(201);
    expect(((await response.json()) as { row: Row }).row.html).toBe(html);
    const rejected = await call("POST", "/api/admin/landings", { name: "Too large", type: "local", html: html + "中" });
    expect(rejected.status).toBe(400);
    expect(DB.raw.prepare("SELECT id FROM landings WHERE name='Too large'").all()).toEqual([]);
  });

  it.each(["302", "meta", "js", "double_meta", "without_referrer"])(
    "saves, reopens and copies Redirect subtype %s without HTML",
    async (redirectType) => {
      const body = {
        name: "Copyable",
        type: "redirect",
        state: "active",
        url: destination,
        redirect_type: redirectType,
        html: null,
      };
      const response = await call("POST", "/api/admin/landings", body);
      expect(response.status).toBe(201);
      const { row } = (await response.json()) as { row: Row };
      expect(row).toMatchObject({ type: "redirect", html: null, url: destination, redirect_type: redirectType });
      const reopened = await call("GET", `/api/admin/landings/${row.id}`);
      expect(await reopened.json()).toMatchObject({
        row: { url: destination, redirect_type: redirectType, html: null },
      });
      const copy = await call("POST", "/api/admin/landings", { ...row, name: "Copied" });
      expect(copy.status).toBe(201);
      expect(await copy.json()).toMatchObject({
        row: { name: "Copied", url: destination, redirect_type: redirectType, html: null },
      });
    },
  );

  it.each([
    { type: "redirect", url: destination, html: localHtml },
    { type: "local", url: destination, html: localHtml },
    { type: "redirect", url: null },
    { type: "redirect", url: "javascript:alert(1)" },
    { type: "redirect", url: "https://user:pass@landing.example/" },
    { type: "redirect", url: `${origin}/c/1` },
    { type: "redirect", url: "https://landing.example/?_cta=forged" },
    { type: "redirect", url: "https://{keyword}.example/" },
    { type: "redirect", url: "http://landing.example/" },
    { type: "redirect", url: destination, redirect_type: "invented" },
  ])("rejects an ambiguous or unrunnable Landing variant %j", async (variant) => {
    const response = await call("POST", "/api/admin/landings", { name: "Rejected", ...variant });
    expect(response.status).toBe(400);
    expect(DB.raw.prepare("SELECT id FROM landings WHERE name='Rejected'").all()).toEqual([]);
  });

  it.each(["paired", "independent"] as const)(
    "publishes %s Redirect versions before activation and exposes a v2 live pointer",
    async (mode) => {
      const created = await create(flow(mode, "after_click"));
      const published = latest(String(created.id));
      expect(published).toMatchObject({ flowDeliveryVersion: 2 });
      expect(published.flowVersionId).toMatch(/^[a-f0-9]{64}$/);
      const version = await loadFlowDeliveryVersion(DB, String(created.id), published.flowVersionId!);
      expect(version).toMatchObject({ mode, offerSelection: "after_click" });
      const landingVersionId =
        version!.mode === "paired" ? version!.pairs[0].landingVersionId! : version!.landingPool[0].landingVersionId;
      expect(await loadLandingDeliveryVersion(DB, "1", landingVersionId)).toMatchObject({
        delivery: { kind: "redirect", url: destination },
      });
      expect(
        (await loadLiveClickConfig(DB, "1"))!.flows.find((entry) => entry.flowId === String(created.id)),
      ).toMatchObject({ flowDeliveryVersion: 2, flowVersionId: published.flowVersionId });
    },
  );

  it("keeps duplicate original tuples, row order, fallback and weights in paired After snapshots", async () => {
    const rows = [
      { landing_id: "2", offer_id: "1", weight: 20, position: 2 },
      { landing_id: "2", offer_id: "1", weight: 30, position: 2 },
      { landing_id: "2", offer_id: "2", weight: 50, position: 3 },
      { landing_id: null, offer_id: "2", weight: 5, position: 4 },
    ];
    const created = await create(flow("paired", "after_click", { rows }));
    const saved = latest(String(created.id));
    const version = await loadFlowDeliveryVersion(DB, String(created.id), saved.flowVersionId!);
    expect(version!.mode).toBe("paired");
    if (version!.mode !== "paired") throw new Error("Expected paired delivery");
    expect(version!.pairs.map((row) => [row.rowId, row.landingId, row.offerId, row.weight, row.position])).toEqual([
      ["row:0", "2", "1", 20, 2],
      ["row:1", "2", "1", 30, 2],
      ["row:2", "2", "2", 50, 3],
      ["row:3", "", "2", 5, 4],
    ]);
    const clone = await create(flow("paired", "after_click", { name: "Imported copy", rows }));
    expect(clone.schema_revision).not.toBe(created.schema_revision);
    const copied = latest(String(clone.id));
    expect(copied.flowVersionId).not.toBe(saved.flowVersionId);
    expect((await loadFlowDeliveryVersion(DB, String(clone.id), copied.flowVersionId!))!.mode).toBe("paired");
  });

  describe("paired row ordering before leased KV publication", () => {
    const scenarios = [
      {
        name: "reversed positions",
        rows: [
          { landing_id: "2", offer_id: "1", weight: 100, position: 2 },
          { landing_id: "2", offer_id: "2", weight: 100, position: 1 },
        ],
        expected: [
          ["row:0", "2", "2", 100, 1],
          ["row:1", "2", "1", 100, 2],
        ],
      },
      {
        name: "zero-weight slots, duplicate tuples and tied positions",
        rows: [
          { landing_id: "2", offer_id: "1", weight: 20, position: 3 },
          { landing_id: "2", offer_id: "2", weight: 0, position: 1 },
          { landing_id: "2", offer_id: "2", weight: 40, position: 2 },
          { landing_id: "2", offer_id: "1", weight: 30, position: 2 },
          { landing_id: "2", offer_id: "1", weight: 30, position: 2 },
        ],
        expected: [
          ["row:1", "2", "2", 40, 2],
          ["row:2", "2", "1", 30, 2],
          ["row:3", "2", "1", 30, 2],
          ["row:4", "2", "1", 20, 3],
        ],
      },
    ];
    it.each(
      scenarios.flatMap((scenario) => (["create", "update"] as const).map((operation) => ({ ...scenario, operation }))),
    )("keeps $operation immediately readable with $name while the KV lease is busy", async (scenario) => {
      const previous =
        scenario.operation === "update"
          ? await create(flow("paired", "after_click", { rows: [{ landing_id: "2", offer_id: "1" }] }))
          : null;
      const previousKv = values.get("flows:1");
      const historyBefore = Number(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_flow_versions").get().n);
      DB.raw.exec(
        "UPDATE flow_campaign_publications SET lease_token='busy',lease_until='2099-01-01' WHERE campaign_id='1'",
      );
      const response = await call(
        previous ? "PUT" : "POST",
        previous ? `/api/admin/flows/${previous.id}` : "/api/admin/flows",
        flow("paired", "after_click", {
          rows: scenario.rows,
          ...(previous ? { schema_revision: previous.schema_revision } : {}),
        }),
      );
      expect(response.status).toBe(previous ? 200 : 201);
      const { row } = (await response.json()) as { row: Row };
      expect(values.get("flows:1")).toBe(previousKv);
      expect(
        DB.raw.prepare("SELECT lease_token FROM flow_campaign_publications WHERE campaign_id='1'").get(),
      ).toMatchObject({ lease_token: "busy" });
      expect(Number(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_flow_versions").get().n)).toBe(historyBefore + 1);
      const live = await loadLiveClickConfig(DB, "1");
      const saved = live!.flows.find((entry) => entry.flowId === String(row.id));
      expect(saved).toMatchObject({ flowDeliveryVersion: 2, schemaRevision: row.schema_revision });
      const version = await loadFlowDeliveryVersion(DB, String(row.id), saved!.flowVersionId!);
      expect(version!.mode).toBe("paired");
      if (version!.mode !== "paired") throw new Error("Expected paired delivery");
      expect(
        version!.pairs.map((pair) => [pair.rowId, pair.landingId, pair.offerId, pair.weight, pair.position]),
      ).toEqual(scenario.expected);
    });
  });

  it("preserves legacy paired Before arbitrary HTML and empty HTML fallback without requiring controlled CTA", async () => {
    DB.raw.exec("UPDATE landings SET html='<p>Legacy existing links</p>' WHERE id=2");
    const created = await create(flow("paired", "before_click", { rows: [{ landing_id: "2", offer_id: "1" }] }));
    const first = latest(String(created.id));
    expect(first.flowVersionId ?? null).toBeNull();
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_landing_delivery_versions").get().n).toBe(0);
    const response = await call("PUT", "/api/admin/landings/2", {
      name: "Local",
      type: "local",
      html: "",
      state: "active",
    });
    expect(response.status).toBe(200);
    expect(latest(String(created.id)).flowVersionId ?? null).toBeNull();
  });

  // Runtime preparation needs a Campaign context to build the immutable version. Preparing only
  // `next.campaign_id` (the derived mirror) scoped the whole anti-loop boundary to one arbitrary
  // Campaign: a Flow attached to a second Campaign was saved without that Campaign's own domain
  // being consulted, so its Landing could Redirect straight back into it.
  it("validates every Campaign a shared Flow is attached to, not just the mirror", async () => {
    const created = await create(flow("paired", "after_click"));
    DB.raw.exec(
      "INSERT INTO campaigns(id,name,state,default_offer_id) VALUES(2,'Second','active','1');" +
        "INSERT INTO domains(id,hostname,status) VALUES(1,'landing.example','active');" +
        "UPDATE campaigns SET domain_id='1' WHERE id=2",
    );
    await attachFlows(DB, String(created.id), ["1", "2"]);
    // Campaign 1 — the mirror owner and the only Campaign the old code prepared — has no domain,
    // so its own preparation accepts the Redirect destination it shares with Campaign 2.
    expect(DB.raw.prepare("SELECT campaign_id FROM flows WHERE id=?").get(Number(created.id))).toEqual({
      campaign_id: "1",
    });
    const response = await call("PUT", `/api/admin/flows/${created.id}`, {
      ...flow("paired", "after_click"),
      schema_revision: created.schema_revision,
    });
    // A caller mistake, not a fault: the response names the Campaign whose own domain is at stake.
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringContaining("Campaign 2") });
    expect(DB.raw.prepare("SELECT schema_revision FROM flows WHERE id=?").get(Number(created.id))).toEqual({
      schema_revision: created.schema_revision,
    });
    expect(DB.raw.prepare("SELECT name FROM landings WHERE id=1").get()).toEqual({ name: "External" });
  });

  it("retains the v1 independent local contract while new delivery versions coexist", async () => {
    const created = await create(flow("independent", "after_click", { landing_pool: [{ landing_id: "2" }] }));
    const first = latest(String(created.id));
    expect(await loadFlowRuntimeVersion(DB, String(created.id), first.flowVersionId!)).toMatchObject({ v: 1 });
    await create(flow("paired", "after_click", { rows: [{ landing_id: "2", offer_id: "1" }] }));
    expect(
      (await loadLiveClickConfig(DB, "1"))!.flows.find((row) => row.flowId === String(created.id))!.flowVersionId,
    ).toBe(first.flowVersionId);
  });

  it("prepares a changed Redirect before UPDATE, even while KV publication is leased", async () => {
    const created = await create(flow("paired", "after_click"));
    const first = latest(String(created.id));
    DB.raw.exec(
      "UPDATE flow_campaign_publications SET lease_token='busy',lease_until='2099-01-01' WHERE campaign_id='1'",
    );
    const response = await call("PUT", "/api/admin/landings/1", {
      name: "External",
      type: "redirect",
      url: "https://landing.example/new",
      redirect_type: "double_meta",
      html: null,
      state: "active",
    });
    expect(response.status).toBe(200);
    expect(latest(String(created.id)).flowVersionId).toBe(first.flowVersionId);
    const live = (await loadLiveClickConfig(DB, "1"))!.flows.find((row) => row.flowId === String(created.id))!;
    expect(live.flowVersionId).not.toBe(first.flowVersionId);
    const version = await loadFlowDeliveryVersion(DB, live.flowId, live.flowVersionId!);
    if (version!.mode !== "paired") throw new Error("Expected paired delivery");
    expect(await loadLandingDeliveryVersion(DB, "1", version!.pairs[0].landingVersionId!)).toMatchObject({
      delivery: { url: "https://landing.example/new", redirectType: "double_meta" },
    });
    expect(await loadFlowDeliveryVersion(DB, first.flowId, first.flowVersionId!)).not.toBeNull();
  });

  it("rejects a Landing update raced by another delivery edit without overwriting the winner", async () => {
    await create(flow("paired", "after_click"));
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("UPDATE landings SET")) {
        injected = true;
        DB.raw.exec("UPDATE landings SET url='https://landing.example/winner',redirect_type='js' WHERE id=1");
      }
      return prepare(sql);
    }) as typeof DB.prepare;
    const response = await call("PUT", "/api/admin/landings/1", {
      name: "Stale",
      type: "redirect",
      url: "https://landing.example/stale",
      redirect_type: "meta",
      html: null,
      state: "active",
    });
    expect(response.status).toBe(409);
    expect(DB.raw.prepare("SELECT name,url,redirect_type FROM landings WHERE id=1").get()).toEqual({
      name: "External",
      url: "https://landing.example/winner",
      redirect_type: "js",
    });
  });

  it("pins Campaign fallback while preparing a paired Landing-dependent publication", async () => {
    await create(flow("paired", "after_click", { rows: [{ landing_id: "1", offer_id: null }] }));
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("INSERT INTO runtime_landing_delivery_versions")) {
        injected = true;
        DB.raw.exec("UPDATE campaigns SET default_offer_id='2' WHERE id=1");
      }
      return prepare(sql);
    }) as typeof DB.prepare;
    const response = await call("PUT", "/api/admin/landings/1", {
      name: "Stale",
      type: "redirect",
      url: "https://landing.example/stale",
      redirect_type: "meta",
      html: null,
      state: "active",
    });
    expect(response.status).toBe(409);
    expect(DB.raw.prepare("SELECT name,url FROM landings WHERE id=1").get()).toEqual({
      name: "External",
      url: destination,
    });
  });

  it("does not publish stale configuration after changing a Landing subtype or Campaign fallback behind a stored v2 version", async () => {
    const created = await create(flow("paired", "after_click", { rows: [{ landing_id: "1", offer_id: null }] }));
    await syncCampaignFlows(kv, DB, "1");
    DB.raw.exec("UPDATE landings SET redirect_type='js' WHERE id=1");
    await expect(loadLiveClickConfig(DB, "1")).rejects.toThrow(/immutable runtime|delivery/i);
    DB.raw.exec(
      "UPDATE landings SET redirect_type='302' WHERE id=1; UPDATE campaigns SET default_offer_id='2' WHERE id=1",
    );
    await expect(loadLiveClickConfig(DB, "1")).rejects.toThrow(/immutable runtime|delivery/i);
    expect(DB.raw.prepare("SELECT name FROM flows WHERE id=?").get(created.id)).toEqual({ name: "Deliverable" });
  });

  it("rejects editing a Campaign domain to become an active paired Redirect destination", async () => {
    DB.raw.exec(
      "INSERT INTO domains(id,hostname,status) VALUES(1,'campaign.example','active'); UPDATE campaigns SET domain_id='1' WHERE id=1",
    );
    await create(flow("paired", "after_click"));
    const response = await call("PUT", "/api/admin/domains/1", { hostname: "landing.example", status: "active" });
    expect(response.status).toBe(400);
    expect(DB.raw.prepare("SELECT hostname FROM domains WHERE id=1").get()).toEqual({ hostname: "campaign.example" });
  });

  it("keeps one MiB HTML activation guard bindings below D1's string limit", async () => {
    const prefix = '<a href="{offer}">Continue</a>';
    const html = prefix + '"'.repeat(1_048_576 - new TextEncoder().encode(prefix).length);
    DB.raw.prepare("UPDATE landings SET html=? WHERE id=2").run(html);
    const guard = await independentLandingGuard(DB, ["2"]);
    if ("error" in guard) throw new Error(guard.error);
    const largest = Math.max(
      ...guard.params
        .filter((value): value is string => typeof value === "string")
        .map((value) => new TextEncoder().encode(value).length),
    );
    expect(largest).toBeLessThanOrEqual(2_000_000);
    expect(DB.raw.prepare(`SELECT ${guard.sql} AS valid`).get(...guard.params).valid).toBe(1);
  });

  it("does not require an unused top-level Redirect to execute overridden local Before pairs", async () => {
    DB.raw.exec(
      "INSERT INTO flows(id,campaign_id,name,state,landing_id,offer_id,landing_offer_mode,offer_selection) VALUES(1,'1','Legacy','active','1','1','paired','before_click'); INSERT INTO flow_schema_rows(flow_id,landing_id,offer_id,weight,position) VALUES(1,'2','1',100,0)",
    );
    await syncCampaignFlows(kv, DB, "1");
    const live = await loadLiveClickConfig(DB, "1");
    expect(live!.flows[0].flowVersionId ?? null).toBeNull();
  });

  it("does not guard an unrelated Flow when every positive paired row overrides its top-level Landing", async () => {
    DB.raw.exec(
      "INSERT INTO flows(id,campaign_id,name,state,landing_id,offer_id,landing_offer_mode,offer_selection) VALUES(1,'1','Overridden','active','1','1','paired','before_click'); INSERT INTO flow_schema_rows(flow_id,landing_id,offer_id,weight,position) VALUES(1,'2','1',100,0)",
    );
    const guard = await prepareLandingRuntimeUpdate(
      DB,
      "1",
      {
        name: "Edited unused Landing",
        type: "redirect",
        html: null,
        url: "https://landing.example/new",
        redirect_type: "302",
      },
      { trackerOrigin: origin },
    );
    DB.raw.exec("UPDATE flows SET name='Unrelated edit' WHERE id=1");
    expect(DB.raw.prepare(`SELECT ${guard.sql} AS valid`).get(...guard.params).valid).toBe(1);
  });
});
