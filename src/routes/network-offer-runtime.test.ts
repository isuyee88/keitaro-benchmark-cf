import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { createTestD1 } from "../lib/testing/sqlite-d1";

afterEach(() => vi.unstubAllGlobals());

describe("Network parameters from click to conversion", () => {
  it.each(["legacy", "paired"])(
    "uses the capacity alternative in %s delivery and accepts its underscore callback without outbound",
    async (mode) => {
      const db = await createTestD1();
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal("fetch", fetchMock);
      try {
        db.exec("INSERT INTO campaigns(id,name) VALUES(1,'Campaign')");
        await db
          .prepare("UPDATE campaigns SET parameters=? WHERE id=1")
          .bind(JSON.stringify([{ name: "campaign_tracking", value: "{click_id}" }]))
          .run();
        await db
          .prepare(
            "INSERT INTO networks(id,name,postback_url,offer_parameters) VALUES(1,'Original','https://tracker.example/postback',?),(2,'Alternative','https://tracker.example/postback',?)",
          )
          .bind(
            JSON.stringify([{ name: "wrong", value: "original" }]),
            JSON.stringify([
              { name: "tid", value: "{subid:_}" },
              { name: "click_id", value: "{click_id}" },
              { name: "keyword", value: "{keyword}" },
              { name: "offer", value: "{offer_id}" },
              { name: "campaign_tracking", value: "overwrite" },
            ]),
          )
          .run();
        db.exec(
          "INSERT INTO offers(id,name,url,network_id,conversion_cap_enabled,total_cap,alternative_offer_id) VALUES(1,'Original','https://original.example',1,1,0,2)",
        );
        db.exec(
          "INSERT INTO offers(id,name,url,network_id) VALUES(2,'Alternative','https://alternative.example/path?keep=1#part',2)",
        );
        const flowId = mode === "paired" ? "3" : "";
        if (flowId) db.exec("INSERT INTO flows(id,campaign_id,name,offer_id) VALUES(3,'1','Paired','1')");
        const cache = new Map([
          [
            "offer:1",
            JSON.stringify({
              offerId: "1",
              url: "https://original.example",
              networkOfferParameters: [{ name: "wrong", value: "original" }],
            }),
          ],
          [
            "campaign:1",
            JSON.stringify({
              campaignId: "1",
              state: "active",
              parameters: [{ name: "campaign_tracking", value: "{click_id}" }],
            }),
          ],
          [
            "flows:1",
            JSON.stringify(
              flowId
                ? [
                    {
                      flowId,
                      campaignId: "1",
                      state: "active",
                      isDefault: 0,
                      weight: 100,
                      position: 0,
                      rows: [{ offerId: "1", landingId: "", weight: 100, position: 0 }],
                    },
                  ]
                : [],
            ),
          ],
        ]);
        const attribution = new Map<string, { clickId: string }>();
        const env = {
          ENVIRONMENT: "test",
          DB: db,
          CLICK_TOKEN_SECRET: "network-direction-secret",
          POSTBACK_KEY: "postback-key",
          DOMAIN_CONFIG_CACHE: { get: async (key: string) => cache.get(key) ?? null },
          CLICK_AE: { writeDataPoint: vi.fn() },
          UNIQUE_DO: { idFromName: () => ({}), get: () => ({ isUnique: async () => ({ isUnique: true }) }) },
          // 出站短引用写归因；回传按 click UUID 读回（与生产 DO 同语义）。
          CLICK_CONTEXT_DO: {
            idFromName: () => "attribution",
            get: () => ({
              putAttribution: async (record: { clickId: string }) => {
                attribution.set(record.clickId, record);
                return "captured";
              },
              getAttribution: async (clickId: string) =>
                attribution.has(clickId)
                  ? { status: "captured", record: attribution.get(clickId) }
                  : { status: "pending" },
            }),
          },
          POSTBACK_RATE_LIMITER: { limit: async () => ({ success: true }) },
        } as never;
        const token = await createCt3().sign(
          {
            clickId: "initial",
            campaignId: "1",
            flowId,
            offerId: "1",
            landingId: "",
            variant: "",
            issuedAt: new Date().toISOString(),
          },
          "network-direction-secret",
        );
        const clicked = await app.request(`/c/${token}?keyword=${encodeURIComponent("blue & 中文")}`, {}, env);
        expect(clicked.status).toBe(302);
        const target = new URL(clicked.headers.get("Location")!);
        expect(target.origin).toBe("https://alternative.example");
        const signed = target.searchParams.get("subid")!;
        expect(target.searchParams.get("campaign_tracking")).toBe(signed);
        expect(target.searchParams.get("click_id")).toBe(signed);
        // 短引用没有 ct3 的 "." 签名分隔位：`{subid:_}` 对短值保持原样。
        expect(target.searchParams.get("tid")).toBe(signed);
        expect(target.searchParams.get("keyword")).toBe("blue & 中文");
        expect(target.searchParams.get("offer")).toBe("2");
        expect(target.searchParams.has("wrong")).toBe(false);
        expect(target.hash).toBe("#part");
        const pending: Promise<unknown>[] = [];
        const callback = await app.request(
          "/api/postback",
          {
            method: "POST",
            headers: { "content-type": "application/json", "x-postback-key": "postback-key" },
            body: JSON.stringify({
              clickId: target.searchParams.get("tid"),
              conversionId: `network-${mode}`,
              status: "sale",
              revenue: 12,
            }),
          },
          env,
          { waitUntil: (promise: Promise<unknown>) => pending.push(promise), passThroughOnException() {} } as never,
        );
        await Promise.all(pending);
        expect(callback.status).toBe(200);
        expect(
          await db
            .prepare("SELECT offer_id,revenue FROM conversions WHERE conversion_id=?")
            .bind(`network-${mode}`)
            .first(),
        ).toMatchObject({ offer_id: "2", revenue: 12 });
        expect((await db.prepare("SELECT id FROM postback_outbox").all()).results).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        db.close();
      }
    },
  );
});
