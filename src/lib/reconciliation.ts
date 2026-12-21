// reconciliation.ts —— A2 完整性不变量每日对账（docs/brief-deep-verification-2026-11-15.md §1 A2 / task-13）。
// 三条机检不变量：
//   I1 转化入账 = 报表聚合：conversions 原始账本按 (day, status, conversion_type, capacity_counted)
//      分桶求「期望值」，与报表引擎（report-metrics.ts/conversionsSummarySql 的 CASE 口径）同窗
//      聚合的「实际值」逐日比对。本仓 conversions 无独立 rollup 表（点击才有 click_stats_hourly），
//      报表与入账同源同表——本不变量机检的是「报表 SQL 的 CASE 语义」与「原始账本」的映射一致性，
//      防报表口径漂移；差异按桶归因（status 过滤 / capacity_counted=0 仍计入报表 / created_at 边界）。
//      #346 资金口径兼容性（附注，非硬桶）：
//      ① 负值行（rejected 扣回对冲）：I1 两侧对同一行集求 SUM，负 revenue/payout 对称地进入
//         两侧合计，天然扣减、不产生误报，无需新增负值桶（evaluateConversionLedger 有 fixture 固定）。
//      ② 币种维度：刻意不作为 I1 分桶——两侧查询聚合的是完全相同的行集，currency 不参与任何
//         WHERE/CASE，混合币种只会让 SUM 语义「不可比」，不会让两侧不一致（对账比对的是映射
//         一致性而非币种可比性）。多币种的「混算」提示由报表面（stats summary currencies 字段
//         + web KPI 提示）承担；若未来引入换汇（汇率源待用户决策），I1 两侧同步换算后仍对称。
//   I2 outbox 状态机封闭：状态域 pending/in_flight/delivered/failed（0032 迁移 CHECK）；
//      由 postback-outbox.ts 状态机推出的字段约束——delivered/failed/pending 必须 lease 双字段为 NULL、
//      delivered 必有 delivered_at、failed 必有 last_error、in_flight 必有 lease；in_flight 租约过期
//      超过阈值（默认 1h）视为僵死（正常 claim 租约 ≤60s+预算，drain 每分钟运行）。
//   I3 AE 采样聚合 vs D1 rollup 差异有界：AE `COUNT()` 在 Analytics SQL binding 方言下**自动按
//      _sample_interval 加权**（该方言无 _sample_interval 列可手写，见 report.ts 头注释与既有测试断言），
//      与 D1 click_stats_hourly 同窗求和比对；窗口限 AE 3 个月保留期内（超出标记 skipped 不判失败），
//      且 rollup_runs 有 ok=0 的小时即判失败（覆盖不可信）。差异率阈值 env 可配，默认 5%。
// 只读纪律：本模块全部 SELECT，绝不写业务数据；唯一写路径是 admin_logs 观测落痕（软指标表）。
import type { Env } from "../types";
import { queryAll, queryOne } from "../infra/db";
import { OUTBOX_STATES } from "../../shared/postback-outbox";
import { round2 as round2Money } from "./money";
import type { AdminLogEntry } from "./admin-logs";
import { BLOCKED_INDEX_EXCLUSION, clickAeDataset, clickAeTable } from "./ae-dataset";
import { conversionMetricConditions, type MetricConversionType } from "./report";
import { loadRuntimeSettings } from "./runtime-settings";

/** 每日对账的固定 UTC 时刻：04:15——必须是 wrangler.jsonc 实际 cron 表达式（每 5 分钟触发）能命中的
 *  分钟（#1185：旧值 04:17 在每 5 分钟 cron 下永不触发，每日对账/容量对账/保留审计全部静默失效）。
 *  避开每小时 :05 的重负载（rollup/ledger），且已过 01:00 后昨日末小时的三次重算，昨日 rollup 快照此时已稳定。 */
export const RECONCILIATION_UTC_HOUR = 4;
export const RECONCILIATION_UTC_MINUTE = 15;

/** I3 默认差异率阈值：5%。依据——AE 加权采样在低流量小时的舍入噪声远小于 5%，
 *  而真实的 rollup 缺口（丢小时/LIMIT 截断）会显著超出；env RECON_AE_D1_DIFF_RATIO 可收紧。 */
