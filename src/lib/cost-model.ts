// cost-model.ts —— #135 成本分辨率单一算法（成本类型 × 币种模型 × 唯一点击成本）。
// 语义基线 = 现有 resolveClickCost（src/routes/click.ts:268，plan §11 优先级口径）：
//   ① costAuto=1 且出站 cost 别名参数命中 → 参数值（原值 per-click）；
//   ② 否则 campaign.cost 静态值按 cost_model 折算：cpc/cpa/fixed = 原值；cpm = 原值/1000。
// 本模块是「唯一算法」：运行时点击（click.ts）与历史成本回写（cost-writeback.ts）共用，
// 不建第二套。**不得**新增默认别名；不得把成本恒零。
import type { RuntimeSettings } from "./runtime-settings";

/** 已实现的成本类型（CostModel = cost_model 枚举）。#936 新增 cpv（Trillion $CPV 每访问成本）。 */
export type CostModel = "cpc" | "cpm" | "cpv" | "cpa" | "fixed";

/**
 * 成本类型 × 币种模型（报告成本矩阵，见提交报告 §1）：
 * - cpc/cpv/fixed/cpa：静态值即 per-click/per-visit 成本（原值）。
 * - cpm：静态值为「千次展示价」，per-click 折算 = 原值 /1000（行业惯例，Keitaro 未明示
 *   [unverified]；src/routes/click.ts:264 已标注妥协，保留既有行为）。
 * - 币种：Campaign 无独立 cost_currency（schema-alignment-plan §1.1），成本按全局默认报表
 *   币种（runtime.main.currency，缺省 USD）记录；不做静默换汇。
 * 剩余差异（未实现，不臆定新语义）见报告成本矩阵与 [design-decision-needed]。
 */
export const COST_MODELS: readonly CostModel[] = ["cpc", "cpm", "cpv", "cpa", "fixed"];

export function isCostModel(v: unknown): v is CostModel {
  return typeof v === "string" && (COST_MODELS as readonly string[]).includes(v);
}

export const DEFAULT_COST_MODEL: CostModel = "cpc";

/** 点击成本解析入参（campaign 成本段投影，缺省兼容旧快照）。 */
export interface ClickCostBasis {
  model?: CostModel;
  staticCost?: number; // 静态成本原值（per-click 折算在解析侧：cpm /1000）
  costAuto?: boolean; // true = 出站 cost 别名参数命中时优先于静态 cost
}

/** 每次点击的解析上下文（runtime 提供的动态事实）。 */
export interface ClickCostContext {
  /** cost 别名参数已解析值（costAuto 时使用）；空串 = 未命中。 */
  paramCost?: string;
  /** 既有 isBot 判定结果（bots 域产出，本模块只消费不判定）。 */
  isBot?: boolean;
  /** 全局开关 bots.skipBotCost：on 时默认排除已判定 Bot 的点击成本。 */
  skipBotCost?: boolean;
  /**
   * 显式覆写值（自定义契约）——优先级最高，压过 auto 参数 / 静态值 / bot 排除：
   * 操作者显式指定的每击成本是最具体指令。负/NaN/Infinity 视为非法并忽略。
   */
  explicitCost?: number;
}

function finiteNonNeg(v: unknown): number | null {
  if (typeof v === "string" && v.trim() === "") return null; // 空/空白参数视为「未命中」
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * 每次点击成本的绝对象征（单一算法，幂等、无状态）：
 * 优先级（从高到低）：
 *   1. explicitCost（显式覆写，见上）；
 *   2. skipBotCost=on 且 isBot → 0（默认排除已判定机器人成本）；
 *   3. costAuto=1 且 paramCost 合法非负 → 参数值；
 *   4. staticCost 合法非负 → 按 model 折算（cpm /1000，其余原值）；否则 0。
 */
export function resolveClickCost(basis: ClickCostBasis, context: ClickCostContext = {}): number {
  const explicit = finiteNonNeg(context.explicitCost);
  if (explicit !== null) return explicit;

  if (context.skipBotCost === true && context.isBot === true) return 0;

  if (basis.costAuto === true) {
    const param = finiteNonNeg(context.paramCost ?? "");
    if (param !== null) return param;
  }

  const staticCost = finiteNonNeg(basis.staticCost) ?? 0;
  return basis.model === "cpm" ? staticCost / 1000 : staticCost;
}

/** 有效成本币种：全局默认报表币种（runtime.main.currency，ISO-4217，缺省 USD）。 */
export function costCurrencyOf(runtime?: Pick<RuntimeSettings, "main">): string {
  const cur = runtime?.main?.currency;
  return typeof cur === "string" && cur.trim() ? cur.trim().toUpperCase() : "USD";
}

/* ------------------------------------------------------------------ *
 * 成本回写幂等指纹（审计主体 + 成本口径 + scope 的确定性摘要）。
 * 用于：admin_logs.cost_writeback 审计去重 + 重复执行幂等判定。
 * ------------------------------------------------------------------ */
export interface CostWritebackScopeInput {
  fromISO: string;
  untilISO?: string;
  /** 可选维度过滤（白名单键 → 值），仅作为 scope 边界参与指纹。 */
  filters?: Record<string, string>;
  basis: ClickCostBasis;
  skipBotCost?: boolean;
  /**
   * 数据摘要盐（#1193）：同一 scope 内「被回写的数据本身」发生变化时必须改变指纹。
   * 否则 cost_writeback_ledger 的 INSERT OR IGNORE 幂等会保留旧金额，overlay 永久停留在首跑值。
   * 人工逐点击回写不传（缺省 null，历史指纹保持稳定）。
   */
  fingerprintSalt?: string;
  /** 审计主体（谁；如 admin userId / api key 别名）。 */
  operator: string;
  /** 回写依据来源：'auto_param' | 'static' | 'explicit'（供审计明细）。 */
  source: "auto_param" | "static" | "explicit";
}

function stableString(v: unknown): string {
  if (v === undefined) return "";
  if (typeof v === "object" && v !== null) {
    const keys = Object.keys(v as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${k}:${stableString((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return String(v);
}

/**
 * 确定性指纹：相同（scope 参数 + 成本口径 basis + operator）→ 同指纹；
 * 任一方变化 → 不同指纹。用于审计去重与幂等判定（不依赖时间戳）。
 */
export function costWritebackFingerprint(input: CostWritebackScopeInput): string {
  const { fromISO, untilISO, filters, basis, skipBotCost, operator, source, fingerprintSalt } = input;
  const canonical = JSON.stringify({
    fromISO,
    untilISO: untilISO ?? null,
    filters: stableString(filters),
    basis: {
      model: basis.model ?? DEFAULT_COST_MODEL,
      staticCost: basis.staticCost ?? 0,
      costAuto: basis.costAuto ?? false,
    },
    skipBotCost: skipBotCost ?? false,
    fingerprintSalt: fingerprintSalt ?? null,
    operator,
    source,
  });
  return `cost-wb:${canonical}`;
}
