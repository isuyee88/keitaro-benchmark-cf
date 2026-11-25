import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { drainPostbackOutbox } from "../lib/postback-outbox";
import { conversionTypesSchema } from "../lib/settings";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";
import type { Env } from "../types";

const SECRET = "source-scope-test-secret";
const KEY = "source-scope-test-key";

describe("Source S2S status scope across real HTTP and SQLite", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  let env: Env;
  beforeEach(async () => {
    db = await createTestD1();
    env = {
      ENVIRONMENT: "test",
      DB: db,
      CLICK_TOKEN_SECRET: SECRET,
      POSTBACK_KEY: KEY,
      DOMAIN_CONFIG_CACHE: { get: async () => null, put: async () => undefined },
      POSTBACK_RATE_LIMITER: { limit: async () => ({ success: true }) },
    } as unknown as Env;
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

  it("creates, reads, changes and clears the scope without altering the existing Source URL", async () => {
    const created = await api("/api/admin/sources", "POST", {
      name: "Scoped Source",
      s2s_postback: "https://source.example/pb",
      s2s_statuses: '["sale","lead"]',
    });
    expect(created.status).toBe(201);
    const { row } = (await created.json()) as { row: { id: string; s2s_statuses: string } };
    expect(row.s2s_statuses).toBe('["sale","lead"]');
    const path = `/api/admin/sources/${row.id}`;
    expect(await (await api(path)).json()).toMatchObject({ row: { s2s_statuses: '["sale","lead"]' } });
    expect((await api(path, "PUT", { ...row, s2s_statuses: '["rejected"]' })).status).toBe(200);
    expect(await (await api(path)).json()).toMatchObject({
      row: { s2s_statuses: '["rejected"]', s2s_postback: "https://source.example/pb" },
    });
    expect((await api(path, "PUT", { ...row, s2s_statuses: null })).status).toBe(200);
    expect(await (await api(path)).json()).toMatchObject({ row: { s2s_statuses: null } });
    expect((await api(path, "PUT", { ...row, s2s_statuses: '["custom"]' })).status).toBe(400);
    expect(await (await api(path)).json()).toMatchObject({ row: { s2s_statuses: null } });
  });

  it("delivers the mapped Source status once for a real click and identical callback replay", async () => {
    const conversionTypes = conversionTypesSchema.parse({}).items.map((type) => ({ ...type, sendPostback: true }));
    env.DOMAIN_CONFIG_CACHE = {
      get: async (key: string) => (key === "settings:runtime:v1:test" ? JSON.stringify({ conversionTypes }) : null),
      put: async () => undefined,
    } as unknown as Env["DOMAIN_CONFIG_CACHE"];
    db.exec(`INSERT INTO sources(id,name,s2s_postback,s2s_statuses,s2s_status_mapping)
      VALUES(7,'Source','https://source.example/pb?status={status:mapping}&tid={conversion_id}','["sale"]','{"sale":"converted"}');
      INSERT INTO offers(id,name,url) VALUES(4,'Offer','https://offer.example/');
      INSERT INTO campaigns(id,name,state,default_source_id,default_offer_id) VALUES(1,'Campaign','active','7','4');`);
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    env.UNIQUE_DO = {
      idFromName: () => ({}),
      get: () => ({ isUnique: async () => ({ isUnique: true }) }),
    } as unknown as Env["UNIQUE_DO"];
    const attribution = new Map<string, { clickId: string }>();
    env.CLICK_CONTEXT_DO = {
      idFromName: () => "attribution",
      get: () => ({
        putAttribution: async (record: { clickId: string }) => {
          attribution.set(record.clickId, record);
          return "captured";
        },
        getAttribution: async (clickId: string) =>
          attribution.has(clickId) ? { status: "captured", record: attribution.get(clickId) } : { status: "pending" },
      }),
    } as unknown as Env["CLICK_CONTEXT_DO"];
    env.CLICK_AE = { writeDataPoint: vi.fn() };
    const click = await app.request("https://tracker.example/c/1", {}, env);
    expect(click.status).toBe(302);
    const redirect = new URL(click.headers.get("location")!);
    expect(redirect.origin).toBe("https://offer.example");
    const subid = redirect.searchParams.get("subid")!;
    const clickId = decodeOutboundSubIdToUuid(subid);
    expect(clickId).toBeTruthy();
    const stored = [...attribution.values()][0];
    expect(stored).toMatchObject({ clickId, campaignId: "1", offerId: "4", sourceId: "7" });

    // 真实联盟链路回传的是出站短引用；由 postback 解析回 clickId。
    const query = new URLSearchParams({ clickId: subid, conversionId: "source-flow-sale", status: "approved" });
    for (const inserted of [true, false]) {
      const response = await app.request(`/api/postback?${query}`, { headers: { "x-postback-key": KEY } }, env);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ meta: { inserted, clickId } });
      await drainPostbackOutbox(db);
    }
    expect(
      (
        await db
          .prepare("SELECT conversion_id, click_id, offer_id, source_id, status, conversion_type FROM conversions")
          .all()
      ).results,
    ).toEqual([
      {
        conversion_id: "source-flow-sale",
        click_id: clickId,
        offer_id: "4",
        source_id: "7",
        status: "approved",
        conversion_type: "sale",
      },
    ]);
    expect((await db.prepare("SELECT state, attempts FROM postback_outbox").all()).results).toEqual([
      { state: "delivered", attempts: 1 },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const delivered = new URL(String(fetchMock.mock.calls[0][0]));
    expect(delivered.origin).toBe("https://source.example");
    expect(delivered.searchParams.get("tid")).toBe("source-flow-sale");
    expect(delivered.searchParams.get("status")).toBe("converted");
  });

  it("GET Postback queues only matching normalized statuses, preserves filtered conversions and sends no rejected target", async () => {
    // The type switch and Source scope are intersected; enable the former to exercise the latter.
    env = {
      ...env,
      DOMAIN_CONFIG_CACHE: {
        get: async () =>
          JSON.stringify({
            conversionTypes: conversionTypesSchema.parse({}).items.map((type) => ({ ...type, sendPostback: true })),
          }),
        put: async () => undefined,
      } as unknown as Env["DOMAIN_CONFIG_CACHE"],
    };
    db.exec(
      "INSERT INTO sources(id,name,s2s_postback,s2s_statuses) VALUES(7,'Source','https://source.example/pb?status={status}','[\"sale\"]')",
    );
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    for (const [conversionId, status] of [
      ["filtered", "lead"],
      ["matched", "approved"],
    ]) {
      const token = await createCt3().sign(
        {
          clickId: `${conversionId}-click`,
          sourceId: "7",
          campaignId: "",
          offerId: "",
          flowId: "",
          landingId: "",
          variant: "",
          issuedAt: new Date().toISOString(),
        },
        SECRET,
      );
      const query = new URLSearchParams({ clickId: token, conversionId, status });
      const response = await app.request(`/api/postback?${query}`, { headers: { "x-postback-key": KEY } }, env);
      expect(response.status).toBe(200);
      expect(
        (await db.prepare("SELECT conversion_id FROM conversions WHERE conversion_id=?").bind(conversionId).first())
          ?.conversion_id,
      ).toBe(conversionId);
    }
    expect((await db.prepare("SELECT conversion_id,url FROM postback_outbox").all()).results).toEqual([
      { conversion_id: "matched", url: "https://source.example/pb?status=sale" },
    ]);
    expect(await drainPostbackOutbox(db)).toMatchObject({ attempted: 1, delivered: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://source.example/pb?status=sale");
  });
});