export const DEFAULT_AE_D1_DIFF_RATIO = 0.05;
/** I2 僵死租约阈值：1h（任务定义）。正常租约 = max(2×timeout, 30s) ≤ 60s+预算，1h 足够保守。 */
export const DEFAULT_OUTBOX_STALE_LEASE_MS = 3_600_000;
/** Workers Analytics Engine 数据保留默认 90 天（Cloudflare 官方 limits）；窗口起点早于保留期边界则整窗无法对账，标记 skipped。
 *   env RECON_AE_RETENTION_DAYS 可覆盖（≥1，按实际 AE 订阅的保留期设置）；report/stats 的「截断披露」仍引用本常量，
 *   若生产实际保留期≠90（且无法改订阅），应在部署时显式设 RECON_AE_RETENTION_DAYS 与报表两端对齐——见 docs/reviews/audit-2026-12-10/D5.md F4。 */
export const AE_RETENTION_DAYS = 90;
/** #546/#662：AE 采样口径注解，带进 I3 对账结果与落痕，供运营明确 AE 数值是采样估算。
 *  常量便于单测锁定关键词（采样加权 + 14 KiB 丢弃须被同时提及）。 */
export const AE_SAMPLING_DISCLOSURE =
  "AE 数值为采样加权估算（Analytics SQL 自动按 _sample_interval 加权）；单条点击投影超 14 KiB 的事件在入库前被整体丢弃。作为估算而非结算精确数参与 I3 差异判定。";
/** 每日对账窗口默认回看天数（完整 UTC 日）。D5 F4（docs/reviews/audit-2026-12-10/D5.md）：
 *  从 1 天扩到 7 天，避免单日边界（rollup 深夜重算 / AE 小时边界）噪声掩盖间歇性 rollup 缺口；
 *  env RECON_WINDOW_DAYS 可覆盖（整数，取值 1..retentionDays，超出被夹紧到 retentionDays）。 */
export const DEFAULT_RECONCILIATION_DAYS = 7;

export interface ReconWindow {
  from: string;
  to: string;
}

// ---------- I1：转化入账 vs 报表聚合 ----------

export interface LedgerBucket {
  day: string;
  status: string;
  conversionType: string;
  capacityCounted: number;
  count: number;
  revenue: number;
}

export interface ReportDay {
  day: string;
  conversions: number;
  rejected: number;
  revenue: number;
}

export interface LedgerDiffBucket {
  day: string;
  metric: "conversions" | "rejected" | "revenue";
  expected: number;
  actual: number;
  attribution: string;
}

export interface I1Result {
  invariant: "conversions-vs-report";
  pass: boolean;
  window: ReconWindow;
  ledgerTotal: number;
  ledgerApprovedTotal: number;
  ledgerRejectedTotal: number;
  ledgerRevenue: number;
  reportTotal: number;
  reportRejectedTotal: number;
  reportRevenue: number;
  diffBuckets: LedgerDiffBucket[];
}

const round2 = round2Money;

/** 差异按桶归因：报表引擎口径（types=undefined）为 status='approved' 计入 conversions/revenue，
 *  status='rejected' 计入 rejected；capacity_counted 不参与报表口径（仅 offer 容量计数），
 *  但列出以便运营区分「容量外转化」。 */
