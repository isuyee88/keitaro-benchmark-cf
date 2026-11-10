import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { writeConversion } from "./conversions";
import { drainConversionContexts } from "./conversion-context";
import { buildClickContext } from "./click-context-store";
import { conversionLogQuery, mapConversionRows } from "./conversion-log";

describe("conversion context materialization", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    db = await createTestD1();
  });
  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
  });
  it("writes a durable resolution job atomically and keeps the existing conversion attribution", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1", offerId: "final-offer" });
    expect(await db.prepare("SELECT campaign_id,click_id,state FROM conversion_context_jobs").first()).toEqual({
      campaign_id: "1",
      click_id: "root1",
      state: "pending",
    });
    await writeConversion(db, { conversionId: "c2", clickId: "root1", campaignId: "1", offerId: "final-offer" });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM conversion_context_jobs").first()).toEqual({ n: 1 });
  });
  it("rolls back the conversion if durable scheduling fails", async () => {
    db.raw.exec(
      "CREATE TRIGGER fail_context BEFORE INSERT ON conversion_context_jobs BEGIN SELECT RAISE(ABORT,'schedule failed'); END;",
    );
    await expect(
      writeConversion(db, { conversionId: "bad", clickId: "root1", campaignId: "1", offerId: "final" }),
    ).rejects.toThrow();
    expect(await db.prepare("SELECT COUNT(*) AS n FROM conversions").first()).toEqual({ n: 0 });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM conversion_attribution").first()).toEqual({ n: 0 });
  });
  it("materializes source context once and returns actual fields without copying callback network data", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1", offerId: "final" });
    const context = await buildClickContext({
      clickId: "root1",
      campaignIds: ["1"],
      capturedAt: new Date().toISOString(),
      network: { ip: "2001:db8::99", asn: "48266", city: "City", tlsVersion: "TLSv1.3" },
      client: { xRequestedWith: "client-app" },
      subIds: Array.from({ length: 10 }, (_, i) => `s${i + 1}`),
      dimensions: {},
      rawCf: { asn: 48266 },
    });
    const getContext = vi.fn().mockResolvedValue({ status: "captured", context });
    const env = {
      DB: db,
      CLICK_CONTEXT_DO: { idFromName: (name: string) => name, get: () => ({ getContext }) },
      DOMAIN_CONFIG_CACHE: { get: async () => null },
    };
    const result = await drainConversionContexts(env as never, { allowCollectingData: true });
    expect(result.resolved).toBe(1);
    const q = conversionLogQuery({ sinceISO: "2020-01-01T00:00:00Z", limit: 25 });
    const rows = await db
      .prepare(q.sql)
      .bind(...q.params)
      .all();
    expect(mapConversionRows(rows.results)[0]).toMatchObject({
      offerId: "final",
      contextState: "captured",
      requestContext: { ip: "2001:db8::99", asn: "48266" },
      context: { xRequestedWith: "client-app" },
      subIds: Array.from({ length: 10 }, (_, i) => `s${i + 1}`),
    });
    expect((await drainConversionContexts(env as never, { allowCollectingData: true })).attempted).toBe(0);
  });
  it("does not read a visitor snapshot while collection is disabled", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1", offerId: "final" });
    const get = vi.fn();
    const env = { DB: db, CLICK_CONTEXT_DO: { get } };
    expect(await drainConversionContexts(env as never, { allowCollectingData: false })).toMatchObject({ attempted: 0 });
    expect(get).not.toHaveBeenCalled();
  });
});
