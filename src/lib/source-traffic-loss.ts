// source-traffic-loss.ts —— #145 消费 Source.traffic_loss（% of clicks）在来源维度 ROI/成本侧。
// 语义（明确边界：只在「来源维度回写成本」处应用一次）：
//   traffic_loss ∈ [0,100]，表示该来源中被判无效/重复而应剔除的点击占比。
//   ROI 成本侧：把「损失占比」的成本从该来源的计费成本中剔除——有效成本 = 成本 × (100 − loss) ÷ 100。
//   因此设置 traffic_loss>0 会让该来源的 roi/profit/cpc 随「记入 ROI 的具体成本」变化（测试佐证）。
// 舍入：产出保留 6 位小数，避免报告合并时的浮点累积漂移；loss 超界按钳制处理（不抛错）。
// 历史语义：仅调整「本窗口来源维度的成本」，不改 AE 原始成本、不写回击点击成本（#135 消费者范围外）。
import type { D1Database } from "@cloudflare/workers-types";
import { queryAll } from "../infra/db";

/** 把百分比钳制到 [0,100]；非法（NaN/Infinity）按 0 处理（不拦截报表）。 */
export function clampTrafficLoss(loss: number): number {
  if (!Number.isFinite(loss)) return 0;
  return Math.min(100, Math.max(0, loss));
}

/** 有效成本 = 成本 × (100 − loss) ÷ 100；loss=0 恒原值。 */
export function applyTrafficLoss(cost: number, trafficLossPercent: number): number {
  const loss = clampTrafficLoss(trafficLossPercent);
  if (loss === 0) return cost;
  const effective = cost * ((100 - loss) / 100);
  return Math.round(effective * 1_000_000) / 1_000_000;
}

/** 读取 sources.traffic_loss（id 序列化为字符串的 map：sourceId → loss%）。只取 loss>0 的行小化。 */
export async function loadSourceTrafficLoss(db: D1Database): Promise<Record<string, number>> {
  const rows = await queryAll<{ id: string; traffic_loss: number | null }>(
    db,
    "SELECT CAST(id AS TEXT) AS id, traffic_loss FROM sources WHERE traffic_loss > 0",
  );
  const out: Record<string, number> = {};
  for (const row of rows) {
    const v = Number(row.traffic_loss) || 0;
    if (v > 0) out[String(row.id)] = v;
  }
  return out;
}

/**
 * 在来源维度报表行上应用 traffic_loss：只命中 map 里的 sourceId，未命中原样返回。
 * keyOf 给出行→来源 id 的投影（与 applyCostCorrections 同风格，共享「应用一次」边界）。
 */
export function applyTrafficLossToRows<T>(rows: T[], byId: Record<string, number>, keyOf: (row: T) => string): T[] {
  return rows.map((row) => {
    const loss = byId[keyOf(row)];
    if (loss === undefined || loss <= 0) return row;
    const cost = Number((row as { cost?: number }).cost) || 0;
    if (!Number.isFinite(cost) || cost === 0) return row;
    return { ...row, cost: applyTrafficLoss(cost, loss) } as T;
  });
}
