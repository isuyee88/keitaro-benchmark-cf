import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { liveTargetReferences } from "./target-lifecycle";
import { attachFlows } from "./campaign-flows";

// A shared Flow's per-Campaign default Offer can only be resolved from the association that will
// serve it. `flows.campaign_id` is a derived mirror naming one arbitrary association, and the old
// `SELECT f.*, link.campaign_id AS campaign_id` emitted TWO columns of that name so SQLite resolved
// the bare name to `f.*`'s mirror. Every row was then reported against the mirror Campaign and every
// default-Offer fallback resolved through the mirror Campaign's default: the served Campaign's own
// default Offer produced no blocker, so it could be archived out from under live traffic.
describe("live target references", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  const rows = (id: string) => {
    const query = liveTargetReferences("offers", id);
    return db
      .prepare(query.sql)
      .bind(...query.params)
      .all()
      .then((result: { results: Record<string, unknown>[] }) => result.results);
  };
  beforeEach(async () => {
    db = await createTestD1();
    db.raw.exec(
      "INSERT INTO campaigns(id,name,state,default_offer_id) VALUES(1,'Mirror','active','7'),(2,'Shared','active','9');" +
        "INSERT INTO offers(id,name,url) VALUES(7,'MirrorOnly','https://mirror.example/'),(9,'SharedDefault','https://shared.example/');" +
        "INSERT INTO flows(id,campaign_id,name,state,landing_offer_mode,offer_id,is_default) VALUES(10,'1','Shared','active','paired',NULL,1);" +
        "INSERT INTO flow_schema_rows(flow_id,landing_id,offer_id,weight) VALUES('10','','',100)",
    );
    // Both Campaigns hold the association, so the mirror stays pinned to Campaign 1.
    await attachFlows(db, "10", ["1", "2"]);
    expect(db.raw.prepare("SELECT campaign_id FROM flows WHERE id=10").get()).toEqual({ campaign_id: "1" });
  });
  afterEach(() => db.close());

  it("blocks each Campaign's own default Offer against its own association", async () => {
    expect(await rows("7")).toEqual([{ campaignId: "1", flowId: "10" }]);
    // The row the mirror-keyed form could not produce.
    expect(await rows("9")).toEqual([{ campaignId: "2", flowId: "10" }]);
  });
});
