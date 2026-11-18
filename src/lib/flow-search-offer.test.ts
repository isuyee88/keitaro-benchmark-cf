import { describe, expect, it } from "vitest";
import { ENTITIES, listEntityPaged, serializeEntityRows } from "./entities";
import { createTestD1 } from "./testing/sqlite-d1";

describe("#148 flow search by referenced offer", () => {
  it("matches a flow by its direct offer_id and by its independent offer pool", async () => {
    const db = await createTestD1();
    try {
      await db.prepare("INSERT INTO campaigns(id,name) VALUES(1,'c')").run();
      await db
        .prepare(
          "INSERT INTO offers(id,name,url,status) VALUES(1,'Alpha Offer','https://a/','active'),(2,'Beta Offer','https://b/','active')",
        )
        .run();
      // f1 references Alpha directly (offer_id TEXT of int id); f2 (named plainly) references Beta via the pool.
      await db
        .prepare(
          "INSERT INTO flows(id,campaign_id,name,offer_id,landing_id) VALUES(10,'1','Plain One','1',NULL),(11,'1','Plain Two',NULL,NULL)",
        )
        .run();
      await db.prepare("INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES(11,2)").run();

      const def = ENTITIES.flows;
      const run = async (q: string) => {
        const built = listEntityPaged(def, 50, 0, { search: q });
        const res = await db
          .prepare(built.sql)
          .bind(...built.params)
          .all();
        return serializeEntityRows((res.results ?? []) as Record<string, unknown>[]).map((r) => String(r.id));
      };
      expect(await run("alpha")).toEqual(["10"]); // by direct offer reference
      expect(await run("beta")).toEqual(["11"]); // by pool offer reference
      expect(await run("plain")).toEqual(expect.arrayContaining(["10", "11"])); // by flow name
      expect(await run("nope")).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
