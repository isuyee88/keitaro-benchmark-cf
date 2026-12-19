// campaign-mab.test.ts —— Campaign 多 Offer MAB 调权（预览推荐 + 应用到 offer 池）单测。
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";
import { loadCampaignMabStats, applyCampaignMabPlan, revertCampaignMabPlan, MabStats } from "./campaign-mab";
import { computeMabOfferWeights } from "./mab-weights";

describe("Campaign MAB 动态调权", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;

  beforeEach(async () => {
    db = await createTestD1();
    db.raw.exec(`
      INSERT INTO campaigns(id, name, state) VALUES ('1', 'Camp A', 'active');
      INSERT INTO offers(id, name, url, status) VALUES (1, 'Offer A', 'https://a.example/', 'active');
      INSERT INTO offers(id, name, url, status) VALUES (2, 'Offer B', 'https://b.example/', 'active');
      INSERT INTO flows(id, campaign_id, name, state) VALUES (1, '1', 'Flow PH', 'active');
      INSERT INTO campaign_flows(campaign_id, flow_id, position) VALUES ('1', '1', 0);
      INSERT INTO flow_offer_pool(flow_id, offer_id, weight, position) VALUES (1, 1, 50, 0);
      INSERT INTO flow_offer_pool(flow_id, offer_id, weight, position) VALUES (1, 2, 50, 1);
    `);
  });

  function analyticsWithAe(rows: Record<string, unknown>[]) {
    return {
      query: vi.fn(async () => ({ data: rows })),
    };
  }

  it("按近 7d clicks/revenue 生成贝叶斯平滑 EPC 推荐权重（高 EPC 吃大头，总和=100）", async () => {
    // Offer A: 100 clicks，转化收入 $4（EPC .04）；Offer B: 100 clicks，0 转化（EPC 0）。
    const now = new Date().toISOString();
    await db.raw.exec(`
      INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at) VALUES
        ('c1','k1','1','1','approved',2,'${now}'),
        ('c2','k2','1','1','approved',2,'${now}');
    `);
    const envAnalytics = analyticsWithAe([
      { offerId: "1", clicks: 100 },
      { offerId: "2", clicks: 100 },
    ]);

    const stats = await loadCampaignMabStats(db, envAnalytics as never, "1");
    expect(stats.flows).toBe(1);
    expect(stats.offers).toBe(2);
    const items = stats.byFlow[0].offers;
    const a = items.find((x) => x.offerId === "1")!;
    const b = items.find((x) => x.offerId === "2")!;
    expect(a.conversions).toBe(2);
    expect(a.revenue).toBe(4);
    expect(a.recommendedWeight + b.recommendedWeight).toBe(100);
    expect(a.recommendedWeight).toBeGreaterThan(70);
    expect(b.recommendedWeight).toBeGreaterThanOrEqual(10); // 探索下限
  });

  it("apply 把推荐权重写回 flow_offer_pool 并 bump flow_campaign_publications.generation", async () => {
    await db.raw.exec(`
      INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at) VALUES
        ('c1','k1','1','1','approved',4,'${new Date().toISOString()}');
    `);
    const envAnalytics = analyticsWithAe([
      { offerId: "1", clicks: 100 },
      { offerId: "2", clicks: 100 },
    ]);
    const before = (await db.raw
      .prepare("SELECT generation FROM flow_campaign_publications WHERE campaign_id='1'")
      .get()) as { generation?: number } | undefined;

    const stats = await loadCampaignMabStats(db, envAnalytics as never, "1");
    const result = await applyCampaignMabPlan(db, stats as unknown as MabStats);
    expect(result.applied).toBe(2);
    expect(result.flows).toBe(1);

    const w1 = (await db.raw.prepare("SELECT weight FROM flow_offer_pool WHERE flow_id=1 AND offer_id=1").get()) as {
      weight: number;
    };
    const w2 = (await db.raw.prepare("SELECT weight FROM flow_offer_pool WHERE flow_id=1 AND offer_id=2").get()) as {
      weight: number;
    };
    expect(w1.weight + w2.weight).toBe(100);
    expect(w1.weight).toBeGreaterThan(70);

    const after = (await db.raw
      .prepare("SELECT generation FROM flow_campaign_publications WHERE campaign_id='1'")
      .get()) as { generation?: number } | null;
    expect(after).not.toBeNull();
    expect((before?.generation ?? 0) - (after?.generation ?? 0)).toBeLessThan(0); // generation 递增
  });

  it("#1190 F6: apply 写入 admin_logs 审计快照（含 actor 与 before/after 权重）", async () => {
    await db.raw.exec(`
      INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at) VALUES
        ('c1','k1','1','1','approved',4,'${new Date().toISOString()}');
    `);
    const envAnalytics = analyticsWithAe([
      { offerId: "1", clicks: 100 },
      { offerId: "2", clicks: 100 },
    ]);

    const stats = await loadCampaignMabStats(db, envAnalytics as never, "1");
    const result = await applyCampaignMabPlan(db, stats as unknown as MabStats, {
      campaignId: "1",
      actor: "ops-admin@example.com",
    });
    expect(result.applied).toBe(2);
    expect(result.changes).toHaveLength(2);
    expect(result.changes.every((c) => c.before === 50)).toBe(true);

    const audit = (await db.raw
      .prepare("SELECT category, entity_type, entity_id, action, metadata FROM admin_logs WHERE action='mab_apply'")
      .get()) as {
      category: string;
      entity_type: string;
      entity_id: string;
      action: string;
      metadata: string;
    } | null;
    expect(audit).not.toBeNull();
    expect(audit?.category).toBe("audit");
    expect(audit?.entity_type).toBe("campaign");
    expect(audit?.entity_id).toBe("1");
    const meta = JSON.parse(audit?.metadata ?? "{}") as {
      actor: string;
      applied: number;
      changes: Array<{ flowId: string; offerId: string; before: number; after: number }>;
    };
    expect(meta.actor).toBe("ops-admin@example.com");
    expect(meta.applied).toBe(2);
    expect(meta.changes).toEqual(result.changes);
  });

  it("#1190 F6: revert 基于最近 mab_apply 审计快照恢复权重并写入 mab_revert 审计", async () => {
    const missing = await revertCampaignMabPlan(db, "1", "ops-admin@example.com");
    expect(missing.ok).toBe(false);
    expect(missing.reverted).toBe(0);

    await db.raw.exec(`
      INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, status, revenue, created_at) VALUES
        ('c1','k1','1','1','approved',4,'${new Date().toISOString()}');
    `);
    const envAnalytics = analyticsWithAe([
      { offerId: "1", clicks: 100 },
      { offerId: "2", clicks: 100 },
    ]);
    const stats = await loadCampaignMabStats(db, envAnalytics as never, "1");
    await applyCampaignMabPlan(db, stats as unknown as MabStats, { campaignId: "1", actor: "ops-admin@example.com" });

    const rev = await revertCampaignMabPlan(db, "1", "ops-revert@example.com");
    expect(rev.ok).toBe(true);
    expect(rev.reverted).toBe(2);
    expect(rev.sourceAuditId).toBeGreaterThan(0);

    const w1 = (await db.raw.prepare("SELECT weight FROM flow_offer_pool WHERE flow_id=1 AND offer_id=1").get()) as {
      weight: number;
    };
    const w2 = (await db.raw.prepare("SELECT weight FROM flow_offer_pool WHERE flow_id=1 AND offer_id=2").get()) as {
      weight: number;
    };
    expect(w1.weight).toBe(50);
    expect(w2.weight).toBe(50);

    const revertLog = (await db.raw
      .prepare("SELECT action, metadata FROM admin_logs WHERE action='mab_revert'")
      .get()) as { action: string; metadata: string } | null;
    expect(revertLog?.action).toBe("mab_revert");
    const revMeta = JSON.parse(revertLog?.metadata ?? "{}") as {
      actor: string;
      sourceAuditId: number;
      reverted: number;
    };
    expect(revMeta.actor).toBe("ops-revert@example.com");
    expect(revMeta.sourceAuditId).toBe(rev.sourceAuditId);
    expect(revMeta.reverted).toBe(2);
  });

  it("#1746 PR 2.2a: computeMabOfferWeights 0 点击保留原权重、>100 Offer 总和严格为 100", () => {
    const zeroClicks = computeMabOfferWeights([
      { offerId: "1", clicks: 0, revenue: 0, currentWeight: 70 },
      { offerId: "2", clicks: 0, revenue: 0, currentWeight: 30 },
    ]);
    expect(zeroClicks.map((r) => r.recommendedWeight)).toEqual([70, 30]);

    const manyOffers = Array.from({ length: 120 }, (_, i) => ({
      offerId: String(i + 1),
      clicks: 10,
      revenue: i === 0 ? 5 : 0.1,
      currentWeight: 1,
    }));
    const manyWeights = computeMabOfferWeights(manyOffers);
    expect(manyWeights).toHaveLength(120);
    expect(manyWeights.reduce((sum, r) => sum + r.recommendedWeight, 0)).toBe(100);
    expect(manyWeights.every((r) => r.recommendedWeight >= 0)).toBe(true);
  });

  it("#1746 PR 2.2a: applyCampaignMabPlan 通过 db.batch 原子提交全部权重更新", async () => {
    const batchSpy = vi.spyOn(db, "batch");
    const envAnalytics = analyticsWithAe([
      { offerId: "1", clicks: 100 },
      { offerId: "2", clicks: 100 },
    ]);
    const stats = await loadCampaignMabStats(db, envAnalytics as never, "1");
    const res = await applyCampaignMabPlan(db, stats as unknown as MabStats);
    expect(res.applied).toBe(2);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(batchSpy.mock.calls[0][0]).toHaveLength(2);
  });
});
