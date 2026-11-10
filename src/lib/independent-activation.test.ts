import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { independentActivationError } from "./independent-activation";
import { createTestD1 } from "./testing/sqlite-d1";

describe("independent activation eligibility", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    db = await createTestD1();
    db.raw.exec(`INSERT INTO offers(id,name,url) VALUES(1,'Offer','https://offer.example/');
      INSERT INTO landings(id,name,html) VALUES(1,'Landing','<a href="{offer}">Continue</a>');`);
  });
  afterEach(() => db.close());
  const check = (landings = [{ landing_id: "1" }], offers = [{ offer_id: "1" }]) =>
    independentActivationError(db, landings, offers);

  it("accepts an active controlled Landing and an active Offer, including omitted default weights", async () => {
    expect(await check()).toBeNull();
    expect(await check([])).toBeNull();
  });

  it("requires positive Offer weight and at least one active Offer", async () => {
    expect(await check([], [])).toMatch(/positive-weight Offer/);
    expect(await independentActivationError(db, [], [{ offer_id: "1", weight: 0 }])).toMatch(/positive-weight Offer/);
    db.raw.exec("UPDATE offers SET status='paused' WHERE id=1");
    expect(await check([])).toMatch(/active Offer/);
    db.raw.exec("UPDATE offers SET status='active',archived_at='2026-11-10' WHERE id=1");
    expect(await check([])).toMatch(/active Offer/);
  });

  it("does not treat a nonempty zero-weight Landing pool as Offer-only", async () => {
    expect(await independentActivationError(db, [{ landing_id: "1", weight: 0 }], [{ offer_id: "1" }])).toMatch(
      /positive-weight Landing/,
    );
  });

  it.each([
    "UPDATE landings SET type='redirect' WHERE id=1",
    "UPDATE landings SET html=NULL WHERE id=1",
    "UPDATE landings SET html='<script>const link=\"{offer}\"</script>' WHERE id=1",
    "UPDATE landings SET archived_at='2026-11-10' WHERE id=1",
  ])("rejects nondeliverable Landing content: %s", async (sql) => {
    db.raw.exec(sql);
    expect(await check()).toMatch(/local HTML/);
  });

  it("rejects an all-paused Landing pool but allows paused targets beside a runnable one", async () => {
    db.raw.exec("UPDATE landings SET state='paused' WHERE id=1");
    expect(await check()).toMatch(/active Landing/);
    db.raw.exec(`INSERT INTO landings(id,name,html) VALUES(2,'Second','<a href="{offer}">Continue</a>')`);
    expect(await check([{ landing_id: "1" }, { landing_id: "2" }])).toBeNull();
  });
});
