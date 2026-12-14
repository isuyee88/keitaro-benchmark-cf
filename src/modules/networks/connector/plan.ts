/**
 * connector/plan.ts —— 同步计划（纯函数，无 DB）。
 *
 * 为什么独立：幂等语义是这类同步最容易出错的地方（重复写入、覆盖用户手工修改）。
 * 把它做成纯函数，就能用单测穷举而不依赖 D1 桩。
 */
import type { ConnectorConversion, ConnectorOffer, SyncPlan } from "./types";
import { round2 as round2Money } from "../../../lib/money";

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
} /**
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

// ---------------------------------------------------------------------------
// #783 P2 外部对账：联盟上报的转化 vs tracker 实收，定位「漏回传」与「多算」。
// 纯函数（无 DB/无网络），便于穷举单测；路由层只负责取两侧数据。
// ---------------------------------------------------------------------------

export interface TrackerConversionRow {
  conversionId: string;
  revenue?: number | null;
}

export interface ReconcileSample {
  conversionId: string;
  networkRevenue?: number;
  trackerRevenue?: number;
}

export interface AmountMismatchSample {
  conversionId: string;
  networkRevenue: number;
  trackerRevenue: number;
  delta: number;
}

export interface ReconcileResult {
  networkCount: number;
  trackerCount: number;
  matched: number;
  /** 联盟有、tracker 无 → 疑似**漏回传**（postback 丢失）。 */
  missingInTracker: { count: number; samples: ReconcileSample[] };
  /** tracker 有、联盟无 → 疑似**多算/虚构**（需人工核查）。 */
  missingAtNetwork: { count: number; samples: ReconcileSample[] };
  /** 双方都有但金额不一致（按 conversionId 对齐后比较 revenue）。 */
  amountMismatch: { count: number; samples: AmountMismatchSample[] };
  networkRevenueTotal: number;
  trackerRevenueTotal: number;
  /** network - tracker；正=联盟多报，负=联盟少报。 */
  revenueDelta: number;
}

const round2 = round2Money;

function indexRevenues<T extends { conversionId?: string; revenue?: number | null }>(rows: T[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) {
    if (!row.conversionId || map.has(row.conversionId)) continue;
    map.set(row.conversionId, row.revenue ?? 0);
  }
  return map;
}

function collectMissingAtNetwork(
  network: Map<string, number>,
  tracker: Map<string, number>,
  sampleLimit: number,
): { count: number; samples: ReconcileSample[]; total: number } {
  const samples: ReconcileSample[] = [];
  let count = 0;
  let total = 0;
  for (const [id, trackedRevenue] of tracker) {
    total += trackedRevenue;
    if (network.has(id)) continue;
    count += 1;
    if (samples.length < sampleLimit) {
      samples.push({ conversionId: id, trackerRevenue: round2(trackedRevenue) });
    }
  }
  return { count, samples, total };
}

/**
 * 按 conversionId 对齐两侧，输出差异分类。
 *
 * 边界约定（避免误判为缺陷）：
 *   - 金额比较用分位四舍五入（联盟侧常给 2 位小数，浮点直比会产生假差异）。
 *   - tracker 侧 revenue 缺失按 0 计（DB 列为 NOT NULL DEFAULT 0）。
 *   - samples 有界（默认 20 条），计数始终是真实总数。
 */
export function reconcileConversions(
  networkRows: ConnectorConversion[],
  trackerRows: TrackerConversionRow[],
  sampleLimit = 20,
): ReconcileResult {
  const network = indexRevenues(networkRows);
  const tracker = indexRevenues(trackerRows);

  const missingInTracker: ReconcileSample[] = [];
  const amountMismatch: AmountMismatchSample[] = [];
  let matched = 0;
  let networkRevenueTotal = 0;

  for (const [id, netRevenue] of network) {
    networkRevenueTotal += netRevenue;
    const tracked = tracker.get(id);
    if (tracked === undefined) {
      if (missingInTracker.length < sampleLimit) {
        missingInTracker.push({ conversionId: id, networkRevenue: round2(netRevenue) });
      }
      continue;
    }
    matched += 1;
    const delta = round2(netRevenue - tracked);
    if (delta !== 0 && amountMismatch.length < sampleLimit) {
      amountMismatch.push({
        conversionId: id,
        networkRevenue: round2(netRevenue),
        trackerRevenue: round2(tracked),
        delta,
      });
    }
  }

  const extra = collectMissingAtNetwork(network, tracker, sampleLimit);

  return {
    networkCount: network.size,
    trackerCount: tracker.size,
    matched,
    missingInTracker: { count: network.size - matched, samples: missingInTracker },
    missingAtNetwork: { count: extra.count, samples: extra.samples },
    // 计数需完整：上面只收集了样本，这里重算真实不匹配总数以免被 sampleLimit 截断
    amountMismatch: {
      count: countMismatches(network, tracker),
      samples: amountMismatch,
    },
    networkRevenueTotal: round2(networkRevenueTotal),
    trackerRevenueTotal: round2(extra.total),
    revenueDelta: round2(networkRevenueTotal - extra.total),
  };
}

/** 真实金额不一致总数（不受 sampleLimit 影响）。 */
function countMismatches(network: Map<string, number>, tracker: Map<string, number>): number {
  let count = 0;
  for (const [id, netRevenue] of network) {
    const tracked = tracker.get(id);
    if (tracked === undefined) continue;
    if (round2(netRevenue - tracked) !== 0) count += 1;
  }
  return count;
}
