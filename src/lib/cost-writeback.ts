// cost-writeback.ts —— #135 按时间段/维度的成本回写 API（幂等 + 审计）。
// 语义：
//  - 用 cost-model.ts 的单一算法把 scope 内每点击重解析为**确定成本**（绝对设值，非增量），
//    故同 scope 同配置重复执行结果恒同、不重复累加。
//  - 派生确定性指纹（谁 × 口径 × scope），写 admin_logs.cost_writeback 审计；
//    同指纹重复执行不新增审计行（幂等去重，check-then-insert）。
//  - 持久层：AE 为 append-only 且本仓无 migration 写权；逐点击修正的**落库**是扩展点
//    （ledger 钩子），需 lead 以新 D1 表 + 路由接线（见提交报告 §4）。审计与修正 overlay
//    已在此层完整产出，报表侧经 applyCostOverride 在共享边界应用一次。
import type { D1Database } from "@cloudflare/workers-types";
import { executeSql } from "../infra/db";
import { costWritebackFingerprint, resolveClickCost, type ClickCostBasis } from "./cost-model";

/** scope 内一条点击（来自 AE 明细读模型：isBot=blob10、cost=double2、key=分组维度值）。 */
export interface ClickCostInput {
  clickId: string;
  isBot: boolean;
  originalCost: number;
  /** 分组/维度键（如 sourceId/offerId；单键聚合用 "all"）。 */
  key: string;
  /**
   * #1193 平台权威成本（如流量源账单行的真实 spend）：提供时直接作为该条目的修正成本，
   * 优先于 explicit/auto/static/bot 推导。流量源成本同步用它，避免「均价 × 行数」错位。
   */
  billedCost?: number;
  /**
   * #1193 该条目代表点击的真实数量（缺省 1 = 一条点击明细）。账本 clicks_count 由此汇总，
   * 使平台报表行（聚合行）也能保留真实点击数，而不是退化成「条目数」。
   */
  clicks?: number;
}

