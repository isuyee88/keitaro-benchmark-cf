/**
 * connector/plan.ts —— 同步计划（纯函数，无 DB）。
 *
 * 为什么独立：幂等语义是这类同步最容易出错的地方（重复写入、覆盖用户手工修改）。
 * 把它做成纯函数，就能用单测穷举而不依赖 D1 桩。
 */
import type { ConnectorConversion, ConnectorOffer, SyncPlan } from "./types";

export interface ExistingOffer {
  name: string;
  url: string;
  status: string;
  payout?: number | null;
  currency?: string | null;
}

/**
 * offer 同步计划：幂等键 = name（同一 network 内）。
 * 只有「联盟侧确实改变了」的字段才进 update；完全相同进 unchanged（避免无意义写与缓存失效）。
 * 不删除联盟侧已不存在的 offer —— 删除是不可逆动作，留给人工（安全优先）。
 */
export function planOfferSync(
  incoming: ConnectorOffer[],
  existing: ExistingOffer[],
): SyncPlan<ConnectorOffer> & { staleLocalOnly: number } {
  const byName = new Map(existing.map((e) => [e.name, e]));
  const plan: SyncPlan<ConnectorOffer> = { create: [], update: [], unchanged: [] };
  const seen = new Set<string>();
  for (const row of incoming) {
    if (seen.has(row.name)) continue; // 联盟 CSV 内重复，只取首条
    seen.add(row.name);
    const cur = byName.get(row.name);
    if (!cur) {
      plan.create.push(row);
      continue;
    }
    plan.update.push(row); // 由调用方按字段 diff 决定是否真写
    if (isOfferSame(cur, row)) {
      plan.update.pop();
      plan.unchanged.push(row);
    }
  }
  const staleLocalOnly = existing.filter((e) => !seen.has(e.name)).length;
  return { ...plan, staleLocalOnly };
}

function isOfferSame(cur: ExistingOffer, row: ConnectorOffer): boolean {
  if (cur.url !== row.url) return false;
  if (cur.status !== row.status) return false;
  if (row.payout !== undefined && cur.payout !== row.payout) return false;
  if (row.currency !== undefined && cur.currency !== row.currency) return false;
  return true;
}

export interface DedupeResult {
  unique: ConnectorConversion[];
  duplicates: number;
  invalid: number;
}

/**
 * 转化去重：幂等键 = conversionId（与 conversions.conversion_id UNIQUE 一致）。
 * 同时剔除包内重复与缺键行；缺键行单独计数（不能静默丢弃，否则对账会平白少数据）。
 */
export function dedupeConversions(rows: ConnectorConversion[]): DedupeResult {
  const seen = new Set<string>();
  const unique: ConnectorConversion[] = [];
  let duplicates = 0;
  let invalid = 0;
  for (const row of rows) {
    if (!row.conversionId || !row.clickId) {
      invalid += 1;
      continue;
    }
    if (seen.has(row.conversionId)) {
      duplicates += 1;
      continue;
    }
    seen.add(row.conversionId);
    unique.push(row);
  }
  return { unique, duplicates, invalid };
}
