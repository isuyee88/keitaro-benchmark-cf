import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { executeApprovedProposal, reviewProposal, saveProposal } from "./optimizer-engine";

describe("optimizer-engine executeApprovedProposal (#1190 P1-m)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;

  beforeEach(async () => {
    DB = await createTestD1();
    DB.raw.exec(`
      INSERT INTO campaigns(id, name, state, blacklist) VALUES (1, 'Camp 1', 'active', '[]');
      INSERT INTO flows(id, campaign_id, name, state, runtime_revision) VALUES (10, '1', 'Flow 10', 'active', 'rev-1');
      INSERT INTO offers(id, name, url, status) VALUES (20, 'Offer 20', 'https://offer.example', 'active');
    `);
  });

  afterEach(() => DB.close());

  it("rejects pending/rejected proposals and only executes approved ones", async () => {
    const id = await saveProposal(DB, {
      campaignId: "1",
      targetType: "flow",
      targetId: "10",
      action: "pause",
      reason: "ROI -60%",
      metrics: { clicks: 100, conversions: 0, spend: 20, revenue: 0, roi: -100 },
    });

    const pendingRes = await executeApprovedProposal(DB, id, "admin");
    expect(pendingRes).toMatchObject({ ok: false, code: "invalid_state" });

    expect(await reviewProposal(DB, id, "approved", "reviewer-1")).toBe(true);
    const execRes = await executeApprovedProposal(DB, id, "executor-1");
    expect(execRes).toMatchObject({
      ok: true,
      code: "executed",
      before: { state: "active" },
      after: { state: "inactive", executedBy: "executor-1" },
    });

    const flow = (await DB.prepare("SELECT state FROM flows WHERE id = 10").first()) as { state: string };
    expect(flow.state).toBe("inactive");

    const replay = await executeApprovedProposal(DB, id, "executor-1");
    expect(replay).toMatchObject({ ok: false, code: "invalid_state" });
  });

  it("supports offer pause and safely rejects unsupported scale_up action", async () => {
    const offerId = await saveProposal(DB, {
      campaignId: "1",
      targetType: "offer",
      targetId: "20",
      action: "pause",
      reason: "ROI -50%",
      metrics: { clicks: 50, conversions: 0, spend: 15, revenue: 0, roi: -100 },
    });
    await reviewProposal(DB, offerId, "approved", "admin");
    const offerExec = await executeApprovedProposal(DB, offerId, "admin");
    expect(offerExec).toMatchObject({ ok: true, code: "executed", after: { status: "paused" } });

    const scaleId = await saveProposal(DB, {
      campaignId: "1",
      targetType: "offer",
      targetId: "20",
      action: "scale_up",
      reason: "ROI +80%",
      metrics: { clicks: 200, conversions: 10, spend: 20, revenue: 36, roi: 80 },
    });
    await reviewProposal(DB, scaleId, "approved", "admin");
    const scaleExec = await executeApprovedProposal(DB, scaleId, "admin");
    expect(scaleExec).toMatchObject({ ok: false, code: "unsupported_action" });
  });

  it("blocks all optimization proposals fail-closed when ProfitDataQuality.safeForAutoOptimize is false", async () => {
    const { generateOptimizationProposals } = await import("./optimizer-engine");
    const { evaluateProfitDataQuality } = await import("./profit-quality");

    const rows = [
      {
        campaignId: "59",
        targetType: "zone" as const,
        targetId: "zone-bad",
        clicks: 40,
        conversions: 0,
        spend: 25,
        revenue: 0,
        payout: 5,
      },
      {
        campaignId: "59",
        targetType: "zone" as const,
        targetId: "zone-good",
        clicks: 100,
        conversions: 8,
        spend: 20,
        revenue: 40,
        payout: 5,
      },
    ];

    const unsafeQuality = evaluateProfitDataQuality({
      unconvertedCount: 2,
      mappedSpend: 20,
      unmappedSpend: 10,
      windowEndIso: "2026-12-12T14:00:00.000Z",
      nowIso: "2026-12-12T14:10:00.000Z",
      maturityLagHours: 6,
    });
    expect(unsafeQuality.safeForAutoOptimize).toBe(false);
    expect(generateOptimizationProposals(rows, {}, unsafeQuality)).toEqual([]);

    const safeQuality = evaluateProfitDataQuality({
      unconvertedCount: 0,
      mappedSpend: 45,
      unmappedSpend: 0,
      windowEndIso: "2026-12-11T00:00:00.000Z",
      nowIso: "2026-12-12T14:00:00.000Z",
      maturityLagHours: 6,
    });
    expect(safeQuality.safeForAutoOptimize).toBe(true);
    const allowed = generateOptimizationProposals(rows, {}, safeQuality);
    expect(allowed.length).toBe(2);
  });
});
