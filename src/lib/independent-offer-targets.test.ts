import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { prepareIndependentOfferTargets, prepareIndependentTargetEdit } from "./independent-offer-targets";
import { safeIndependentOfferUrl } from "./independent-offer-url";

describe("independent target guard edge conditions", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    db = await createTestD1();
    db.exec(
      "INSERT INTO offers(id,name,url) VALUES(1,'A','https://external.example/'); INSERT INTO campaigns(id,name,state) VALUES(1,'C','active')",
    );
  });
  afterEach(() => db.close());
  const detail = (over: Record<string, unknown> = {}) => ({
    campaign_id: "1",
    offer_pool: [{ offer_id: "1" }],
    ...over,
  });
  const check = (over: Record<string, unknown> = {}) =>
    prepareIndependentOfferTargets(db, detail(), "https://tracker.example/admin", over);

  it.each([
    ["invalid", "https://tracker.example", false],
    ["https://external.example", "invalid", false],
    ["https://external.example", "https://tracker.example/", false],
    ["ftp://external.example", "https://tracker.example", false],
    ["https://user:password@external.example", "https://tracker.example", false],
    ["http://tracker.example./path", "https://tracker.example", false],
    ["https://tracker.example:8443/path", "https://tracker.example", true],
    ["http://external.example", "https://tracker.example", true],
  ])("uses the shared runtime predicate for %s and %s", (url, audience, expected) => {
    expect(safeIndependentOfferUrl(url as string, audience as string)).toBe(expected);
  });

  it("rejects an invalid canonical origin and missing, paused or archived fallback Offers", async () => {
    expect(await check({ trackerOrigin: "invalid" })).toHaveProperty("error");
    db.exec("UPDATE offers SET conversion_cap_enabled=1,daily_cap=0,alternative_offer_id='2' WHERE id=1");
    expect(await check()).toHaveProperty("error");
    db.exec("INSERT INTO offers(id,name,url,status) VALUES(2,'B','https://second.example','paused')");
    expect(await check()).toHaveProperty("error");
    db.exec("UPDATE offers SET status='active',archived_at='2026-11-13' WHERE id=2");
    expect(await check()).toHaveProperty("error");
  });

  it("rejects alternative cycles and chains longer than the public runtime accepts", async () => {
    db.exec("UPDATE offers SET conversion_cap_enabled=1,total_cap=0,alternative_offer_id='1' WHERE id=1");
    expect(await check()).toHaveProperty("error", expect.stringMatching(/loop|hop/));
    for (let id = 2; id <= 9; id++)
      db.exec(
        `INSERT INTO offers(id,name,url,conversion_cap_enabled,total_cap,alternative_offer_id) VALUES(${id},'O${id}','https://offer${id}.example',1,0,${id < 9 ? `'${id + 1}'` : "NULL"})`,
      );
    db.exec("UPDATE offers SET alternative_offer_id='2' WHERE id=1");
    expect(await check()).toHaveProperty("error", expect.stringMatching(/hop/));
    db.exec("UPDATE offers SET alternative_offer_id=NULL,conversion_cap_enabled=0 WHERE id=8");
    expect(await check()).toHaveProperty("sql");
  });

  it("rejects zero capacity without a runnable alternative, including a reachable terminal Offer", async () => {
    db.exec("UPDATE offers SET conversion_cap_enabled=1,total_cap=0 WHERE id=1");
    expect(await check()).toHaveProperty("error", expect.stringMatching(/zero capacity.*alternative/));
    db.exec(
      "INSERT INTO offers(id,name,url,conversion_cap_enabled,daily_cap) VALUES(2,'B','https://second.example',1,0); UPDATE offers SET alternative_offer_id='2' WHERE id=1",
    );
    expect(await check()).toHaveProperty("error", expect.stringMatching(/Offer 2.*zero capacity.*alternative/));
    db.exec("UPDATE offers SET conversion_cap_enabled=0 WHERE id=2");
    expect(await check()).toHaveProperty("sql");
  });

  it("ignores unreachable alternatives and zero-weight pool rows, deduplicating shared reachable roots", async () => {
    db.exec("UPDATE offers SET alternative_offer_id='999' WHERE id=1");
    expect(await check()).toHaveProperty("sql");
    const result = await prepareIndependentOfferTargets(
      db,
      detail({ offer_pool: [{ offer_id: "1" }, { offer_id: "1" }, { offer_id: "999", weight: 0 }] }),
      "https://tracker.example",
    );
    expect(result).toHaveProperty("sql");
    expect(JSON.parse((result as { params: string[] }).params[0]).offers).toHaveLength(1);
    expect(await prepareIndependentOfferTargets(db, {}, "https://tracker.example")).toHaveProperty("sql");
  });

  // A shared Flow's routing must be validated against the Campaign that will actually serve it.
  // Reading `detail.campaign_id` (the derived mirror) audited the wrong Campaign's domain audience
  // and bound the wrong Campaign's domain_id into the durability guard.
  it("validates against the requested Campaign, not the mirror column", async () => {
    db.exec(
      "INSERT INTO campaigns(id,name,state) VALUES(2,'Shared','active'); INSERT INTO domains(id,hostname) VALUES(2,'shared.example'); INSERT INTO campaigns(id,name,state,domain_id) VALUES(3,'Real','active',2)",
    );
    db.exec("UPDATE campaigns SET domain_id=2 WHERE id=1");
    // Offer URL sits on shared.example, which only the requested Campaign's domain allows.
    db.exec("UPDATE offers SET url='https://shared.example/lp' WHERE id=1");
    expect(await prepareIndependentOfferTargets(db, detail(), "https://tracker.example/admin")).toHaveProperty(
      "error",
      expect.stringContaining("external"),
    );
    const guard = await prepareIndependentOfferTargets(db, detail(), "https://tracker.example/admin", {
      campaignId: "2",
    });
    if ("error" in guard) throw Error(guard.error);
    expect(JSON.parse(guard.params[0] as string).campaigns).toMatchObject([{ id: "2" }]);
  });

  it("requires an existing selected Domain and guards its checked hostname", async () => {
    db.exec("UPDATE campaigns SET domain_id='99' WHERE id=1");
    expect(await check()).toHaveProperty("error", expect.stringContaining("domain to exist"));
    db.exec("INSERT INTO domains(id,hostname) VALUES(99,'campaign.example')");
    const guard = await check();
    if ("error" in guard) throw Error(guard.error);
    expect(
      await db
        .prepare(`SELECT 1 WHERE ${guard.sql}`)
        .bind(...guard.params)
        .first(),
    ).not.toBeNull();
    db.exec("UPDATE domains SET hostname='external.example' WHERE id=99");
    expect(
      await db
        .prepare(`SELECT 1 WHERE ${guard.sql}`)
        .bind(...guard.params)
        .first(),
    ).toBeNull();
  });

  it("rejects a dependent Flow changed between scope capture and detailed validation", async () => {
    db.exec(
      "INSERT INTO flows(id,campaign_id,name,landing_offer_mode) VALUES(1,'1','F','independent'); INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES(1,1)",
    );
    const editOffer = () =>
      prepareIndependentTargetEdit(
        db,
        "offers",
        "1",
        { name: "A", url: "https://external.example", status: "active" },
        "https://tracker.example",
      );
    expect(await editOffer()).toHaveProperty("guard", expect.any(Function));

    // The scope query has finished when loadFlowDetail starts its D1 batch.
    const batch = db.batch;
    const detailRead = vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      db.exec("UPDATE flows SET runtime_revision='changed' WHERE id=1");
      return batch(statements);
    });
    expect(await editOffer()).toEqual({ error: "dependent independent Flow changed; reload before saving" });
    expect(detailRead).toHaveBeenCalledTimes(1);
  });
});
