import { describe, expect, it } from "vitest";
import { offerCapacityText } from "./offer-capacity";

const available = (extra: Record<string, unknown> = {}) => ({
  status: "available",
  value: {
    enabled: true,
    exhausted: false,
    day: { used: 2, limit: 5, remaining: 3 },
    total: { used: 12, limit: 20, remaining: 8 },
    ...extra,
  },
});

describe("Offer capacity presentation", () => {
  it("shows both cap windows and names an exhausted Offer", () => {
    expect(offerCapacityText(available())).toBe("Day 3 / 5 left · Total 8 / 20 left");
    expect(offerCapacityText(available({ exhausted: true }))).toBe("Exhausted · Day 3 / 5 left · Total 8 / 20 left");
  });
  it("distinguishes disabled, unlimited and unavailable readings", () => {
    expect(offerCapacityText(available({ enabled: false }))).toBe("Disabled");
    expect(
      offerCapacityText(
        available({ day: { used: 2, limit: null, remaining: null }, total: { used: 2, limit: null, remaining: null } }),
      ),
    ).toBe("Unlimited");
    for (const bad of [
      null,
      undefined,
      {},
      { status: "unavailable" },
      available({ day: { used: 0, limit: 4, remaining: -1 } }),
      available({ total: { used: 0, limit: 4, remaining: NaN } }),
    ])
      expect(offerCapacityText(bad)).toBe("Unavailable");
  });
  it("renders a zero cap as exhausted and preserves a single finite window", () => {
    expect(
      offerCapacityText(
        available({
          exhausted: true,
          day: { used: 0, limit: 0, remaining: 0 },
          total: { used: 0, limit: null, remaining: null },
        }),
      ),
    ).toBe("Exhausted · Day 0 / 0 left");
    expect(offerCapacityText(available({ day: { used: 2, limit: null, remaining: null } }))).toBe("Total 8 / 20 left");
  });
});
