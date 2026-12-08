/**
 * mab-weights.ts —— 多 Offer 智能动态调权引擎（Multi-Armed Bandit / Bayesian Smoothed EPC）。
 *
 * 解决痛点：多 Offer 固定 50/50 权重在某 Offer 凌晨掉转化或被联盟限流时会白白浪费一半流量。
 * 算法：
 * 1. 基于贝叶斯平滑 EPC（将先验平均 EPC 与 `priorClicks` 伪计数融入每个 Offer），避免小样本误判；
 * 2. 保证每个 active Offer 保留最低探索流量（默认 `minFloorPct = 10%`），其余权重按平滑 EPC 比例分配，
 *    让高产出 Offer 自动吃到 80%+ 流量同时持续探测其余 Offer 是否恢复。
 */
export interface MabOfferStat {
  offerId: string;
  clicks: number;
  revenue: number;
  currentWeight: number;
}

export interface MabWeightResult {
  offerId: string;
  smoothedEpc: number;
  recommendedWeight: number;
}

export function computeMabOfferWeights(
  stats: readonly MabOfferStat[],
  opts: { priorClicks?: number; minFloorPct?: number } = {},
): MabWeightResult[] {
  if (!stats.length) return [];
  if (stats.length === 1) {
    const only = stats[0];
    return [
      {
        offerId: only.offerId,
        smoothedEpc: only.clicks > 0 ? only.revenue / only.clicks : 0,
        recommendedWeight: 100,
      },
    ];
  }

  const priorClicks = Math.max(1, opts.priorClicks ?? 50);
  const floorPct = Math.min(Math.floor(100 / stats.length), Math.max(1, opts.minFloorPct ?? 10));

  const totalClicks = stats.reduce((s, x) => s + Math.max(0, x.clicks), 0);
  const totalRev = stats.reduce((s, x) => s + Math.max(0, x.revenue), 0);
  const globalEpc = totalClicks > 0 ? totalRev / totalClicks : 0.01;

  const scored = stats.map((row) => {
    const clicks = Math.max(0, row.clicks);
    const rev = Math.max(0, row.revenue);
    const smoothedEpc = (rev + priorClicks * globalEpc) / (clicks + priorClicks);
    return { offerId: row.offerId, smoothedEpc };
  });

  const sumEpc = scored.reduce((s, x) => s + Math.max(0.0001, x.smoothedEpc), 0);
  const distributable = Math.max(0, 100 - floorPct * scored.length);

  const rawWeights = scored.map((item) => {
    const share = (Math.max(0.0001, item.smoothedEpc) / sumEpc) * distributable;
    return {
      offerId: item.offerId,
      smoothedEpc: Math.round(item.smoothedEpc * 10000) / 10000,
      recommendedWeight: Math.max(1, Math.round(floorPct + share)),
    };
  });

  // 归一化总权重至精确 100，误差归入 EPC 最高者
  const diff = 100 - rawWeights.reduce((s, x) => s + x.recommendedWeight, 0);
  if (diff !== 0) {
    let bestIdx = 0;
    for (let i = 1; i < rawWeights.length; i++) {
      if (rawWeights[i].smoothedEpc > rawWeights[bestIdx].smoothedEpc) bestIdx = i;
    }
    rawWeights[bestIdx].recommendedWeight = Math.max(1, rawWeights[bestIdx].recommendedWeight + diff);
  }
  return rawWeights;
}
