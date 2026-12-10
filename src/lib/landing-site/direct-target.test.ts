// direct-target.test.ts —— 直访 Landings 的 Campaign/Offer 归属解析（#1194 P0-4）。
//
// /lp/site/<id> 没有点击上下文，只能按 landingId → landings.campaign_id → campaigns.default_offer_id
// 解析出「该 LP 属于哪个 Campaign」；CTA 才能指向可归因的 /c/<campaignId>。
// 用真实 SQLite（migration 原样执行）验证 SQL，避免 fake DB 掩盖列名/亲和性错误。
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestD1 } from "../testing/sqlite-d1";
import { resolveLandingDirectTarget } from "./direct-target";

type TestD1 = Awaited<ReturnType<typeof createTestD1>>;

const OFFER_VALUES = JSON.stringify([
  { name: "payout", value: "5" },
  { name: "brand", value: "Acme" },
]);

describe("resolveLandingDirectTarget", () => {
  let db: TestD1;

  beforeEach(async () => {
    db = await createTestD1();
    db.raw.exec(`
      INSERT INTO campaigns(id,name,state,default_offer_id) VALUES
        (1,'Active','active','9'),
        (2,'Archived','active','9'),
        (3,'NoDefaultOffer','active',NULL),
        (4,'Inactive','inactive','9'),
        (5,'ArchivedOffer','active','10');
      UPDATE campaigns SET archived_at='2026-01-01T00:00:00.000Z' WHERE id=2;
      INSERT INTO offers(id,name,url,values_json) VALUES
        (9,'Offer Nine','https://offer.example/9','${OFFER_VALUES}'),
        (10,'Offer Ten','https://offer.example/10',NULL);
      UPDATE offers SET archived_at='2026-01-01T00:00:00.000Z' WHERE id=10;
      INSERT INTO landings(id,campaign_id,name,type,state) VALUES
        (100,'1','LP active campaign','local','active'),
        (101,NULL,'LP no campaign','local','active'),
        (102,'3','LP no default offer','local','active'),
        (103,'2','LP archived campaign','local','active'),
        (104,'4','LP inactive campaign','local','active'),
        (105,'5','LP archived offer','local','active');
    `);
  });

  afterEach(() => db.close());

  it("按 campaignId 解析出可归因的 Campaign 与默认 Offer 元数据", async () => {
    await expect(resolveLandingDirectTarget(db, { campaignId: "1" })).resolves.toEqual({
      campaignId: "1",
      offer: { offerName: "Offer Nine", offerValues: { payout: "5", brand: "Acme" } },
    });
    await expect(resolveLandingDirectTarget(db, { campaignId: 1 })).resolves.toEqual({
      campaignId: "1",
      offer: { offerName: "Offer Nine", offerValues: { payout: "5", brand: "Acme" } },
    });
  });

  it("/lp/site/<id> 无点击上下文时按 landingId → landings.campaign_id 解析", async () => {
    await expect(resolveLandingDirectTarget(db, { landingId: "100" })).resolves.toEqual({
      campaignId: "1",
      offer: { offerName: "Offer Nine", offerValues: { payout: "5", brand: "Acme" } },
    });
    await expect(resolveLandingDirectTarget(db, { landingId: 100 })).resolves.toEqual({
      campaignId: "1",
      offer: { offerName: "Offer Nine", offerValues: { payout: "5", brand: "Acme" } },
    });
  });

  it("LP 未关联 Campaign 时返回空目标（调用方必须走明确未配置提示，而不是破损链接）", async () => {
    await expect(resolveLandingDirectTarget(db, { landingId: "101" })).resolves.toEqual({
      campaignId: null,
      offer: null,
    });
    await expect(resolveLandingDirectTarget(db, { campaignId: null })).resolves.toEqual({
      campaignId: null,
      offer: null,
    });
    await expect(resolveLandingDirectTarget(db, {})).resolves.toEqual({ campaignId: null, offer: null });
  });

  it("Campaign 已归档/未激活时不给 CTA 目标（/c 入口不可用）", async () => {
    await expect(resolveLandingDirectTarget(db, { landingId: "103" })).resolves.toEqual({
      campaignId: null,
      offer: null,
    });
    await expect(resolveLandingDirectTarget(db, { landingId: "104" })).resolves.toEqual({
      campaignId: null,
      offer: null,
    });
    await expect(resolveLandingDirectTarget(db, { campaignId: "999" })).resolves.toEqual({
      campaignId: null,
      offer: null,
    });
  });

  it("Campaign 没有默认 Offer 时仍指向 Campaign 入口，但不伪造 Offer 宏值", async () => {
    await expect(resolveLandingDirectTarget(db, { landingId: "102" })).resolves.toEqual({
      campaignId: "3",
      offer: null,
    });
  });

  it("默认 Offer 已归档时只保留 Campaign 目标，Offer 元数据置空", async () => {
    await expect(resolveLandingDirectTarget(db, { landingId: "105" })).resolves.toEqual({
      campaignId: "5",
      offer: null,
    });
  });

  it("非法 campaignId / 不存在的 landing / 无 DB 时不触库也不产出目标", async () => {
    const missingLanding = await resolveLandingDirectTarget(db, { landingId: "404" });
    expect(missingLanding).toEqual({ campaignId: null, offer: null });
    await expect(resolveLandingDirectTarget(db, { campaignId: "promo" })).resolves.toEqual({
      campaignId: null,
      offer: null,
    });
    await expect(resolveLandingDirectTarget(undefined, { campaignId: "1" })).resolves.toEqual({
      campaignId: null,
      offer: null,
    });
  });
});
