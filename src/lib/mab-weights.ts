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

function normalizeToHundred(weights: number[], priorityOrder: readonly number[], minWeight: number): number[] {
  const out = weights.map((w) => Math.max(minWeight, Math.round(w)));
  let diff = 100 - out.reduce((s, x) => s + x, 0);
  if (diff > 0) {
    for (let i = 0; diff > 0; i += 1) {
      const idx = priorityOrder[i % priorityOrder.length];
      out[idx] += 1;
      diff -= 1;
    }
  } else if (diff < 0) {
    for (let pass = 0; diff < 0 && pass < 200; pass += 1) {
      let changed = false;
      for (const idx of priorityOrder) {
        if (diff === 0) break;
        if (out[idx] > minWeight) {
          out[idx] -= 1;
          diff += 1;
          changed = true;
        }
      }
      if (!changed) break;
    }
  }
  return out;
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

  const totalClicks = stats.reduce((s, x) => s + Math.max(0, x.clicks), 0);
  if (totalClicks === 0) {
    const base = stats.map((row) => Math.max(0, Math.round(row.currentWeight)));
    const baseSum = base.reduce((s, x) => s + x, 0);
    const order = stats.map((_, i) => i).sort((a, b) => base[b] - base[a] || a - b);
    const scaled =
      baseSum === 100
        ? base
        : baseSum > 0
          ? normalizeToHundred(
              base.map((w) => (w / baseSum) * 100),
              order,
              0,
            )
          : normalizeToHundred(
              stats.map(() => Math.floor(100 / stats.length)),
              order,
              0,
            );
    return stats.map((row, i) => ({
      offerId: row.offerId,
      smoothedEpc: 0,
      recommendedWeight: scaled[i],
    }));
  }

  const priorClicks = Math.max(1, opts.priorClicks ?? 50);
  const floorPct =
    stats.length > 100 ? 0 : Math.min(Math.floor(100 / stats.length), Math.max(1, opts.minFloorPct ?? 10));
  const minWeight = stats.length > 100 ? 0 : 1;

  const totalRev = stats.reduce((s, x) => s + Math.max(0, x.revenue), 0);
  const globalEpc = totalRev / totalClicks;

  const scored = stats.map((row) => {
    const clicks = Math.max(0, row.clicks);
    const rev = Math.max(0, row.revenue);
    const smoothedEpc = (rev + priorClicks * globalEpc) / (clicks + priorClicks);
    return { offerId: row.offerId, smoothedEpc };
  });

  const sumEpc = scored.reduce((s, x) => s + Math.max(0.0001, x.smoothedEpc), 0);
  const distributable = Math.max(0, 100 - floorPct * scored.length);
  const order = scored.map((_, i) => i).sort((a, b) => scored[b].smoothedEpc - scored[a].smoothedEpc || a - b);

  const rawWeights = scored.map((item) => floorPct + (Math.max(0.0001, item.smoothedEpc) / sumEpc) * distributable);
  const normalized = normalizeToHundred(rawWeights, order, minWeight);

  return scored.map((item, i) => ({
    offerId: item.offerId,
    smoothedEpc: Math.round(item.smoothedEpc * 10000) / 10000,
    recommendedWeight: normalized[i],
  }));
}
