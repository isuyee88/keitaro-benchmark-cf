import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeConversion, writePostbackConversion, type ConversionRecord } from "./conversions";
import { conversionTypesSchema } from "./settings";
import { createTestD1 } from "./testing/sqlite-d1";

describe("#143 durable per-conversion capacity contribution", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  const rec: ConversionRecord = {
    conversionId: "capacity-tid",
    clickId: "entry-1",
    campaignId: "campaign-1",
    offerId: "offer-1",
    status: "sale",
    createdAt: "2026-11-10T00:00:00.000Z",
  };
  beforeEach(async () => {
    DB = await createTestD1();
  });
  afterEach(() => DB.close());
  const row = () => DB.prepare("SELECT * FROM conversions WHERE conversion_id = ?").bind(rec.conversionId).first();

  it("persists one counted contribution with the conversion, including replay and amount changes", async () => {
    await writePostbackConversion(DB, rec);
    expect((await row()).capacity_counted).toBe(1);
    expect((await writePostbackConversion(DB, rec)).changes).toBe(0);
    await writePostbackConversion(DB, { ...rec, revenue: 20 });
    expect((await row()).capacity_counted).toBe(1);
    expect((await DB.prepare("SELECT COUNT(*) AS n FROM conversions").first()).n).toBe(1);
  });

  it("Sale to Rejected removes one contribution and the reverse restores one", async () => {
    await writePostbackConversion(DB, rec);
    await writePostbackConversion(DB, { ...rec, status: "rejected" });
    expect((await row()).capacity_counted).toBe(0);
    await writePostbackConversion(DB, { ...rec, status: "rejected" });
    expect((await row()).capacity_counted).toBe(0);
    await writePostbackConversion(DB, rec);
    expect((await row()).capacity_counted).toBe(1);
    await writePostbackConversion(DB, { ...rec, status: "lead" });
    expect((await row()).capacity_counted).toBe(1);
  });

  it("preserves custom type IDs and explicit increase/decrease/ignore configuration", async () => {
    const types = conversionTypesSchema.parse({
      items: [
        { id: "sale", name: "Sale", offerCapacity: "increase", nextStatuses: ["hold"] },
        { id: "hold", name: "Hold", offerCapacity: "ignore", nextStatuses: ["refund"] },
        { id: "refund", name: "Refund", offerCapacity: "decrease", nextStatuses: ["sale"] },
      ],
    }).items;
    expect(types[1]).toMatchObject({ offerCapacity: "ignore" });
    await writePostbackConversion(DB, rec, [], types);
    await writePostbackConversion(DB, { ...rec, status: "hold" }, [], types);
    expect(await row()).toMatchObject({ conversion_type: "hold", capacity_counted: 1 });
    await writePostbackConversion(DB, { ...rec, status: "refund" }, [], types);
    expect(await row()).toMatchObject({ conversion_type: "refund", capacity_counted: 0 });
    await writePostbackConversion(DB, { ...rec, status: "sale" }, [], types);
    expect((await row()).capacity_counted).toBe(1);
  });

  it("does not change capacity when the transition is rejected or the transaction rolls back", async () => {
    const types = conversionTypesSchema.parse({
      items: [
        { id: "sale", name: "Sale", nextStatuses: [] },
        { id: "rejected", name: "Rejected", nextStatuses: [] },
      ],
    }).items;
    await writePostbackConversion(DB, rec, [], types);
    expect((await writePostbackConversion(DB, { ...rec, status: "rejected" }, [], types)).transitionRejected).toBe(
      true,
    );
    expect((await row()).capacity_counted).toBe(1);
    await expect(
      writePostbackConversion(DB, { ...rec, status: "rejected" }, [
        { url: "https://invalid.example/", method: "DELETE" as never },
      ]),
    ).rejects.toThrow();
    expect(await row()).toMatchObject({ conversion_type: "sale", capacity_counted: 1 });
  });

  it("keeps fifty configured transition types within the D1 one-hundred-binding ceiling", async () => {
    const types = conversionTypesSchema.parse({
      items: Array.from({ length: 50 }, (_, index) => ({
        id: `status${index}`,
        name: `Status ${index}`,
        nextStatuses: index === 49 ? [] : ["status49"],
        offerCapacity: index === 49 ? "increase" : "ignore",
      })),
    }).items;
    const limited = {
      prepare(sql: string) {
        return {
          bind(...values: unknown[]) {
            if (values.length > 100) throw new Error("D1 bound parameter limit exceeded");
            return DB.prepare(sql).bind(...values);
          },
        };
      },
      batch: DB.batch.bind(DB),
    };
    await writePostbackConversion(limited as never, { ...rec, status: "status0" }, [], types);
    expect((await row()).capacity_counted).toBe(0);
    expect((await writePostbackConversion(limited as never, { ...rec, status: "status49" }, [], types)).changes).toBe(
      1,
    );
    expect(await row()).toMatchObject({ conversion_type: "status49", capacity_counted: 1 });
    expect(
      (await writePostbackConversion(limited as never, { ...rec, status: "status0" }, [], types)).transitionRejected,
    ).toBe(true);
    expect((await row()).capacity_counted).toBe(1);
  });

  it("uses the same durable contribution for imported conversions without a second ledger write", async () => {
    await writeConversion(DB, { ...rec, status: "lead" });
    expect((await row()).capacity_counted).toBe(1);
    await writeConversion(DB, { ...rec, status: "rejected" });
    expect((await row()).capacity_counted).toBe(1);
    await writeConversion(DB, { ...rec, conversionId: "rejected-import", status: "trash" });
    expect(
      (await DB.prepare("SELECT * FROM conversions WHERE conversion_id = 'rejected-import'").first()).capacity_counted,
    ).toBe(0);
  });
});
