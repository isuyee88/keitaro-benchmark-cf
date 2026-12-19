import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { drainPostbackOutbox } from "../lib/postback-outbox";
import { defaultSettings, type ConversionType } from "../lib/settings";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import type { Env } from "../types";

const SECRET = "conversion-type-outbound-test-secret";
const KEY = "conversion-type-outbound-test-key";

describe("Conversion Type traffic-source switch across real HTTP, Settings and SQLite", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  let env: Env;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    db = await createTestD1();
    db.exec("INSERT INTO sources(id,name,s2s_postback) VALUES(7,'Source','https://source.example/pb?status={status}')");
    db.exec("INSERT INTO campaigns(id,name) VALUES(31,'Campaign')");
    const cache = new Map<string, string>();
    env = {
      ENVIRONMENT: "test",
      DB: db,
      CLICK_TOKEN_SECRET: SECRET,
      POSTBACK_KEY: KEY,
      DOMAIN_CONFIG_CACHE: {
        get: async (key: string) => cache.get(key) ?? null,
        put: async (key: string, value: string) => {
          cache.set(key, value);
        },
      },
      POSTBACK_RATE_LIMITER: { limit: async () => ({ success: true }) },
    } as unknown as Env;
    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    db.close();
  });

  const api = (path: string, method = "GET", body?: unknown) =>
    adminRequest(
      path,
      {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env as unknown as Record<string, unknown>,
    );

  async function types(patches: Record<string, Partial<ConversionType>> = {}, extra: ConversionType[] = []) {
    const defaults = defaultSettings("conversion_types") as { items: ConversionType[] };
    const items = [...defaults.items.map((item) => ({ ...item, ...patches[item.id] })), ...extra];
    const saved = await api("/api/admin/settings/conversion_types", "PUT", { items });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ ok: true, value: { items } });
    return items;
  }

  async function postback(
    id: string,
    status?: string,
    transport = "GET",
    revenue = 2,
    envOverride: Record<string, unknown> = {},
  ) {
    const token = await createCt3().sign(
      {
        clickId: `${id}-click`,
        campaignId: "31",
        sourceId: "7",
        offerId: "",
        flowId: "",
        landingId: "",
        variant: "",
        // ct3 has a 7-day TTL: sign relative to now so the fixture cannot expire.
        issuedAt: new Date().toISOString(),
      },
      SECRET,
    );
    const payload = { clickId: token, conversionId: id, ...(status === undefined ? {} : { status }), revenue };
    const bindings = { ...env, ...envOverride } as unknown as Env;
    if (transport === "JSON")
      return app.request(
        "/api/postback",
        {
          method: "POST",
          headers: { "x-postback-key": KEY, "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
        bindings,
      );
    const query = new URLSearchParams(Object.entries(payload).map(([key, value]) => [key, String(value)]));
    if (transport === "FORM")
      return app.request(
        "/api/postback",
        {
          method: "POST",
          headers: { "x-postback-key": KEY, "content-type": "application/x-www-form-urlencoded" },
          body: query,
        },
        bindings,
      );
    return app.request(`/api/postback?${query}`, { headers: { "x-postback-key": KEY } }, bindings);
  }

  const queued = () =>
    db.raw.prepare("SELECT conversion_id,entity_type,url,target_index FROM postback_outbox ORDER BY id").all();

  it("honors the existing default false switches even before Settings has been saved", async () => {
    expect((await postback("default-disabled", "approved")).status).toBe(200);
    expect(db.raw.prepare("SELECT conversion_type FROM conversions").get()).toEqual({ conversion_type: "sale" });
    expect(queued()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["GET", "JSON", "FORM"])(
    "%s preserves a disabled type conversion but creates no Source delivery",
    async (transport) => {
      await types({ sale: { sendPostback: false } });
      const response = await postback(`disabled-${transport}`, "APPROVED", transport);
      expect(response.status).toBe(200);
      expect(db.raw.prepare("SELECT conversion_type,status_raw,revenue FROM conversions").get()).toEqual({
        conversion_type: "sale",
        status_raw: "APPROVED",
        revenue: 2,
      });
      expect(queued()).toEqual([]);
      expect(await drainPostbackOutbox(db)).toMatchObject({ attempted: 0 });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("allows an enabled type only when the Source status scope also matches", async () => {
    await types({ sale: { sendPostback: true }, lead: { sendPostback: true } });
    db.exec("UPDATE sources SET s2s_statuses='[\"sale\"]' WHERE id=7");
    expect((await postback("enabled", "approved")).status).toBe(200);
    expect((await postback("scoped-out", "lead")).status).toBe(200);
    expect(queued()).toEqual([expect.objectContaining({ conversion_id: "enabled", entity_type: "source_id" })]);
    expect(await drainPostbackOutbox(db)).toMatchObject({ attempted: 1, delivered: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not gate an explicit Campaign target or fall back to Source when its status is excluded", async () => {
    await types({ sale: { sendPostback: false } });
    const target = [{ name: "Campaign target", value: "https://campaign.example/pb", statuses: ["sale"] }];
    await db.prepare("UPDATE campaigns SET s2s_postbacks=? WHERE id=31").bind(JSON.stringify(target)).run();
    expect((await postback("campaign", "approved")).status).toBe(200);
    expect((await postback("campaign-excluded", "lead")).status).toBe(200);
    expect(queued()).toEqual([expect.objectContaining({ conversion_id: "campaign", entity_type: "campaign_id" })]);
  });

  // 默认允许缺 status（按 sale 入账），不再因 status 字段缺失丢转化；显式 ignore 仍可回滚。
  it("stores a postback without status by default as sale (no conversion lost)", async () => {
    await types({ sale: { sendPostback: false } });
    const response = await postback("missing-status");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, status: 200 });
    expect(db.raw.prepare("SELECT conversion_type FROM conversions").get()).toEqual({ conversion_type: "sale" });
    expect(db.raw.prepare("SELECT category, action FROM admin_logs WHERE action='ignored'").all()).toEqual([]);
    expect(queued()).toEqual([]);
  });

  // 旧行为保留在 POSTBACK_STATUS_MODE=allow 回滚开关下（缺 status → 内置默认 sale 类型）。
  it("restores the legacy missing-status → sale path when POSTBACK_STATUS_MODE=allow", async () => {
    await types({ sale: { sendPostback: false } });
    const response = await postback("missing-status-allow", undefined, "GET", 2, { POSTBACK_STATUS_MODE: "allow" });
    expect(response.status).toBe(200);
    expect(db.raw.prepare("SELECT conversion_type FROM conversions").get()).toEqual({ conversion_type: "sale" });
    expect(queued()).toEqual([]);
  });

  it("uses the persisted built-in type when a partner value only matches the legacy status rules", async () => {
    await types({ sale: { sendPostback: false } });
    expect(
      (await postback("legacy-sale", "purchase-confirmed", "GET", 2, { POSTBACK_STATUS_MODE: "allow" })).status,
    ).toBe(200);
    expect(db.raw.prepare("SELECT conversion_type FROM conversions").get()).toEqual({ conversion_type: "sale" });
    expect(queued()).toEqual([]);
  });

  it("stores unconfigured partner statuses as custom by default while an aliased custom type applies its switch", async () => {
    await types({}, [
      {
        id: "confirmed",
        name: "Confirmed",
        values: ["partner-ok"],
        sendPostback: false,
        includeInConversions: true,
        includeInRevenue: true,
        nextStatuses: [],
      },
    ]);
    expect((await postback("custom-disabled", "PARTNER-OK")).status).toBe(200);
    const unmapped = await postback("unmapped-event", "unmapped-event");
    expect(unmapped.status).toBe(200);
    expect(await unmapped.json()).toMatchObject({ ok: true, status: 200 });
    expect(
      db.raw.prepare("SELECT conversion_type FROM conversions WHERE conversion_id='custom-disabled'").get(),
    ).toEqual({ conversion_type: "confirmed" });
    expect(
      db.raw.prepare("SELECT conversion_type FROM conversions WHERE conversion_id='unmapped-event'").get(),
    ).toEqual({ conversion_type: "custom" });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM conversions").get()).toEqual({ count: 2 });
    expect(queued()).toEqual([expect.objectContaining({ conversion_id: "unmapped-event", entity_type: "source_id" })]);
  });

  it("applies the same switch to real imported rows and never creates Source requests for disabled rows", async () => {
    await types({ sale: { sendPostback: false }, lead: { sendPostback: true } });
    const rows = [
      {
        conversionId: "import-disabled",
        clickId: "import-one",
        sourceId: "7",
        campaignId: "31",
        status: "approved",
        revenue: 0,
      },
      {
        conversionId: "import-enabled",
        clickId: "import-two",
        sourceId: "7",
        campaignId: "31",
        status: "lead",
        revenue: 0,
      },
    ];
    const imported = await api("/api/admin/conversions/import", "POST", { rows });
    expect(imported.status).toBe(200);
    expect(await imported.json()).toMatchObject({ inserted: 2, failed: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM conversions").get()).toEqual({ count: 2 });
    expect(queued()).toEqual([expect.objectContaining({ conversion_id: "import-enabled" })]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await (await api("/api/admin/conversions/import", "POST", { rows })).json()).toMatchObject({
      inserted: 0,
      skipped: 2,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not backfill disabled versions on replay, but queues a later changed allowed version", async () => {
    await types({ sale: { sendPostback: false } });
    expect((await postback("versioned", "approved")).status).toBe(200);
    expect(queued()).toEqual([]);
    await types({ sale: { sendPostback: true } });
    expect(await (await postback("versioned", "approved")).json()).toMatchObject({ meta: { changes: 0 } });
    expect(queued()).toEqual([]);
    expect(await (await postback("versioned", "approved", "GET", 3)).json()).toMatchObject({ meta: { changes: 1 } });
    expect(queued()).toEqual([expect.objectContaining({ conversion_id: "versioned", target_index: 16 })]);
    await types({ sale: { sendPostback: false } });
    expect(await (await postback("versioned", "approved", "GET", 4)).json()).toMatchObject({ meta: { changes: 1 } });
    expect(queued()).toHaveLength(1);
    expect(db.raw.prepare("SELECT revenue,outbound_version FROM conversions").get()).toEqual({
      revenue: 4,
      outbound_version: 2,
    });
  });

  it("keeps already captured jobs deliverable after the type switch and Source URL change", async () => {
    await types({ sale: { sendPostback: true } });
    expect((await postback("captured", "approved")).status).toBe(200);
    await types({ sale: { sendPostback: false } });
    db.exec("UPDATE sources SET s2s_postback='https://new-source.example/pb' WHERE id=7");
    expect(await drainPostbackOutbox(db)).toMatchObject({ attempted: 1, delivered: 1 });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("https://source.example/pb?status=sale", expect.anything());
  });
});
