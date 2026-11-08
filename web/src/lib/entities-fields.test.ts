import { describe, expect, it } from "vitest";

import { ENTITY_CONFIGS, fieldValue } from "./entities";

describe("entity numeric field serialization", () => {
  it("preserves optional blanks as null and explicit zero as zero", () => {
    expect(
      fieldValue(
        ENTITY_CONFIGS.campaigns.fields.find((field) => field.key === "cookies_ttl")!,
        "",
      ),
    ).toBeNull();
    expect(
      fieldValue(
        ENTITY_CONFIGS.offers.fields.find((field) => field.key === "daily_cap")!,
        "",
      ),
    ).toBeNull();
    expect(
      fieldValue(
        ENTITY_CONFIGS.offers.fields.find((field) => field.key === "daily_cap")!,
        "0",
      ),
    ).toBe(0);
  });

  it("keeps declared numeric defaults when their inputs are blank", () => {
    const payout = ENTITY_CONFIGS.offers.fields.find((field) => field.key === "payout")!;
    const flowWeight = ENTITY_CONFIGS.flows.fields.find((field) => field.key === "weight")!;

    expect(fieldValue(payout, "")).toBe(0);
    expect(fieldValue(flowWeight, "")).toBe(100);
    expect(
      fieldValue(
        ENTITY_CONFIGS.flows.fields.find((field) => field.key === "position")!,
        "0",
      ),
    ).toBe(0);
  });
});
