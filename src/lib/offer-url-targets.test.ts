import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareOfferUrlTargets } from "./offer-url-targets";
import { createTestD1 } from "./testing/sqlite-d1";

describe("original Offer URL management snapshots", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    db = await createTestD1();
    db.raw.exec("INSERT INTO offers(id,name,url) VALUES(1,'Original','https://offer.example/{subid}')");
  });
  afterEach(() => db.close());

  it("accepts an empty reference set without a query and deduplicates shared originals", async () => {
    const empty = await prepareOfferUrlTargets(db, []);
    expect(empty).not.toHaveProperty("error");
    const guard = await prepareOfferUrlTargets(db, ["1", "1"]);
    if ("error" in guard) throw new Error(guard.error);
    expect(JSON.parse(String(guard.params[0]))).toEqual([{ id: 1, url: "https://offer.example/{subid}" }]);
    expect(
      await db
        .prepare(`SELECT 1 AS allowed WHERE ${guard.sql}`)
        .bind(...guard.params)
        .first(),
    ).toEqual({ allowed: 1 });
  });

  it.each(["missing", "paused", "archived", "url"])("refuses %s originals", async (kind) => {
    if (kind === "paused") db.raw.exec("UPDATE offers SET status='paused' WHERE id=1");
    if (kind === "archived") db.raw.exec("UPDATE offers SET archived_at='2026-11-13' WHERE id=1");
    if (kind === "url") db.raw.exec("UPDATE offers SET url='http://' WHERE id=1");
    const result = await prepareOfferUrlTargets(db, [kind === "missing" ? "999" : "1"]);
    expect(result).toMatchObject({ offerId: kind === "missing" ? "999" : "1", error: expect.any(String) });
  });

  it.each(["url", "status", "archive"])("binds checked URL and state against a later %s change", async (kind) => {
    const guard = await prepareOfferUrlTargets(db, ["1"]);
    if ("error" in guard) throw new Error(guard.error);
    db.raw.exec(
      kind === "url"
        ? "UPDATE offers SET url='https://other.example/' WHERE id=1"
        : kind === "status"
          ? "UPDATE offers SET status='paused' WHERE id=1"
          : "UPDATE offers SET archived_at='2026-11-13' WHERE id=1",
    );
    expect(
      await db
        .prepare(`SELECT 1 AS allowed WHERE ${guard.sql}`)
        .bind(...guard.params)
        .first(),
    ).toBeNull();
  });
});
