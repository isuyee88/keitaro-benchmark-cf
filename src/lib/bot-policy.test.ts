import { describe, expect, it } from "vitest";
import { decideBotAction } from "./bot-policy";

describe("decideBotAction", () => {
  it("policy=block + confirmed verdict at/above threshold → block (matched)", () => {
    expect(
      decideBotAction({ policy: "block", minVerdict: "confirmed", verdict: "confirmed", forwarded: false }),
    ).toEqual({
      action: "block",
      matched: true,
      reason: "matched",
    });
  });

  it("verdict below threshold (suspected < confirmed) → off (below_threshold)", () => {
    expect(
      decideBotAction({ policy: "block", minVerdict: "confirmed", verdict: "suspected", forwarded: false }),
    ).toEqual({
      action: "off",
      matched: false,
      reason: "below_threshold",
    });
  });

  it("minVerdict=suspected + suspected verdict → block (matched)", () => {
    expect(
      decideBotAction({ policy: "block", minVerdict: "suspected", verdict: "suspected", forwarded: false }),
    ).toEqual({
      action: "block",
      matched: true,
      reason: "matched",
    });
  });

  it("forwarded request never hits, regardless of verdict", () => {
    expect(
      decideBotAction({ policy: "block", minVerdict: "confirmed", verdict: "confirmed", forwarded: true }),
    ).toEqual({
      action: "off",
      matched: false,
      reason: "forwarded",
    });
  });

  it("policy=off → off (no_policy)", () => {
    expect(decideBotAction({ policy: "off", minVerdict: "confirmed", verdict: "confirmed", forwarded: false })).toEqual(
      {
        action: "off",
        matched: false,
        reason: "no_policy",
      },
    );
  });

  it("policy=tag → off (no_policy): tag observes only, never changes behavior", () => {
    expect(decideBotAction({ policy: "tag", minVerdict: "confirmed", verdict: "confirmed", forwarded: false })).toEqual(
      {
        action: "off",
        matched: false,
        reason: "no_policy",
      },
    );
  });

  it("unknown verdict is below any minVerdict", () => {
    expect(decideBotAction({ policy: "block", minVerdict: "suspected", verdict: "unknown", forwarded: false })).toEqual(
      {
        action: "off",
        matched: false,
        reason: "below_threshold",
      },
    );
  });

  it("confirmed verdict satisfies both confirmed and suspected thresholds", () => {
    for (const minVerdict of ["confirmed", "suspected"] as const) {
      expect(decideBotAction({ policy: "redirect", minVerdict, verdict: "confirmed", forwarded: false }).action).toBe(
        "redirect",
      );
      expect(decideBotAction({ policy: "404", minVerdict, verdict: "confirmed", forwarded: false }).action).toBe("404");
    }
  });
});
