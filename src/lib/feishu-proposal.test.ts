import { describe, expect, it } from "vitest";
import { buildFeishuProposalCard } from "./feishu-proposal";

describe("buildFeishuProposalCard (#985)", () => {
  it("returns null for empty proposals", () => {
    expect(buildFeishuProposalCard([])).toBeNull();
  });

  it("formats stop-loss proposals as orange interactive card", () => {
    const card = buildFeishuProposalCard(
      [
        {
          id: "p-1",
          campaignId: "42",
          targetType: "zone",
          targetId: "z-9",
          action: "blacklist",
          reason: "Spent $12.00 (>= 2x payout $5.00) with 0 conversions",
          metrics: { clicks: 100, conversions: 0, spend: 12, revenue: 0, roi: -100 },
        },
      ],
      Date.parse("2026-12-07T00:00:00.000Z"),
    );
    expect(card).not.toBeNull();
    expect(card!.card.header.template).toBe("orange");
    expect(card!.card.elements[0].text.content).toContain("拉黑止损");
    expect(card!.card.elements[0].text.content).toContain("z-9");
  });
});
