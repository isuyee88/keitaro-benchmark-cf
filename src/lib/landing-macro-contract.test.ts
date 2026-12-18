import { describe, expect, it } from "vitest";
import {
  BLOCKED_ELEMENTS,
  CONTEXT_MACRO_TEST_SOURCE,
  INERT_ATTRIBUTES,
  MACRO_SOURCE,
  MAX_MACRO_LENGTH,
  RANDOM_ALPHABET,
  generateRandomMacro,
} from "./landing-macro-contract";

describe("landing-macro-contract SSOT", () => {
  it("MACRO_SOURCE matches context + offer_name/offer_value", () => {
    const re = new RegExp(MACRO_SOURCE, "gi");
    expect("{click_id} and {offer_value:payout}".match(re)).toMatchObject(["{click_id}", "{offer_value:payout}"]);
    expect("{sub_id_10}".match(re)).toEqual(["{sub_id_10}"]);
    expect("{no_such}".match(re)).toBeNull();
  });

  it("CONTEXT_MACRO_TEST_SOURCE is capture-free context test", () => {
    const re = new RegExp(CONTEXT_MACRO_TEST_SOURCE, "i");
    expect(re.test("{campaign_id}")).toBe(true);
    expect(re.test("{offer}")).toBe(false);
  });

  it("generateRandomMacro yields 8 chars from the alphabet", () => {
    const random = generateRandomMacro();
    expect(random).toHaveLength(8);
    for (const char of random) expect(RANDOM_ALPHABET).toContain(char);
  });

  it("blocked/inert sets are the contract", () => {
    expect(BLOCKED_ELEMENTS.has("script")).toBe(true);
    expect(BLOCKED_ELEMENTS.has("textarea")).toBe(true);
    expect(INERT_ATTRIBUTES.has("title")).toBe(true);
    expect(INERT_ATTRIBUTES.has("href")).toBe(false);
    expect(INERT_ATTRIBUTES.has("onclick")).toBe(false);
    expect(MAX_MACRO_LENGTH).toBe(114);
  });
});
