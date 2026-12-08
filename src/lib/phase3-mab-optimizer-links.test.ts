// phase3-mab-optimizer-links.test.ts —— Phase 3 智能盈利闭环单测：
// 1) computeMabOfferWeights 贝叶斯平滑 EPC 动态调权（高 EPC 吃大头，保留 10% 探索下限，总权重=100）；
// 2) Optimizer 2.0 样本置信度守卫（少于 minClicksForStopLoss 的小样本不误杀，高花费/足样本精准产出 stop-loss/scale_up）；
// 3) GET /api/admin/landings/:id/references 返回引用该着陆页的 Campaigns/Flows。
import { describe, expect, it } from "vitest";

import { computeMabOfferWeights } from "./mab-weights";
import { bayesianSmoothedCr, generateOptimizationProposals } from "./optimizer-engine";
import { createTestD1 } from "./testing/sqlite-d1";
import { signJwt } from "./jwt";
import { app } from "../app";
import type { Env } from "../types";

describe("Phase 3 MAB 多 Offer 动态调权", () => {
  it("按贝叶斯平滑 EPC 分配权重，高产出 Offer 获得更高权重且保留探索下限、总和=100", () => {
    const res = computeMabOfferWeights([
      { offerId: "1", clicks: 200, revenue: 40, currentWeight: 50 }, // EPC = 0.20
      { offerId: "2", clicks: 200, revenue: 2, currentWeight: 50 }, // EPC = 0.01
    ]);
    expect(res).toHaveLength(2);
    const w1 = res.find((x) => x.offerId === "1")!;
    const w2 = res.find((x) => x.offerId === "2")!;
    expect(w1.recommendedWeight + w2.recommendedWeight).toBe(100);
    expect(w1.recommendedWeight).toBeGreaterThan(70);
    expect(w2.recommendedWeight).toBeGreaterThanOrEqual(10);
  });
});

describe("Phase 3 Optimizer 2.0 贝叶斯置信度守卫", () => {
  it("样本量过小（<15 点击且未超 3x payout）时观察不误杀；样本充足且 0 转化高花费时生成 blacklist", () => {
    expect(bayesianSmoothedCr(0, 0)).toBeGreaterThan(0);

    const early = generateOptimizationProposals([
      {
        campaignId: "61",
        targetType: "zone",
        targetId: "z-early",
        clicks: 3,
        conversions: 0,
        spend: 0.8,
        revenue: 0,
        payout: 0.4,
      },
    ]);
    expect(early).toHaveLength(0);

    const confirmed = generateOptimizationProposals([
      {
        campaignId: "61",
        targetType: "zone",
        targetId: "194308525",
        clicks: 20,
        conversions: 0,
        spend: 1.31,
        revenue: 0,
        payout: 0.4,
      },
    ]);
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]).toMatchObject({ action: "blacklist", targetId: "194308525" });
  });
});

describe("Phase 3 Landing ↔ Flow 双向关联接口", () => {
  it("GET /api/admin/landings/:id/references 返回引用了该着陆页的 Campaign 与 Flow", async () => {
    const db = await createTestD1();
    db.raw.exec(`
      INSERT INTO campaigns(id, name, state) VALUES (1, 'Camp Alpha', 'active');
      INSERT INTO landings(id, name, type, html, state) VALUES (10, 'LP Main', 'local', '<a href="{offer}">Go</a>', 'active');
      INSERT INTO flows(id, campaign_id, name, landing_id, state) VALUES (20, '1', 'Flow PH', 10, 'active');
      INSERT INTO campaign_flows(campaign_id, flow_id, position) VALUES (1, 20, 0);
    `);

    const secret = "test-admin-secret-0123456789abcdef";
    const { token } = await signJwt("admin", secret);
    const env = { DB: db, ADMIN_JWT_SECRET: secret } as unknown as Env;

    const res = await app.request(
      "https://tracker.test/api/admin/landings/10/references",
      { headers: { authorization: `Bearer ${token}` } },
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      references: Array<{ flow_id: number; campaign_id: number; campaign_name: string }>;
    };
    expect(json.ok).toBe(true);
    expect(json.references[0]).toMatchObject({ flow_id: 20, campaign_id: 1, campaign_name: "Camp Alpha" });
  });
});