/** #1193 平台权威成本解析：有限非负数才算命中，否则回落统一口径算法。 */
function billedCostOf(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** 条目代表的点击数（缺省 1 = 一条点击明细；显式提供时按真实值，0 保持 0）。 */
function clicksOf(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return value > 0 ? Math.round(value) : 0;
}

export interface CostWritebackRequest {
  fromISO: string;
  untilISO?: string;
  /** 维度过滤边界（白名单键 → 值），仅作为 scope 边界参与指纹，不改算法。 */
  filters?: Record<string, string>;
  basis: ClickCostBasis;
  skipBotCost?: boolean;
  /** 回写口径来源（审计）：explicit=显式覆写；static/auto_param=成本解析主口径。 */
  source: "auto_param" | "static" | "explicit";
  /** source=explicit 时统一应用的每击成本。 */
  explicitCost?: number;
  /**
   * #1193 数据摘要盐：同一 scope 内被回写的数据变化时必须换指纹，
   * 否则账本 INSERT OR IGNORE 幂等会永久保留首跑金额（overlay 停在旧值）。
   */
  fingerprintSalt?: string;
  /** 审计主体（谁执行本次回写）。 */
  operator: string;
}

export interface ClickCostCorrection {
  clickId: string;
  cost: number; // 修正后的唯一点击成本（绝对设值）
  isBot: boolean;
  excluded: boolean; // whether skipBotCost suppressed this click (cost forced 0)
  source: "explicit" | "auto_param" | "static" | "bot_excluded";
  /** #1193 该条目的成本来自平台权威账单行（billedCost），非口径推导。 */
  billed?: boolean;
}

export interface CostAggregate {
  key: string;
  clicks: number;
  rowCount: number;
  costOriginal: number;
  costCorrected: number;
}

export interface CostWritebackResolution {
  request: CostWritebackRequest;
  fingerprint: string;
  corrections: ClickCostCorrection[];
  aggregated: CostAggregate[];
  totalOriginal: number;
  totalCorrected: number;
  /** #1193 本次 scope 覆盖的真实点击数（点击明细缺省各 1）。 */
  totalClicks: number;
}

/** 确定性求解：scope 内每点击的修正成本 + 按维度键聚合。 */
export function resolveCostWriteback(clicks: ClickCostInput[], request: CostWritebackRequest): CostWritebackResolution {
  const fingerprint = costWritebackFingerprint({
    fromISO: request.fromISO,
    untilISO: request.untilISO,
    filters: request.filters,
    basis: request.basis,
    skipBotCost: request.skipBotCost,
    fingerprintSalt: request.fingerprintSalt,
    operator: request.operator,
    source: request.source,
  });

  const corrections: ClickCostCorrection[] = clicks.map((c) => {
    const ctx = {
      isBot: c.isBot,
      skipBotCost: request.skipBotCost,
      ...(request.source === "explicit" ? { explicitCost: request.explicitCost } : {}),
      // auto_param 历史重解：出站 cost 参数值不持久化于 AE [未验证]，此处不可重建，
      // 交给单一算法回落静态口径（与运行时代价解析行为一致）。
      ...(request.source === "auto_param" ? { paramCost: c.originalCost > 0 ? String(c.originalCost) : "" } : {}),
    };
    // #1193 平台权威成本优先级最高：它就是「这一行花了多少钱」，不参与口径推导，
    // 因此 total_corrected 与 aggregated_json 天然同源（不需要任何事后覆写）。
    const billed = billedCostOf(c.billedCost);
    const cost = billed ?? resolveClickCost(request.basis, ctx);
    // explicit 显式覆写/平台账单优先级最高：即使 skipBotCost 也不排除。
    const excluded =
      billed === null && request.skipBotCost === true && c.isBot === true && request.source !== "explicit";
    return {
      clickId: c.clickId,
      cost,
      isBot: c.isBot,
      excluded,
      source: (excluded ? "bot_excluded" : request.source) as ClickCostCorrection["source"],
      ...(billed !== null ? { billed: true } : {}),
    };
  });

  return {
    request,
    fingerprint,
    corrections,
    aggregated: aggregateCosts(clicks, corrections),
    totalOriginal: clicks.reduce((s, c) => s + (Number.isFinite(c.originalCost) ? c.originalCost : 0), 0),
    totalCorrected: corrections.reduce((s, c) => s + c.cost, 0),
    totalClicks: clicks.reduce((s, c) => s + clicksOf(c.clicks), 0),
  };
}

function aggregateCosts(clicks: ClickCostInput[], corrections: ClickCostCorrection[]): CostAggregate[] {
  const byKey = new Map<string, CostAggregate>();
  for (let i = 0; i < clicks.length; i++) {
    const c = clicks[i];
    const corr = corrections[i];
    const agg = byKey.get(c.key) ?? { key: c.key, clicks: 0, rowCount: 0, costOriginal: 0, costCorrected: 0 };
    agg.clicks += clicksOf(c.clicks);
    agg.rowCount += 1;
    agg.costOriginal += Number.isFinite(c.originalCost) ? c.originalCost : 0;
    agg.costCorrected += corr.cost;
    byKey.set(c.key, agg);
  }
  return [...byKey.values()];
}

/** 可持久化逐点击修正的扩展点（默认无；由 lead 提供新 D1 成本账本表实现）。 */
export interface CostCorrectionLedger {
  save(ctx: { request: CostWritebackRequest; corrections: ClickCostCorrection[] }): Promise<void>;
}

export interface CostWritebackApplyResult extends CostWritebackResolution {
  auditInserted: number; // 0 = 幂等命中（重复执行），1 = 新审计落痕
  auditAlreadyPresent: boolean;
}

interface ApplyOpts {
  basis: ClickCostBasis;
  skipBotCost?: boolean;
  ledger?: CostCorrectionLedger;
}

/**
 * 执行成本回写：确定性求解 + 审计落痕（谁/何时/口径）+ 可选持久化钩子。
 * 幂等保证：同指纹重复调用不新增审计行；逐点击成本为绝对设值，重复执行不累加。
 */
export async function applyCostWriteback(
  db: D1Database,
  request: CostWritebackRequest,
  clicks: ClickCostInput[],
  opts: ApplyOpts,
): Promise<CostWritebackApplyResult> {
  const resolved = resolveCostWriteback(clicks, request);

  // #1746 C1-6：以 cost_writeback_runs 主键冲突原子抢占取代先查后插 admin_logs 的竞态窗口。
  const runClaim = await executeSql(
    db,
    `INSERT INTO cost_writeback_runs (
      idempotency_key, operator, source, from_iso, until_iso,
      clicks_count, entries_count, total_original, total_corrected
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(idempotency_key) DO NOTHING`,
    [
      resolved.fingerprint,
      request.operator,
      request.source,
      request.fromISO,
      request.untilISO ?? null,
      resolved.totalClicks,
      resolved.corrections.length,
      resolved.totalOriginal,
      resolved.totalCorrected,
    ],
  );

  let auditInserted = 0;
  const alreadyPresent = runClaim.changes === 0;
  if (!alreadyPresent) {
    const metadata = JSON.stringify({
      fingerprint: resolved.fingerprint,
      operator: request.operator,
      source: request.source,
      basis: {
        model: request.basis.model,
        staticCost: request.basis.staticCost,
        costAuto: request.basis.costAuto,
      },
      skipBotCost: request.skipBotCost ?? opts.skipBotCost ?? false,
      fromISO: request.fromISO,
      untilISO: request.untilISO ?? null,
      filters: request.filters ?? null,
      fingerprintSalt: request.fingerprintSalt ?? null,
      clicks: resolved.totalClicks,
      entries: resolved.corrections.length,
      totalOriginal: resolved.totalOriginal,
      totalCorrected: resolved.totalCorrected,
      // 报审计口径的「按什么回写」：逐源明细（bot 排除与显式覆写计数）。
      excludedBots: resolved.corrections.filter((c) => c.excluded).length,
      explicitApplied: resolved.corrections.filter((c) => c.source === "explicit").length,
      // #1193：多少条成本来自平台权威账单行（流量源成本同步）。
      billedApplied: resolved.corrections.filter((c) => c.billed === true).length,
    });
    await executeSql(
      db,
      "INSERT INTO admin_logs (category, entity_type, entity_id, action, status, metadata) VALUES (?, ?, ?, ?, ?, ?)",
      ["cost_writeback", "cost_scope", resolved.fingerprint, "writeback_cost", 1, metadata],
    );
    auditInserted = 1;
  }

  if (opts.ledger) await opts.ledger.save({ request, corrections: resolved.corrections });

  return { ...resolved, auditInserted, auditAlreadyPresent: alreadyPresent };
}
