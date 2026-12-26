import { describe, expect, it } from "vitest";
import { betaWinProbability, evaluateAbVariants } from "./ab-significance";

describe("shared/ab-significance", () => {
  it("returns 0.5 for identical conversion rates and high probability for clear outperformers", () => {
    expect(betaWinProbability(200, 20, 200, 20)).toBeCloseTo(0.5, 4);
    expect(betaWinProbability(500, 45, 500, 20)).toBeGreaterThan(0.99);
    expect(betaWinProbability(500, 20, 500, 45)).toBeLessThan(0.01);
  });

  it("guards small-sample noise as insufficient_sample even when CR looks high", () => {
    const evaluated = evaluateAbVariants([
      { id: "offer-a", clicks: 5, conversions: 2, revenue: 100 },
      { id: "offer-b", clicks: 5, conversions: 0, revenue: 0 },
    ]);

    expect(evaluated[0].sampleSufficient).toBe(false);
    expect(evaluated[0].verdict).toBe("insufficient_sample");
    expect(evaluated[1].verdict).toBe("insufficient_sample");
  });

  it("declares winner and loser when sample floor and 95% P2BB threshold are met", () => {
    const evaluated = evaluateAbVariants([
      { id: "lander-a", clicks: 400, conversions: 40, revenue: 1800 },
      { id: "lander-b", clicks: 400, conversions: 16, revenue: 720 },
    ]);

    expect(evaluated[0].verdict).toBe("winner");
    expect(evaluated[0].winProbability).toBeGreaterThan(0.99);
    expect(evaluated[0].epc).toBeCloseTo(4.5, 2);

    expect(evaluated[1].verdict).toBe("loser");
    expect(evaluated[1].winProbability).toBeLessThan(0.01);
  });

  it("returns inconclusive for close variants with sufficient sample size", () => {
    const evaluated = evaluateAbVariants([
      { id: "v1", clicks: 300, conversions: 24, revenue: 960 },
      { id: "v2", clicks: 300, conversions: 21, revenue: 840 },
    ]);

    expect(evaluated[0].sampleSufficient).toBe(true);
    expect(evaluated[0].verdict).toBe("inconclusive");
    expect(evaluated[1].verdict).toBe("inconclusive");
  });
});