export function evaluateConversionLedger(
  buckets: LedgerBucket[],
  reportDays: ReportDay[],
  window: ReconWindow,
): I1Result {
  const expectedByDay = new Map<string, { conversions: number; rejected: number; revenue: number }>();
  let ledgerTotal = 0;
  let ledgerApprovedTotal = 0;
  let ledgerRejectedTotal = 0;
  let ledgerRevenue = 0;
  for (const b of buckets) {
    ledgerTotal += b.count;
    ledgerRevenue += b.revenue;
    const day = expectedByDay.get(b.day) ?? { conversions: 0, rejected: 0, revenue: 0 };
    if (b.status === "approved") {
      ledgerApprovedTotal += b.count;
      day.conversions += b.count;
      day.revenue += b.revenue;
    } else if (b.status === "rejected") {
      ledgerRejectedTotal += b.count;
      day.rejected += b.count;
    }
    expectedByDay.set(b.day, day);
  }
  const actualByDay = new Map(reportDays.map((d) => [d.day, d]));
  let reportTotal = 0;
  let reportRejectedTotal = 0;
  let reportRevenue = 0;
  for (const d of reportDays) {
    reportTotal += d.conversions;
    reportRejectedTotal += d.rejected;
    reportRevenue += d.revenue;
  }
  const days = new Set([...expectedByDay.keys(), ...actualByDay.keys()]);
  const diffBuckets: LedgerDiffBucket[] = [];
  for (const day of [...days].sort()) {
    const expected = expectedByDay.get(day) ?? { conversions: 0, rejected: 0, revenue: 0 };
    const actual = actualByDay.get(day) ?? { conversions: 0, rejected: 0, revenue: 0 };
    if (expected.conversions !== actual.conversions)
      diffBuckets.push({
        day,
        metric: "conversions",
        expected: expected.conversions,
        actual: actual.conversions,
        attribution: "status 过滤：报表仅计 status='approved'；capacity_counted=0 的行仍计入报表",
      });
    if (expected.rejected !== actual.rejected)
      diffBuckets.push({
        day,
        metric: "rejected",
        expected: expected.rejected,
        actual: actual.rejected,
        attribution: "status 过滤：报表 rejected 口径为 status='rejected'（含 conversion_type rejected/trash）",
      });
    if (round2(expected.revenue) !== round2(actual.revenue))
      diffBuckets.push({
        day,
        metric: "revenue",
        expected: round2(expected.revenue),
        actual: round2(actual.revenue),
        attribution: "revenue 仅累计 status='approved' 的行；浮点和差异先看 status/时间边界",
      });
  }
  return {
    invariant: "conversions-vs-report",
    pass: diffBuckets.length === 0,
    window,
    ledgerTotal,
    ledgerApprovedTotal,
    ledgerRejectedTotal,
    ledgerRevenue: round2(ledgerRevenue),
    reportTotal,
    reportRejectedTotal,
    reportRevenue: round2(reportRevenue),
    diffBuckets: diffBuckets.sort((a, b) => Math.abs(b.actual - b.expected) - Math.abs(a.actual - a.expected)),
  };
}

// ---------- I2：outbox 状态机封闭 ----------

export interface OutboxViolationRow {
  id: number;
  conversion_id: string;
  target_index: number;
  state: string;
  reason: string;
  lease_expires_at: string | null;
  last_error: string | null;
}

export interface I2Result {
  invariant: "outbox-state-machine";
  pass: boolean;
  countsByState: Record<string, number>;
  violations: OutboxViolationRow[];
  staleLeaseThresholdMs: number;
}

export const OUTBOX_VALID_STATES = OUTBOX_STATES;

export function evaluateOutboxViolations(
  violations: OutboxViolationRow[],
  countsByState: Record<string, number>,
  staleLeaseThresholdMs: number = DEFAULT_OUTBOX_STALE_LEASE_MS,
): I2Result {
  const invalidStates = Object.keys(countsByState).filter(
    (state) => !(OUTBOX_VALID_STATES as readonly string[]).includes(state),
  );
  return {
    invariant: "outbox-state-machine",
    pass: violations.length === 0 && invalidStates.length === 0,
    countsByState,
    violations,
    staleLeaseThresholdMs,
  };
}

// ---------- I3：AE 采样聚合 vs D1 rollup ----------

export interface I3Result {
  invariant: "ae-vs-rollup";
  pass: boolean;
  skipped: boolean;
  /** D5 F4：skipped 不再静默 `pass:true`——显式标注原因（超出 AE 保留期 / 低流量），随结果与落痕透出。 */
  skipReason?: "outside-ae-retention" | "low-volume";
  window: ReconWindow;
  aeClicks: number;
  d1Clicks: number;
  diff: number;
  diffRatio: number;
  threshold: number;
  rollupFailedHours: number;
  /**
   * #546/#662 AE 采样口径披露（对账可信度注解）：AE `COUNT()` 由 Analytics SQL 自动按 _sample_interval
   * 加权（采样估算），且单条点击投影超过 14 KiB 的事件会在入库前被整体丢弃。把该注解带进对账结果，
   * 使 AE 侧数值始终以「采样估算」而非「结算精确数」的语义参与 I3 差异判定。
   */
  weightedDisclosure: string;
  /** 查询基础设施失败时的原因（pass=false 的非数据性失败，与差异失败区分）。 */
  error?: string;
}

