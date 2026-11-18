import { describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { readLandingOfferCounts } from "./entities";

describe("#144 offer_count for landings", () => {
  it("counts distinct offers reached via flows.offer_id (int ids / TEXT refs)", async () => {
    const db = await createTestD1();
    try {
      await db.prepare("INSERT INTO campaigns(id,name) VALUES(1,'c')").run();
      // landings/flows.id are INTEGER after the int-id swap; ref columns are TEXT of the int id.
      await db.prepare("INSERT INTO landings(id,name,campaign_id) VALUES(7,'L','1'),(8,'O','1')").run();
      await db
        .prepare(
          "INSERT INTO flows(id,campaign_id,name,offer_id,landing_id) VALUES(10,'1','A','o1','7'),(11,'1','B','o1','7'),(12,'1','C','o2','7')",
        )
        .run();

      const counts = await readLandingOfferCounts(db, [{ id: 7 }, { id: 8 }, { id: 999 }]);
      expect(counts.get("7")).toBe(2);
      expect(counts.get("8")).toBe(0);
      expect(counts.get("999")).toBe(0);
    } finally {
      await db.close();
    }
  });
});
