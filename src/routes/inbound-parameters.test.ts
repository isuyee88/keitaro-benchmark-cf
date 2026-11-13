import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { createCt3 } from "../lib/ct3";
import { app } from "../app";
import { loadSourceInboundAliases } from "../lib/source-config";

describe("Source and Campaign inbound map storage to real click decision", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let values: Map<string, string>;
  let env: Record<string, unknown>;
  beforeEach(async () => {
    DB = await createTestD1();
    values = new Map();
    env = {
      DB,
      ENVIRONMENT: "test",
      CLICK_TOKEN_SECRET: "inbound-map-secret",
      CLICK_TOKEN_SECRET_PREVIOUS: "prior",
      CLICK_AE: { writeDataPoint: vi.fn() },
      DOMAIN_CONFIG_CACHE: {
        get: async (key: string) => values.get(key) ?? null,
        put: async (key: string, value: string) => {
          values.set(key, value);
        },
        delete: async (key: string) => {
          values.delete(key);
        },
      },
      UNIQUE_DO: { idFromName: vi.fn(), get: () => ({ isUnique: async () => ({ isUnique: true }) }) },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    DB.close();
  });
  const post = (path: string, body: unknown) =>
    adminRequest(
      path,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      env,
    );

  it("saves map objects, independently reads JSON text and consumes published aliases in filter and output", async () => {
    const source = await post("/api/admin/sources", {
      name: "Source",
      inbound_parameters: { external_id: ["partner"], keyword: ["source_kw"] },
    });
    expect(source.status).toBe(201);
    const sourceRow = ((await source.json()) as any).row;
    const campaign = await post("/api/admin/campaigns", {
      name: "Campaign",
      default_source_id: sourceRow.id,
      inbound_parameters: { keyword: ["campaign_kw"] },
      parameters: JSON.stringify([{ name: "q", value: "{keyword}" }]),
    });
    expect(campaign.status).toBe(201);
    const campaignRow = ((await campaign.json()) as any).row;
    const get = await adminRequest(`/api/admin/campaigns/${campaignRow.id}`, {}, env);
    expect(((await get.json()) as any).row.inbound_parameters).toBe('{"keyword":["campaign_kw"]}');
    expect(JSON.parse(values.get(`source:${sourceRow.id}`)!)).toMatchObject({
      inboundAliases: { external_id: ["partner"] },
    });
    const filters = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [
        { type: "keyword", values: ["campaign"], mode: "IS", valueMode: "OR" },
        { type: "external_id", values: ["click-123"], mode: "IS", valueMode: "OR" },
      ],
    });
    const flow = await post("/api/admin/flows", {
      name: "Flow",
      campaign_id: campaignRow.id,
      direct_url: "https://destination.example/",
      filters,
    });
    expect(flow.status).toBe(201);
    const flowRow = ((await flow.json()) as any).row;
    const fallback = await post("/api/admin/flows", {
      name: "Unmatched traffic fallback",
      campaign_id: campaignRow.id,
      is_default: 1,
      direct_url: "https://fallback.example/",
    });
    expect(fallback.status).toBe(201);
    const activated = await adminRequest(
      `/api/admin/campaigns/${campaignRow.id}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...campaignRow, state: "active" }),
      },
      env,
    );
    expect(activated.status, await activated.text()).toBe(200);
    const token = await createCt3().sign(
      {
        clickId: "seed",
        campaignId: campaignRow.id,
        offerId: "",
        flowId: "",
        landingId: "",
        variant: "v1",
        issuedAt: new Date().toISOString(),
      },
      "inbound-map-secret",
    );
    const response = await app.request(
      `/c/${token}?campaign_kw=campaign&source_kw=source&keyword=canonical&partner=click-123`,
      { headers: { "user-agent": "Mozilla/5.0" } },
      env,
    );
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).searchParams.get("q")).toBe("campaign");
    expect((env.CLICK_AE as any).writeDataPoint.mock.calls[0][0].blobs[2]).toBe(flowRow.id);
    expect(
      (await DB.prepare("SELECT inbound_parameters FROM sources WHERE id=?").bind(sourceRow.id).first())
        ?.inbound_parameters,
    ).toBe(sourceRow.inbound_parameters);
  });

  it.each(["campaigns", "sources"])("rejects invalid aliases before writing %s", async (entity) => {
    const response = await post(`/api/admin/${entity}`, {
      name: "Invalid",
      inbound_parameters: { external_id: ["__proto__"] },
    });
    expect(response.status).toBe(400);
    expect((await DB.prepare(`SELECT COUNT(*) AS n FROM ${entity}`).first())?.n).toBe(0);
  });

  async function mappedSource() {
    const response = await post("/api/admin/sources", {
      name: "Lifecycle Source",
      inbound_parameters: { external_id: ["partner"] },
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as any).row;
  }

  it("invalidates aliases on archive and republishes them on restore", async () => {
    const row = await mappedSource();
    const kv = env.DOMAIN_CONFIG_CACHE as KVNamespace;
    expect(await loadSourceInboundAliases(kv, row.id)).toEqual({ external_id: ["partner"] });
    const archived = await adminRequest(`/api/admin/sources/${row.id}`, { method: "DELETE" }, env);
    expect(archived.status).toBe(200);
    expect(
      (await DB.prepare("SELECT archived_at FROM sources WHERE id=?").bind(row.id).first())?.archived_at,
    ).toBeTruthy();
    expect(await loadSourceInboundAliases(kv, row.id)).toEqual({});
    const restored = await post(`/api/admin/archive/sources/${row.id}/restore`, {});
    expect(restored.status).toBe(200);
    expect(await loadSourceInboundAliases(kv, row.id)).toEqual({ external_id: ["partner"] });
  });

  it("restores aliases even when only an archived tombstone remains", async () => {
    const row = await mappedSource();
    expect((await adminRequest(`/api/admin/sources/${row.id}`, { method: "DELETE" }, env)).status).toBe(200);
    values.set(`source:${row.id}`, JSON.stringify({ sourceId: row.id, status: "archived", inboundAliases: {} }));
    expect((await post(`/api/admin/archive/sources/${row.id}/restore`, {})).status).toBe(200);
    expect(await loadSourceInboundAliases(env.DOMAIN_CONFIG_CACHE as KVNamespace, row.id)).toEqual({
      external_id: ["partner"],
    });
  });

  it("recovers active aliases from D1 after KV expiry without another Source save", async () => {
    const row = await mappedSource();
    // A naturally expired KV entry is absent; DB is still the authoritative active Source.
    values.delete(`source:${row.id}`);
    expect(await DB.prepare("SELECT status, archived_at FROM sources WHERE id=?").bind(row.id).first()).toEqual({
      status: "active",
      archived_at: null,
    });
    expect(await loadSourceInboundAliases(env.DOMAIN_CONFIG_CACHE as KVNamespace, row.id, DB)).toEqual({
      external_id: ["partner"],
    });
  });

  it("never reloads archived or paused Source aliases from D1", async () => {
    const row = await mappedSource();
    const kv = env.DOMAIN_CONFIG_CACHE as KVNamespace;
    await DB.prepare("UPDATE sources SET status='paused' WHERE id=?").bind(row.id).run();
    values.delete(`source:${row.id}`);
    expect(await loadSourceInboundAliases(kv, row.id, DB)).toEqual({});
    await DB.prepare("UPDATE sources SET status='active', archived_at=? WHERE id=?")
      .bind(new Date().toISOString(), row.id)
      .run();
    expect(await loadSourceInboundAliases(kv, row.id, DB)).toEqual({});
  });

  it("cannot overwrite a newer Source archive with a late click read-through", async () => {
    const row = await mappedSource();
    values.delete(`source:${row.id}`);
    const stale = await DB.prepare("SELECT id,status,archived_at,inbound_parameters FROM sources WHERE id=?")
      .bind(row.id)
      .first();
    let announce!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      announce = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const delayedDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            announce();
            await held;
            return stale;
          },
        }),
      }),
    };
    const read = loadSourceInboundAliases(env.DOMAIN_CONFIG_CACHE as KVNamespace, row.id, delayedDb as never);
    await started;
    try {
      expect((await adminRequest(`/api/admin/sources/${row.id}`, { method: "DELETE" }, env)).status).toBe(200);
    } finally {
      release();
    }
    await read;
    expect(JSON.parse(values.get(`source:${row.id}`)!).status).toBe("archived");
    expect(await loadSourceInboundAliases(env.DOMAIN_CONFIG_CACHE as KVNamespace, row.id, DB)).toEqual({});
  });
});