export function evaluateClickRollup(input: {
  window: ReconWindow;
  aeClicks: number;
  d1Clicks: number;
  rollupFailedHours: number;
  withinRetention: boolean;
  threshold?: number;
}): I3Result {
  const threshold = input.threshold ?? DEFAULT_AE_D1_DIFF_RATIO;
  const base = {
    invariant: "ae-vs-rollup" as const,
    window: input.window,
    aeClicks: input.aeClicks,
    d1Clicks: input.d1Clicks,
    threshold,
    rollupFailedHours: input.rollupFailedHours,
    weightedDisclosure: AE_SAMPLING_DISCLOSURE,
  };
  if (!input.withinRetention) {
    // 超出 AE 保留期的窗口无法用 AE 独立复核：标记 skipped（原因显式，不伪装通过也不当作数据失败）。
    return { ...base, pass: true, skipped: true, skipReason: "outside-ae-retention", diff: 0, diffRatio: 0 };
  }
  const diff = input.aeClicks - input.d1Clicks;
  const diffRatio = input.aeClicks === 0 && input.d1Clicks === 0 ? 0 : Math.abs(diff) / Math.max(input.aeClicks, 1);
  return {
    ...base,
    pass: diffRatio <= threshold && input.rollupFailedHours === 0,
    skipped: false,
    diff,
    diffRatio: Math.round(diffRatio * 10000) / 10000,
  };
}

// ---------- 汇总报告 + admin_logs 落痕 ----------

export interface ReconciliationReport {
  at: string;
  window: ReconWindow;
  days: number;
  pass: boolean;
  i1: I1Result;
  i2: I2Result;
  i3: I3Result;
}

/** Worker 内每日接线判定：只对账到分（cron 每分钟触发一次）。 */
export function isReconciliationDue(nowMs: number): boolean {
  const at = new Date(nowMs);
  return at.getUTCHours() === RECONCILIATION_UTC_HOUR && at.getUTCMinutes() === RECONCILIATION_UTC_MINUTE;
}

/** 报告 → admin_logs 单条落痕（category=cron；复用 #137 软指标模式：写失败不阻断）。 */
export function reconciliationToLogs(report: ReconciliationReport): AdminLogEntry[] {
  const metadata = JSON.stringify({
    pass: report.pass,
    window: report.window,
    i1: { pass: report.i1.pass, reportTotal: report.i1.reportTotal, diffs: report.i1.diffBuckets.slice(0, 5) },
    i2: { pass: report.i2.pass, countsByState: report.i2.countsByState, violations: report.i2.violations.slice(0, 10) },
    i3: {
      pass: report.i3.pass,
      skipped: report.i3.skipped,
      skipReason: report.i3.skipReason,
      aeClicks: report.i3.aeClicks,
      d1Clicks: report.i3.d1Clicks,
      diffRatio: report.i3.diffRatio,
      disclosure: report.i3.weightedDisclosure,
    },
  });
  return [
    {
      category: "cron",
      action: "reconciliation",
      error: report.pass
        ? undefined
        : `i1=${report.i1.pass ? "ok" : `diff(${report.i1.diffBuckets.length})`} i2=${report.i2.pass ? "ok" : `violations(${report.i2.violations.length})`} i3=${
            report.i3.skipped ? "skipped" : report.i3.pass ? "ok" : `ratio=${report.i3.diffRatio}`
          }`,
      metadata,
    },
  ];
}

// ---------- Worker 内执行器（只读查询） ----------

