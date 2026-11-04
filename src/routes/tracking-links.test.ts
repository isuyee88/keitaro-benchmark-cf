import { describe, it, expect, beforeAll, beforeEach } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createCt3 } from "../lib/ct3";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
const CLICK_SECRET = "test-click-secret";
let AUTH: { headers: { authorization: string } };
let DB: any;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

beforeEach(async () => {
  DB = await createTestD1();
});

function env() {
  return { DB, ADMIN_JWT_SECRET: SECRET, CLICK_TOKEN_SECRET: CLICK_SECRET } as any;
}

async function call(path: string, body?: unknown) {
  return app.request(
    path,
    {
      method: "POST",
      headers: { ...AUTH.headers, "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    },
    env()
  );
}

async function seedCampaignAndOffer(opts: { defaultOffer?: boolean } = {}) {
  await DB.prepare("INSERT INTO offers (id, name, url) VALUES (?, ?, ?)")
    .bind("offer-1", "Offer 1", "https://offer.example/landing")
    .run();
  await DB.prepare("INSERT INTO campaigns (id, name, default_offer_id) VALUES (?, ?, ?)")
    .bind("camp-1", "Campaign 1", opts.defaultOffer === false ? null : "offer-1")
    .run();
}

describe("POST /api/admin/tracking-links", () => {
  it("匿名 → 401", async () => {
    const res = await app.request("/api/admin/tracking-links", { method: "POST", body: "{}" }, env());
    expect(res.status).toBe(401);
  });

  it("按 campaign 默认 offer 签发 → /c/<可验签 token>", async () => {
    await seedCampaignAndOffer();
    const res = await call("/api/admin/tracking-links", { campaignId: "camp-1", flowId: "flow-1" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as any;
    expect(body.url).toMatch(/^http:\/\/localhost\/c\/.+/);
    expect(body.campaignId).toBe("camp-1");
    expect(body.offerId).toBe("offer-1");

    const token = body.url.split("/c/")[1];
    const payload = await createCt3().verify(token, CLICK_SECRET, "");
    expect(payload).toMatchObject({ campaignId: "camp-1", offerId: "offer-1", flowId: "flow-1" });
    expect(payload?.clickId).toBeTruthy();
  });

  it("签发时可绑定 sourceId，写入 token 供点击回退使用", async () => {
    await seedCampaignAndOffer();
    const res = await call("/api/admin/tracking-links", { campaignId: "camp-1", sourceId: "fb-ads" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    const payload = await createCt3().verify(body.url.split("/c/")[1], CLICK_SECRET, "");
    expect(payload?.sourceId).toBe("fb-ads");
  });

  it("显式 offerId 优先；campaign 无默认 offer 且未传 → 400", async () => {
    await seedCampaignAndOffer({ defaultOffer: false });
    const missing = await call("/api/admin/tracking-links", { campaignId: "camp-1" });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as any).error).toContain("offerId");

    const ok = await call("/api/admin/tracking-links", { campaignId: "camp-1", offerId: "offer-1" });
    expect(ok.status).toBe(200);
  });

  it("campaign/offer 不存在 → 404；body 非法 → 400", async () => {
    expect((await call("/api/admin/tracking-links", { campaignId: "nope" })).status).toBe(404);

    await seedCampaignAndOffer();
    const noOffer = await call("/api/admin/tracking-links", { campaignId: "camp-1", offerId: "nope" });
    expect(noOffer.status).toBe(404);

    const bad = await call("/api/admin/tracking-links", { campaignId: "" });
    expect(bad.status).toBe(400);
  });
});
