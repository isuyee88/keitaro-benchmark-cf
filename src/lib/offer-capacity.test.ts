import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readOfferCapacity, offerCapacityDay, resolveCapacityOffer } from "./offer-capacity";
import { writePostbackConversion } from "./conversions";
import { offerSchema } from "./entities";
import { createTestD1 } from "./testing/sqlite-d1";

describe("#143 fresh Offer capacity and bounded fallback", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
  });
  afterEach(() => DB.close());
  const now = Date.parse("2026-11-10T02:00:00.000Z");
  async function offer(id = 1, extra = "") {
    await DB.prepare(
      `INSERT INTO offers (id,name,url,conversion_cap_enabled,daily_cap,conversion_timezone${extra ? ",alternative_offer_id" : ""}) VALUES (?, 'Cap', ?, 1, 1, 'Asia/Shanghai'${extra ? ",?" : ""})`,
    )
      .bind(id, `https://offer-${id}.example/`, ...(extra ? [extra] : []))
      .run();
  }
  it("P0.5: 点击路径对未开 cap 的 Offer 跳过 conversions 聚合，后台展示仍计数", async () => {
    // conversion_cap_enabled=0、无 cap → 点击只判 exhausted（恒 false），不扫 conversions。
    await DB.prepare(
      "INSERT INTO offers (id,name,url,conversion_cap_enabled,conversion_timezone) VALUES (?, 'NoCap', ?, 0, 'Asia/Shanghai')",
    )
      .bind(9, "https://n.example/")
      .run();
    await conversion("c1", "9");
    await conversion("c2", "9");
    const r = await resolveCapacityOffer(DB, "9", now);
    expect(r?.capacity.exhausted).toBe(false);
    expect(r?.capacity.day.used).toBe(0); // 点击路径未开 cap 不计用量
    expect(r?.capacity.total.used).toBe(0);
    // 后台用量展示仍走带计数路径，未开 cap 也显示真实用量。
    const admin = await readOfferCapacity(DB, "9", now);
    expect(admin?.day.used).toBe(2);
    expect(admin?.capacityNone).toBeUndefined();
  });
  async function conversion(id: string, offerId = "1", createdAt = "2026-11-09T16:00:00.000Z") {
    await writePostbackConversion(DB, {
      conversionId: id,
      clickId: id,
      campaignId: "1",
      offerId,
      status: "sale",
      createdAt,
    });
  }
  it("accepts real IANA names including UTC and nested names, rejects made-up zones", () => {
    for (const conversion_timezone of ["UTC", "America/Argentina/Buenos_Aires", "Asia/Shanghai"])
      expect(
        offerSchema.safeParse({ name: "Cap", url: "https://offer.example/", conversion_timezone, total_cap: 10 })
          .success,
      ).toBe(true);
    expect(
      offerSchema.safeParse({ name: "Cap", url: "https://offer.example/", conversion_timezone: "Mars/Olympus" })
        .success,
    ).toBe(false);
  });
  it("accepts only integral conversion limits for both capacity windows", () => {
    for (const field of ["daily_cap", "total_cap"]) {
      expect(offerSchema.safeParse({ name: "Cap", url: "https://offer.example/", [field]: 1.5 }).success).toBe(false);
      expect(offerSchema.safeParse({ name: "Cap", url: "https://offer.example/", [field]: 0 }).success).toBe(true);
    }
  });
  it.each([
    ["America/New_York", "2026-03-08T12:00:00.000Z", "2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z"],
    ["America/New_York", "2026-11-01T12:00:00.000Z", "2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z"],
    ["Asia/Shanghai", "2026-11-10T02:00:00.000Z", "2026-11-09T16:00:00.000Z", "2026-11-10T16:00:00.000Z"],
  ])("uses actual civil-day boundaries for %s at %s", (timezone, timestamp, since, until) => {
    expect(offerCapacityDay(timezone, Date.parse(timestamp))).toMatchObject({ since, until });
  });
  it("reads the current primary, counts half-open days, and releases capacity on rejection", async () => {
    await offer();
    await conversion("before", "1", "2026-11-09T15:59:59.999Z");
    await conversion("inside");
    await conversion("after", "1", "2026-11-10T16:00:00.000Z");
    const session = vi.fn().mockReturnValue(DB);
    DB.withSession = session;
    expect(await readOfferCapacity(DB, "1", now)).toMatchObject({
      offerId: "1",
      enabled: true,
      exhausted: true,
      day: { used: 1, limit: 1, remaining: 0 },
      total: { used: 3, limit: null, remaining: null },
    });
    expect(session).toHaveBeenCalledWith("first-unconstrained");
    await writePostbackConversion(DB, { conversionId: "inside", clickId: "inside", offerId: "1", status: "rejected" });
    expect(await readOfferCapacity(DB, "1", now)).toMatchObject({
      exhausted: false,
      day: { used: 0, remaining: 1 },
      total: { used: 2 },
    });
  });
  it("enforces lifetime capacity independently of the local day and honours disabled caps", async () => {
    await offer();
    await DB.prepare("UPDATE offers SET daily_cap=NULL,total_cap=1 WHERE id=1").run();
    await conversion("old", "1", "2026-10-01T00:00:00.000Z");
    expect(await readOfferCapacity(DB, "1", now)).toMatchObject({
      exhausted: true,
      day: { used: 0, remaining: null },
      total: { used: 1, remaining: 0 },
    });
    await DB.prepare("UPDATE offers SET conversion_cap_enabled=0 WHERE id=1").run();
    expect(await readOfferCapacity(DB, "1", now)).toMatchObject({ enabled: false, exhausted: false });
  });
  it("rejects changed Offer/Campaign attribution without moving either capacity contribution", async () => {
    await offer();
    await offer(2);
    await conversion("moving");
    await expect(
      writePostbackConversion(DB, {
        conversionId: "moving",
        clickId: "moving",
        campaignId: "other",
        offerId: "2",
        status: "sale",
        createdAt: "2026-11-08T00:00:00.000Z",
      }),
    ).rejects.toThrow("attribution conflict");
    expect(await readOfferCapacity(DB, "1", now)).toMatchObject({ day: { used: 1 }, total: { used: 1 } });
    expect(await readOfferCapacity(DB, "2", now)).toMatchObject({ day: { used: 0 }, total: { used: 0 } });
  });
  it("allows amount/date corrections while preserving the original Offer and lifetime capacity", async () => {
    await offer();
    await conversion("corrected");
    await writePostbackConversion(DB, {
      conversionId: "corrected",
      clickId: "corrected",
      campaignId: "1",
      offerId: "1",
      status: "sale",
      revenue: 12,
      createdAt: "2026-11-08T00:00:00.000Z",
    });
    expect(await readOfferCapacity(DB, "1", now)).toMatchObject({ day: { used: 0 }, total: { used: 1 } });
    expect(
      await DB.prepare("SELECT offer_id,campaign_id,revenue FROM conversions WHERE conversion_id='corrected'").first(),
    ).toEqual({ offer_id: "1", campaign_id: "1", revenue: 12 });
  });
  it("resolves the actual fallback target and refuses cycles, paused and missing Offers", async () => {
    await offer(1, "2");
    await offer(2);
    await conversion("full");
    expect(await resolveCapacityOffer(DB, "1", now)).toMatchObject({ offerId: "2", url: "https://offer-2.example/" });
    await DB.prepare("UPDATE offers SET alternative_offer_id='1' WHERE id=2").run();
    await conversion("full2", "2");
    expect(await resolveCapacityOffer(DB, "1", now)).toBeNull();
    await DB.prepare("UPDATE offers SET status='paused',conversion_cap_enabled=0 WHERE id=2").run();
    expect(await resolveCapacityOffer(DB, "2", now)).toBeNull();
    expect(await resolveCapacityOffer(DB, "missing", now)).toBeNull();
  });
  it("reads current name and Values from the actual capacity alternative rather than the original Offer", async () => {
    await offer(1, "2");
    await offer(2);
    await conversion("full");
    await DB.prepare("UPDATE offers SET name='Original',values_json=? WHERE id=1")
      .bind(JSON.stringify([{ name: "brand", value: "wrong" }]))
      .run();
    await DB.prepare("UPDATE offers SET name='Actual',values_json=? WHERE id=2")
      .bind(JSON.stringify([{ name: "brand", value: "right" }]))
      .run();
    expect(await resolveCapacityOffer(DB, "1", now)).toMatchObject({
      offerId: "2",
      offerName: "Actual",
      offerValues: { brand: "right" },
    });
    await DB.prepare("UPDATE offers SET name='Updated',values_json=NULL WHERE id=2").run();
    expect(await resolveCapacityOffer(DB, "1", now)).toMatchObject({
      offerId: "2",
      offerName: "Updated",
      offerValues: {},
    });
    await DB.prepare("UPDATE offers SET status='paused' WHERE id=2").run();
    expect(await resolveCapacityOffer(DB, "1", now)).toBeNull();
  });
  it("rejects invalid clocks and zones rather than inventing an empty day", () => {
    expect(() => offerCapacityDay("Mars/Olympus", now)).toThrow();
    expect(() => offerCapacityDay("UTC", NaN)).toThrow();
  });
});
