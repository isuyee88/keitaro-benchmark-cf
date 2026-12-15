// profit-quality.ts —— 利润数据质量闸门（汇率完整度、成本覆盖率、收入成熟度）。
// 用于统一评估利润读模型与自动优化决策的放行条件：
// 缺汇率、未映射支出、低成本覆盖率或窗口未过成熟延迟期时，显式阻断 safeForAutoOptimize。

export type ProfitMaturityStatus = "mature" | "immature" | "unknown";

export type ProfitBlockReason =
  "fx_incomplete" | "cost_unmapped" | "cost_coverage_low" | "revenue_immature" | "maturity_unknown";

export interface ProfitQualityInput {
  unconvertedCount: number;
  mappedSpend?: number;
  unmappedSpend?: number;
  minCostCoverageRatio?: number;
  windowEndIso?: string;
  nowIso?: string;
  maturityLagHours?: number | null;
}

export interface ProfitDataQuality {
  fxComplete: boolean;
  unconvertedCount: number;
  costCoverageRatio: number | null;
  unmappedSpend: number;
  maturityStatus: ProfitMaturityStatus;
  safeForAutoOptimize: boolean;
  blockReasons: ProfitBlockReason[];
  dataAsOf: string;
}

const DEFAULT_MIN_COST_COVERAGE_RATIO = 0.95;

function isInvalidSpend(value: number | undefined): boolean {
  return value !== undefined && (!Number.isFinite(value) || value < 0);
}

function normalizeMinCoverageRatio(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_MIN_COST_COVERAGE_RATIO;
  }
  return Math.min(1, Math.max(0, value));
}

function evaluateCostQuality(
  mappedRaw: number | undefined,
  unmappedRaw: number | undefined,
  minRatioRaw: number | undefined,
): { costCoverageRatio: number | null; unmappedSpend: number; reasons: ProfitBlockReason[] } {
  if (isInvalidSpend(mappedRaw) || isInvalidSpend(unmappedRaw)) {
    return {
      costCoverageRatio: null,
      unmappedSpend: 0,
      reasons: ["cost_coverage_low"],
    };
  }
  const mappedSpend = mappedRaw ?? 0;
  const unmappedSpend = unmappedRaw ?? 0;
  const totalSpend = mappedSpend + unmappedSpend;
  const costCoverageRatio = totalSpend > 0 ? Math.round((mappedSpend / totalSpend) * 10000) / 10000 : null;
  const reasons: ProfitBlockReason[] = [];
  if (unmappedSpend > 0) {
    reasons.push("cost_unmapped");
  }
  const minRatio = normalizeMinCoverageRatio(minRatioRaw);
  if (costCoverageRatio !== null && costCoverageRatio < minRatio) {
    reasons.push("cost_coverage_low");
  }
  return { costCoverageRatio, unmappedSpend, reasons };
}

function evaluateMaturity(
  windowEndIso: string | undefined,
  dataAsOf: string,
  lagHours: number | null | undefined,
): { status: ProfitMaturityStatus; reason?: ProfitBlockReason } {
  if (lagHours == null || !Number.isFinite(lagHours) || lagHours < 0 || !windowEndIso) {
    return { status: "unknown", reason: "maturity_unknown" };
  }
  const windowEndMs = Date.parse(windowEndIso);
  const nowMs = Date.parse(dataAsOf);
  if (!Number.isFinite(windowEndMs) || !Number.isFinite(nowMs)) {
    return { status: "unknown", reason: "maturity_unknown" };
  }
  if (lagHours === 0) {
    return { status: "mature" };
  }
  const ageHours = (nowMs - windowEndMs) / 3_600_000;
  if (ageHours < lagHours) {
    return { status: "immature", reason: "revenue_immature" };
  }
  return { status: "mature" };
}

export function evaluateProfitDataQuality(input: ProfitQualityInput): ProfitDataQuality {
  const blockReasons: ProfitBlockReason[] = [];

  const finiteUnconverted = Number.isFinite(input.unconvertedCount) ? input.unconvertedCount : 0;
  const unconvertedCount = Math.max(0, Math.trunc(finiteUnconverted));
  const fxComplete = unconvertedCount === 0;
  if (!fxComplete) {
    blockReasons.push("fx_incomplete");
  }

  const cost = evaluateCostQuality(input.mappedSpend, input.unmappedSpend, input.minCostCoverageRatio);
  blockReasons.push(...cost.reasons);

  const dataAsOf = input.nowIso ?? new Date().toISOString();
  const maturity = evaluateMaturity(input.windowEndIso, dataAsOf, input.maturityLagHours);
  if (maturity.reason) {
    blockReasons.push(maturity.reason);
  }

  return {
    fxComplete,
    unconvertedCount,
    costCoverageRatio: cost.costCoverageRatio,
    unmappedSpend: cost.unmappedSpend,
    maturityStatus: maturity.status,
    safeForAutoOptimize: blockReasons.length === 0,
    blockReasons,
    dataAsOf,
  };
}
