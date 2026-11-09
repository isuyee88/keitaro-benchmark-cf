import { describe, expect, it } from "vitest";
import { groupedDimensionQuery, mapGroupRows } from "./report";

describe("#216 Analytics SQL grouped ordering compatibility", () => {
  it("keeps physical group columns in the projection and stable pagination ordering", () => {
    const query = groupedDimensionQuery(
      ["offerId", "country"],
      "2026-11-08T00:00:00Z",
      { campaignId: "1" },
      { limit: 2, offset: 2 },
      "2026-11-09T00:00:00Z",
    );
    expect(query.sql).toContain("blob2,\n  blob6,");
    expect(query.sql).not.toMatch(/AS d\d/);
    expect(query.sql).toContain("ORDER BY clicks DESC, blob2, blob6");
    expect(query.sql).toContain("LIMIT 3\nOFFSET 2");
    expect(query.params).toEqual({
      since: "2026-11-08T00:00:00Z",
      until: "2026-11-09T00:00:00Z",
      f_campaignId: "1",
    });
  });

  it("maps physical columns to ordered public values without losing zero or empty values", () => {
    const input = Object.freeze({ blob2: "offer-1", blob6: "", index1: 0, clicks: "3", bots: "1" });
    expect(mapGroupRows([input], ["country", "campaignId", "offerId"])[0]).toMatchObject({
      values: ["", "0", "offer-1"],
      clicks: 3,
      bots: 1,
    });
    expect(input).not.toHaveProperty("values");
  });

  it("retains compatibility with older aliased rows and null dimensions", () => {
    expect(mapGroupRows([{ d0: "legacy", d1: null }], ["offerId", "country"])[0].values).toEqual([
      "legacy",
      "",
    ]);
  });
});
