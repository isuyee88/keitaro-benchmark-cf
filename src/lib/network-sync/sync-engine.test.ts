import { webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { Env } from "../../types";
import { encryptCredential } from "../credential-vault";
import { fetchImpactOffers } from "./impact";
import { syncNetworkOffersFromAdapter } from "./sync-engine";
import { adminNetworksSync } from "../../routes/admin-networks-sync";

if (!("crypto" in globalThis)) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
}

const VAULT_ENV = {
  ADMIN_JWT_SECRET: "phase4-sync-secret-min-32-chars-ok!!",
} as Partial<Env>;

function createMockNetworkDb() {
  const networks: Array<Record<string, unknown>> = [
    {
      id: 7,
      name: "PartnerBoost CN",
      sync_adapter: "partnerboost",
      api_url: "https://pb.example/offers",
      api_key_encrypted: null,
      api_key_hint: null,
      sync_enabled: 1,
      archived_at: null,
    },
  ];
  const offers: Array<Record<string, unknown>> = [];
  let nextOfferId = 100;

  const db = {
    prepare(sql: string) {
      let params: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          params = args;
          return stmt;
        },
        async first() {
          const all = (await stmt.all()).results;
          return all[0] ?? null;
        },
        async all() {
          if (sql.includes("FROM networks")) {
            const nid = String(params[0]);
            return { results: networks.filter((n) => String(n.id) === nid && n.archived_at == null) };
          }
          if (sql.includes("FROM offers") && sql.includes("external_offer_id")) {
            const [nid, extId] = params.map(String);
            return {
              results: offers.filter(
                (o) => String(o.network_id) === nid && String(o.external_offer_id) === extId && o.archived_at == null,
              ),
            };
          }
          if (sql.includes("FROM offers") && sql.includes("status = 'active'")) {
            const nid = String(params[0]);
            return {
              results: offers.filter(
                (o) => String(o.network_id) === nid && o.status === "active" && o.archived_at == null,
              ),
            };
          }
          return { results: [] };
        },
        async run() {
          if (sql.startsWith("UPDATE networks SET last_sync_at")) {
            const [at, status, log, _upd, nid] = params;
            const n = networks.find((x) => String(x.id) === String(nid));
            if (n) {
              n.last_sync_at = at;
              n.last_sync_status = status;
              n.last_sync_log = log;
            }
            return { success: true, meta: { changes: n ? 1 : 0 } };
          }
          if (sql.startsWith("UPDATE networks")) {
            const [adapter, apiUrl, enc, hint, enabled, nid] = params;
            const n = networks.find((x) => String(x.id) === String(nid));
            if (n) {
              n.sync_adapter = adapter;
              n.api_url = apiUrl;
              n.api_key_encrypted = enc;
              n.api_key_hint = hint;
              n.sync_enabled = enabled;
            }
            return { success: true, meta: { changes: n ? 1 : 0 } };
          }
          if (sql.startsWith("INSERT INTO offers")) {
            const [name, url, payout, currency, status, country, networkId, valuesJson, externalId] = params;
            offers.push({
              id: nextOfferId++,
              name,
              url,
              payout,
              currency,
              status,
              country,
              network_id: networkId,
              values_json: valuesJson,
              external_offer_id: externalId,
              sync_locked_fields: null,
              archived_at: null,
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.startsWith("UPDATE offers")) {
            const [name, url, payout, currency, status, country, valuesJson, _upd, id] = params;
            const o = offers.find((x) => String(x.id) === String(id));
            if (o) {
              o.name = name;
              o.url = url;
              o.payout = payout;
              o.currency = currency;
              o.status = status;
              if (country !== null) o.country = country;
              o.values_json = valuesJson;
            }
            return { success: true, meta: { changes: o ? 1 : 0 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  return { db, networks, offers };
}

describe("Phase 4: network-sync engine & admin route", () => {
  it("支持分页拉取、幂等 Upsert 并保留人工锁定的中文标题/规格/R2主图", async () => {
    const { db, networks, offers } = createMockNetworkDb();
    const { ciphertext } = await encryptCredential(VAULT_ENV, { apiToken: "pb-secret-9988" });
    networks[0].api_key_encrypted = ciphertext;

    const fetchMock = (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes("page=1")) {
        return new Response(
          JSON.stringify({
            items: [{ offer_id: "PB-1", name: "English Offer 1", url: "https://pb.go/1", payout: 12.5, price: "$29" }],
            has_more: true,
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          items: [{ offer_id: "PB-2", name: "English Offer 2", url: "https://pb.go/2", payout: 8, price: "$19" }],
          has_more: false,
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const first = await syncNetworkOffersFromAdapter(VAULT_ENV, db, "7", { fetchImpl: fetchMock });
    expect(first.ok).toBe(true);
    expect(first.fetched).toBe(2);
    expect(first.inserted).toBe(2);

    // 人工精修 PB-1：锁定中文标题与 R2 主图
    offers[0].name = "精选露营灯（人工精修）";
    offers[0].sync_locked_fields = JSON.stringify(["name", "imageUrl"]);
    offers[0].values_json = JSON.stringify({ imageUrl: "/lp/media/custom-lamp.png", price: "$25" });

    const second = await syncNetworkOffersFromAdapter(VAULT_ENV, db, "7", {
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            items: [
              {
                offer_id: "PB-1",
                name: "Overwritten Remote Name",
                url: "https://pb.go/1?v=2",
                payout: 15,
                price: "$27",
                image_url: "https://cdn.example/remote.jpg",
              },
            ],
            has_more: false,
          }),
          { status: 200 },
        )) as typeof fetch,
    });
    expect(second.ok).toBe(true);
    expect(second.updated).toBe(1);
    expect(second.skippedLocked).toBe(1);
    expect(offers[0].name).toBe("精选露营灯（人工精修）");
    expect(offers[0].url).toBe("https://pb.go/1?v=2");
    expect(offers[0].payout).toBe(15);
    expect(JSON.parse(String(offers[0].values_json)).imageUrl).toBe("/lp/media/custom-lamp.png");
    expect(JSON.parse(String(offers[0].values_json)).price).toBe("$27");
  });

  it("异常空列表时触发熔断（不暂停在跑 Offer）并推送飞书告警", async () => {
    const { db, networks, offers } = createMockNetworkDb();
    const { ciphertext } = await encryptCredential(VAULT_ENV, { apiToken: "pb-secret-9988" });
    networks[0].api_key_encrypted = ciphertext;
    offers.push({
      id: 101,
      name: "Running Offer",
      url: "https://pb.go/1",
      status: "active",
      network_id: 7,
      external_offer_id: "PB-1",
      archived_at: null,
    });

    const feishuCalls: string[] = [];
    const fetchMock = (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes("feishu.example")) {
        feishuCalls.push(u);
        return new Response("ok", { status: 200 });
      }
      return new Response(JSON.stringify({ items: [], has_more: false }), { status: 200 });
    }) as typeof fetch;

    const res = await syncNetworkOffersFromAdapter(
      { ...VAULT_ENV, FEISHU_WEBHOOK_URL: "https://feishu.example/hook" },
      db,
      "7",
      { fetchImpl: fetchMock },
    );
    expect(res.ok).toBe(false);
    expect(res.circuitOpened).toBe(true);
    expect(res.status).toBe("circuit_open");
    expect(offers[0].status).toBe("active");
    expect(feishuCalls).toHaveLength(1);
    expect(networks[0].last_sync_status).toBe("circuit_open");
  });

  it("管理端 GET/PUT /api/admin/networks/:id/sync 加密保存凭据且仅返回脱敏提示", async () => {
    const { db } = createMockNetworkDb();
    const app = new Hono<{ Bindings: Env }>();
    app.route("/api/admin/networks", adminNetworksSync);
    const env = { ...VAULT_ENV, DB: db } as Env;

    const putRes = await app.request(
      "https://admin.example/api/admin/networks/7/sync",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          syncAdapter: "impact",
          apiUrl: "https://api.impact.com/Mediapartners/123/Campaigns",
          apiKey: "sid:token9876",
          syncEnabled: true,
        }),
      },
      env,
    );
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { apiKeyHint: string; hasApiKey: boolean };
    expect(putJson.hasApiKey).toBe(true);
    expect(putJson.apiKeyHint).toBe("••••9876");

    const getRes = await app.request("https://admin.example/api/admin/networks/7/sync", {}, env);
    expect(getRes.status).toBe(200);
    const rawText = await getRes.text();
    expect(rawText).not.toContain("sid:token9876");
    expect(rawText).toContain("••••9876");
  });

  it("sync_locked_fields 保护 url/payout/currency/status/country 不被同步覆盖并失效 LANDING_PAGE_CACHE", async () => {
    const { db, networks, offers } = createMockNetworkDb();
    const { ciphertext } = await encryptCredential(VAULT_ENV, { apiToken: "pb-secret-9988" });
    networks[0].api_key_encrypted = ciphertext;
    offers.push({
      id: 105,
      name: "Locked Offer",
      url: "https://locked.example/go",
      payout: 99,
      currency: "EUR",
      status: "paused",
      country: "DE",
      network_id: 7,
      values_json: "{}",
      external_offer_id: "PB-LOCK",
      sync_locked_fields: JSON.stringify(["url", "payout", "currency", "status", "country"]),
      archived_at: null,
    });

    const deletedLandingKeys: string[] = [];
    const deletedConfigKeys: string[] = [];
    const landingKv = {
      delete: async (k: string) => {
        deletedLandingKeys.push(k);
      },
    } as unknown as KVNamespace;
    const configKv = {
      delete: async (k: string) => {
        deletedConfigKeys.push(k);
      },
    } as unknown as KVNamespace;

    // Extend mock db for landing_offer_refs lookup
    const origPrepare = db.prepare.bind(db);
    (db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
      if (sql.includes("FROM landing_offer_refs")) {
        return {
          bind: () => ({
            all: async () => ({ results: [{ landing_id: 55 }] }),
          }),
        };
      }
      return origPrepare(sql);
    };

    const res = await syncNetworkOffersFromAdapter(
      { ...VAULT_ENV, LANDING_PAGE_CACHE: landingKv, DOMAIN_CONFIG_CACHE: configKv },
      db,
      "7",
      {
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              items: [
                {
                  offer_id: "PB-LOCK",
                  name: "Updated Name",
                  url: "https://remote.example/new",
                  payout: 5,
                  currency: "USD",
                  status: "active",
                  country: "US",
                },
              ],
              has_more: false,
            }),
            { status: 200 },
          )) as typeof fetch,
      },
    );

    expect(res.ok).toBe(true);
    expect(res.skippedLocked).toBe(1);
    expect(offers[0].name).toBe("Updated Name");
    expect(offers[0].url).toBe("https://locked.example/go");
    expect(offers[0].payout).toBe(99);
    expect(offers[0].currency).toBe("EUR");
    expect(offers[0].status).toBe("paused");
    expect(offers[0].country).toBe("DE");
    expect(deletedLandingKeys).toContain("landing:compiled:55:v1");
    expect(deletedConfigKeys).toContain("middleware:target-hosts:v1");
  });

  it("Impact @nextpageuri 仅允许同源分页 URL，拒绝跨域 SSRF/凭据泄露", async () => {
    const calledUrls: string[] = [];
    const fetchMock = (async (input: RequestInfo | URL) => {
      calledUrls.push(String(input));
      return new Response(
        JSON.stringify({
          Campaigns: [{ CampaignId: "IMP-1", CampaignName: "Cam", TrackingLink: "https://trk.example/1" }],
          "@nextpageuri": "https://evil.attacker.example/steal-auth",
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    await expect(
      fetchImpactOffers({
        apiUrl: "https://api.impact.com/Mediapartners/123/Campaigns",
        apiKey: "sid:secret",
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow("Impact pagination URL origin mismatch");
    expect(calledUrls).toEqual(["https://api.impact.com/Mediapartners/123/Campaigns"]);
  });
});
