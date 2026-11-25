import { describe, expect, it } from "vitest";
import { ENTITY_CONFIGS } from "./entities";

describe("campaign cost auto form default (B1/A3)", () => {
  it("defaults the cost_auto checkbox to on for new campaigns", () => {
    const field = ENTITY_CONFIGS.campaigns.fields.find((f) => f.key === "cost_auto")!;
    expect(field.type).toBe("checkbox");
    expect(field.defaultValue).toBe(1);
  });
});
