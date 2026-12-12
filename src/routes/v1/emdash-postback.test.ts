import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { isUnifiedClickId } from "../../../shared/click-id";
import { app } from "../../app";
import { executeSql, queryAll } from "../../infra/db";
import { generateApiKey, hashApiKey } from "../../lib/api-key-auth";
import { createTestD1 } from "../../lib/testing/sqlite-d1";
import type { Env } from "../../types";

const endpoint = "/api/v1/events/emdash-go";
const targetUrl = "https://merchant.example/offer?uid={click_id}";
const siteKey = "test-site";
const offerId = "test-offer";
const referer = "https://site.example/article";

async function roundTrip(source?: string) {
  const db = await createTestD1();
  try {
    const { token, keyPrefix } = generateApiKey();
    await executeSql(
      db,
      `INSERT INTO service_api_keys (id,name,scope,key_hash,key_prefix,created_by)
      VALUES ('bridge','test','emdash:bridge',?,?,'admin')`,
      [await hashApiKey(token), keyPrefix],
    );
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext;
    const records = new Map<string, unknown>();
    const env = {
      ENVIRONMENT: "test",
      DB: db,
      POSTBACK_KEY: "local-test-key",
      POSTBACK_RATE_LIMITER: { limit: async () => ({ success: true }) },
      DOMAIN_CONFIG_CACHE: { get: async () => null },
      CLICK_AE: { writeDataPoint() {} },
      CLICK_CONTEXT_DO: {
        idFromName: (name: string) => name,
        get: () => ({
          async putAttribution(record: { clickId: string }) {
            records.set(record.clickId, record);
            return "captured";
          },
          async getAttribution(id: string) {
            const record = records.get(id);
            return record ? { status: "captured", record } : { status: "pending" };
          },
        }),
      },
    } as unknown as Env;
    const issued: string[] = [];
    const tracker = {
      async fetch(request: Request) {
        expect(new URL(request.url).pathname).toBe(endpoint);
        const response = await app.request(request, undefined, env, ctx);
        expect(response.status).toBe(200);
        const { data } = (await response.clone().json()) as { data: { clickId: string } };
        issued.push(data.clickId);
        return response;
      },
    };
    let merchant: URL;
    if (source) {
      // Use Node's native TS loader without resolving the site's Astro build configuration.
      const entry = `export { handleGo } from ${JSON.stringify(pathToFileURL(source).href)}`;
      const { handleGo } = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(entry)}`);
      await executeSql(db, "CREATE TABLE aff_offers (offer_id TEXT, data_json TEXT, status TEXT)");
      await executeSql(db, "INSERT INTO aff_offers VALUES (?, ?, 'published')", [
        offerId,
        JSON.stringify({ offer_url: targetUrl }),
      ]);
      const request = new Request(`https://site.example/go?offer_id=${offerId}&placement=hero_cta`, {
        headers: { referer, "sec-fetch-site": "same-origin" },
      });
      const redirect = await handleGo(request, db, ctx, { tracker, trackerBridgeKey: token, siteKey });
      expect(redirect.status).toBe(302);
      merchant = new URL(redirect.headers.get("location"));
    } else {
      const response = await tracker.fetch(
        new Request(`https://tracker.example${endpoint}`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            siteKey,
            siteHost: "site.example",
            offerId,
            offerSlug: offerId,
            targetUrl,
            placement: "hero_cta",
            visitor: { referrer: referer },
          }),
        }),
      );
      const { data } = (await response.json()) as { data: { redirectUrl: string } };
      merchant = new URL(data.redirectUrl);
    }
    await Promise.all(pending);
    expect(merchant.origin + merchant.pathname).toBe("https://merchant.example/offer");
    const uid = merchant.searchParams.get("uid") ?? "";
    expect(isUnifiedClickId(uid)).toBe(true);
    expect(issued).toEqual([uid]);
    const query = new URLSearchParams({
      clickId: uid,
      conversionId: "order-1",
      status: "sale",
      revenue: "12.50",
      currency: "USD",
    });
    for (const inserted of [true, false]) {
      const result = await app.request(
        `/api/postback?${query}`,
        { headers: { "x-postback-key": "local-test-key" } },
        env,
        ctx,
      );
      const body = await result.json();
      expect(result.status, JSON.stringify(body)).toBe(200);
      expect(body).toMatchObject({ meta: { inserted } });
      await Promise.all(pending);
      const expected = {
        click_id: uid,
        campaign_id: "emdash:test-site",
        offer_id: offerId,
        source_id: "emdash_direct",
      };
      expect(await queryAll(db, "SELECT click_id,campaign_id,offer_id,source_id FROM conversion_attribution")).toEqual([
        expected,
      ]);
      expect(
        await queryAll(
          db,
          "SELECT conversion_id,click_id,campaign_id,offer_id,source_id,revenue,currency FROM conversions",
        ),
      ).toEqual([{ ...expected, conversion_id: "order-1", revenue: 12.5, currency: "USD" }]);
    }
  } finally {
    db.close();
  }
}

it("attributes a merchant uid exactly once across two postbacks", () => roundTrip());
const source = process.env.EMDASH_GO_SOURCE;
if (source) it("round-trips the real handleGo Location uid", () => roundTrip(source));