export type ReconciliationEnv = Pick<Env, "DB" | "ANALYTICS_SQL" | "ENVIRONMENT"> &
  Partial<Pick<Env, "DOMAIN_CONFIG_CACHE">> & {
    // 阈值 env 可配（不进 types.ts：对账专属的弱约束 vars，读取处本地声明）。
    RECON_AE_D1_DIFF_RATIO?: string;
    RECON_OUTBOX_STALE_LEASE_MS?: string;
    // D5 F4：I3 窗口天数 / AE 保留期天数均可配（本地声明，弱约束；不写回 types.ts）。
    RECON_WINDOW_DAYS?: string;
    RECON_AE_RETENTION_DAYS?: string;
  };

function parseThreshold(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

function parseIntClamp(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** 求最近 days 个完整 UTC 日窗口（不含今天：当天数据尚未 rollup 稳定）。 */
export function reconciliationWindow(nowMs: number, days: number): ReconWindow {
  const todayStart = Math.floor(nowMs / 86_400_000) * 86_400_000;
  return {
    from: new Date(todayStart - days * 86_400_000).toISOString(),
    to: new Date(todayStart).toISOString(),
  };
}

/** D5 F4：判定 I3 窗口是否完全落在 AE 保留期内。用窗口起点 window.from（文档 intent：
 *  「窗口起点早于保留期边界则整窗 skipped」）；旧实现误用 window.to（完整日窗口的 to 恒为今天）
 *  导致守卫从未触发。边界：from 恰等于 cutoff 时视为不可比（返回 false）。 */
export function windowWithinAeRetention(window: ReconWindow, nowMs: number, retentionDays: number): boolean {
  return Date.parse(window.from) > nowMs - retentionDays * 86_400_000;
}

const I1_LEDGER_SQL = `
SELECT substr(created_at, 1, 10) AS day, status, COALESCE(conversion_type, '') AS conversion_type,
       capacity_counted, COUNT(*) AS count, COALESCE(SUM(COALESCE(revenue_account, revenue)), 0) AS revenue
FROM conversions
WHERE created_at >= ? AND created_at < ?
GROUP BY day, status, conversion_type, capacity_counted`;

// 实际值侧对齐生产报表口径（report.ts conversionMetricConditions / conversionsSummarySql）：
// 当 DOMAIN_CONFIG_CACHE 存在时读取 runtime conversionTypes，缺失时回落 types=undefined（status='approved'），
// 与原始账本（status='approved'）比对——conversionTypes 配置漂移会在两侧比对中暴露。
function i1ReportSql(types?: MetricConversionType[]): string {
  const { conversions: convCase, revenue: revCase } = conversionMetricConditions(types);
  return `
SELECT substr(created_at, 1, 10) AS day,
  SUM(CASE WHEN ${convCase} THEN 1 ELSE 0 END) AS conversions,
  SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
  COALESCE(SUM(CASE WHEN ${revCase} THEN COALESCE(revenue_account, revenue) ELSE 0 END), 0) AS revenue
FROM conversions
WHERE created_at >= ? AND created_at < ?
GROUP BY day`;
}

// 违规行一次取全（状态机由 CHECK 约束兜底，字段级漂移才是本不变量的目标）。
const I2_COUNT_SQL = `SELECT state, COUNT(*) AS n FROM postback_outbox GROUP BY state`;

// 僵死租约的截止时刻由 JS 侧算好传入（ISO 字符串比较与 postback-outbox.ts 写入格式同构）。
// 注：outbox 入队/清空都用 SQLite 时钟（见 postback-outbox.ts），这里用 Worker 时钟算 cutoff，
// 阈值 1h 远大于双钟偏差，可接受；SQL 保持可直查复核的纯 WHERE 形态。
function outboxViolationWhere(): string {
  return `
SELECT id, conversion_id, target_index, state, lease_expires_at, last_error, delivered_at
FROM postback_outbox
WHERE (state = 'in_flight' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
   OR (state = 'in_flight' AND (lease_token IS NULL OR lease_expires_at IS NULL))
   OR (state = 'delivered' AND (lease_token IS NOT NULL OR lease_expires_at IS NOT NULL))
   OR (state = 'delivered' AND delivered_at IS NULL)
   OR (state = 'failed' AND (last_error IS NULL OR last_error = ''))
   OR (state = 'failed' AND (lease_token IS NOT NULL OR lease_expires_at IS NOT NULL))
   OR (state = 'pending' AND (lease_token IS NOT NULL OR lease_expires_at IS NOT NULL))
LIMIT 100`;
}

const I3_D1_SQL = `
SELECT COALESCE(SUM(clicks), 0) AS clicks
FROM click_stats_hourly
WHERE hour_utc >= ? AND hour_utc < ?`;

const I3_RUNS_SQL = `
SELECT COUNT(*) AS failed_hours
FROM rollup_runs
WHERE hour_utc >= ? AND hour_utc < ? AND ok = 0`;

interface D1RowFirst {
  clicks?: number | string;
  failed_hours?: number | string;
}

/** Worker 内每日对账：全部只读；单条不变量查询失败不掩盖其余不变量（各自携带 error）。 */
export async function runDailyReconciliation(
  env: ReconciliationEnv,
  options: { nowMs: number; days?: number },
): Promise<ReconciliationReport> {
  const retentionDays = parseIntClamp(env.RECON_AE_RETENTION_DAYS, AE_RETENTION_DAYS, 1, 3650);
  const defaultDays = options.days ?? DEFAULT_RECONCILIATION_DAYS;
  const days = parseIntClamp(env.RECON_WINDOW_DAYS, defaultDays, 1, retentionDays);
  const window = reconciliationWindow(options.nowMs, days);
  const threshold = parseThreshold(env.RECON_AE_D1_DIFF_RATIO, DEFAULT_AE_D1_DIFF_RATIO, 0, 1);
  const staleMs = parseThreshold(env.RECON_OUTBOX_STALE_LEASE_MS, DEFAULT_OUTBOX_STALE_LEASE_MS, 60_000, 86_400_000);
  const staleCutoff = new Date(options.nowMs - staleMs).toISOString();

  // I1：账本分桶 vs 报表 CASE 口径
  let i1: I1Result;
  try {
    const types = env.DOMAIN_CONFIG_CACHE ? (await loadRuntimeSettings(env as Env)).conversionTypes : undefined;
    const [ledgerRows, reportRows] = await Promise.all([
      queryAll<Record<string, unknown>>(env.DB, I1_LEDGER_SQL, [window.from, window.to]),
      queryAll<Record<string, unknown>>(env.DB, i1ReportSql(types), [window.from, window.to]),
    ]);
    const buckets: LedgerBucket[] = ledgerRows.map((r: any) => ({
      day: String(r.day),
      status: String(r.status ?? ""),
      conversionType: String(r.conversion_type ?? ""),
      capacityCounted: Number(r.capacity_counted) || 0,
      count: Number(r.count) || 0,
      revenue: Number(r.revenue) || 0,
    }));
    const reportDays: ReportDay[] = reportRows.map((r: any) => ({
      day: String(r.day),
      conversions: Number(r.conversions) || 0,
      rejected: Number(r.rejected) || 0,
      revenue: Number(r.revenue) || 0,
    }));
    i1 = evaluateConversionLedger(buckets, reportDays, window);
  } catch (error) {
    i1 = {
      invariant: "conversions-vs-report",
      pass: false,
      window,
      ledgerTotal: 0,
      ledgerApprovedTotal: 0,
      ledgerRejectedTotal: 0,
      ledgerRevenue: 0,
      reportTotal: 0,
      reportRejectedTotal: 0,
      reportRevenue: 0,
      diffBuckets: [
        { day: "*", metric: "conversions", expected: 0, actual: 0, attribution: `查询失败：${String(error)}` },
      ],
    };
  }

  // I2：outbox 状态机封闭
  let i2: I2Result;
  try {
    const [countRows, violationRows] = await Promise.all([
      queryAll<Record<string, unknown>>(env.DB, I2_COUNT_SQL),
      queryAll<Record<string, unknown>>(env.DB, outboxViolationWhere(), [staleCutoff]),
    ]);
    const countsByState: Record<string, number> = {};
    for (const row of countRows) countsByState[String((row as any).state)] = Number((row as any).n) || 0;
    const violations: OutboxViolationRow[] = violationRows.map((row: any) => ({
      id: Number(row.id),
      conversion_id: String(row.conversion_id),
      target_index: Number(row.target_index),
      state: String(row.state),
      // reason 按 WHERE 分支在 JS 侧归类（SQL 内不写 CASE，保持查询只读且可直查复核）
      reason: classifyOutboxViolation(row, staleCutoff),
      lease_expires_at: row.lease_expires_at == null ? null : String(row.lease_expires_at),
      last_error: row.last_error == null ? null : String(row.last_error),
    }));
    i2 = evaluateOutboxViolations(violations, countsByState, staleMs);
  } catch (error) {
    i2 = {
      invariant: "outbox-state-machine",
      pass: false,
      countsByState: {},
      staleLeaseThresholdMs: staleMs,
      violations: [
        {
          id: -1,
          conversion_id: "",
          target_index: -1,
          state: "query_error",
          reason: `查询失败：${String(error)}`,
          lease_expires_at: null,
          last_error: null,
        },
      ],
    };
  }

  // I3：AE（自动加权 COUNT()）vs D1 rollup。窗口起点早于 AE 保留期边界时整窗标记 skipped。
  let i3: I3Result;
  try {
    // D5 F4：保留期守卫判定用窗口起点 window.from（文档 intent 即「窗口起点早于保留期边界则整窗 skipped」）。
    // 旧实现误用 window.to——完整日窗口的 to 恒为「今天」，守卫实际从未触发，>90 天数据被静默当作「已对账通过」。
    const inRetention = windowWithinAeRetention(window, options.nowMs, retentionDays);
    const [aeRes, d1Res, runsRes] = await Promise.all([
      env.ANALYTICS_SQL.query<Record<string, unknown>>({
        query: `SELECT COUNT() AS clicks FROM ${clickAeTable(clickAeDataset(env.ENVIRONMENT))}\nWHERE timestamp >= $from\n  AND timestamp < $until\n  AND ${BLOCKED_INDEX_EXCLUSION}`,
        params: { from: window.from, until: window.to },
      }),
      queryOne<D1RowFirst>(env.DB, I3_D1_SQL, [window.from, window.to]),
      queryOne<D1RowFirst>(env.DB, I3_RUNS_SQL, [window.from, window.to]),
    ]);
    const aeClicks = Number((aeRes?.data?.[0] as any)?.clicks) || 0;
    const d1Clicks = Number(d1Res?.clicks) || 0;
    const rollupFailedHours = Number(runsRes?.failed_hours) || 0;
    i3 = evaluateClickRollup({
      window,
      aeClicks,
      d1Clicks,
      rollupFailedHours,
      withinRetention: inRetention,
      threshold,
    });
  } catch (error) {
    i3 = {
      invariant: "ae-vs-rollup",
      pass: false,
      skipped: false,
      window,
      aeClicks: 0,
      d1Clicks: 0,
      diff: 0,
      diffRatio: 0,
      threshold,
      rollupFailedHours: 0,
      weightedDisclosure: AE_SAMPLING_DISCLOSURE,
      error: `查询失败：${String(error)}`,
    };
  }

  return {
    at: new Date(options.nowMs).toISOString(),
    window,
    days,
    pass: i1.pass && i2.pass && i3.pass,
    i1,
    i2,
    i3,
  };
}

/** 把违规行的字段组合映射回可读 reason（与 outboxViolationWhere 的分支一一对应）。 */
function classifyOutboxViolation(row: Record<string, unknown>, staleCutoff: string): string {
  const state = String(row.state);
  const leaseExpiresAt = row.lease_expires_at == null ? null : String(row.lease_expires_at);
  const lastError = row.last_error == null ? "" : String(row.last_error);
  if (state === "in_flight") {
    if (leaseExpiresAt !== null && leaseExpiresAt <= staleCutoff) return "stale_lease";
    return "in_flight_without_lease";
  }
  if (state === "delivered") {
    return row.delivered_at == null && leaseExpiresAt === null
      ? "delivered_without_delivered_at"
      : "delivered_with_lease";
  }
  if (state === "failed") return lastError === "" ? "failed_without_last_error" : "terminal_with_lease";
  if (state === "pending") return "pending_with_lease";
  return "invalid_state";
}
