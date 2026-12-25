// reconciliation.test.ts —— A2 完整性不变量对账（task-13）的 fixture 用例。
// 三条不变量（docs/brief-deep-verification-2026-11-15.md §1 A2）：
//   I1 转化入账 = 报表聚合（原始账本分桶 vs 报表引擎 CASE 口径，差异按桶归因）
//   I2 outbox 状态机封闭（lease/last_error/delivered_at 字段约束 + 僵死 in_flight）
//   I3 AE 采样聚合 vs D1 click_stats_hourly 差异有界（阈值可配，默认 5%）
// 注意口径事实：本仓 AE 走 Analytics SQL binding，COUNT() 自动加权采样，无 _sample_interval 列
// （见 report.ts 头注释）；conversions 无独立 rollup 表，I1 校验的是报表 SQL 与原始账本的映射一致性。
import { afterEach, describe, expect, it } from "vitest";
import {
  AE_SAMPLING_DISCLOSURE,
  DEFAULT_AE_D1_DIFF_RATIO,
  DEFAULT_OUTBOX_STALE_LEASE_MS,
  DEFAULT_RECONCILIATION_DAYS,
  RECONCILIATION_UTC_HOUR,
  RECONCILIATION_UTC_MINUTE,
  OUTBOX_VALID_STATES,
  evaluateClickRollup,
  evaluateConversionLedger,
  evaluateOutboxViolations,
  isReconciliationDue,
  reconciliationToLogs,
  reconciliationWindow,
  runDailyReconciliation,
  windowWithinAeRetention,
  type LedgerBucket,
  type OutboxViolationRow,
  type ReportDay,
} from "./reconciliation";
import { createTestD1 } from "./testing/sqlite-d1";
import { OUTBOX_STATES } from "../../shared/postback-outbox";

const WINDOW = { from: "2026-11-14T00:00:00.000Z", to: "2026-11-15T00:00:00.000Z" };

function ledgerBucket(overrides: Partial<LedgerBucket>): LedgerBucket {
  return {
    day: "2026-11-14",
    status: "approved",
    conversionType: "sale",
    capacityCounted: 1,
    count: 10,
    revenue: 100,
    ...overrides,
  };
}

describe("I1 evaluateConversionLedger", () => {
  it("passes when the report engine matches the raw ledger mapping", () => {
    const buckets = [
      ledgerBucket({}),
      ledgerBucket({ status: "rejected", conversionType: "rejected", count: 3, revenue: 0 }),
      // capacity_counted=0 的行仍计入报表（容量口径独立），不应造成差异
      ledgerBucket({ conversionType: "lead", capacityCounted: 0, count: 4, revenue: 40 }),
    ];
    const reportDays: ReportDay[] = [{ day: "2026-11-14", conversions: 14, rejected: 3, revenue: 140 }];
    const result = evaluateConversionLedger(buckets, reportDays, WINDOW);
    expect(result.pass).toBe(true);
    expect(result.diffBuckets).toEqual([]);
    expect(result.ledgerApprovedTotal).toBe(14);
    expect(result.ledgerRejectedTotal).toBe(3);
    expect(result.ledgerRevenue).toBe(140);
  });

  it("fails with attributed top diff buckets when report SQL drifts from the ledger", () => {
    const buckets = [
      ledgerBucket({ count: 10, revenue: 100 }),
      ledgerBucket({ status: "rejected", conversionType: "rejected", count: 3 }),
      ledgerBucket({ status: "rejected", conversionType: "trash", count: 2 }),
    ];
    // 报表侧漏掉 2 笔 approved + 多计 1 笔 rejected（模拟 CASE 语义漂移）
    const reportDays: ReportDay[] = [{ day: "2026-11-14", conversions: 8, rejected: 4, revenue: 100 }];
    const result = evaluateConversionLedger(buckets, reportDays, WINDOW);
    expect(result.pass).toBe(false);
    expect(result.diffBuckets.length).toBeGreaterThan(0);
    const conversionsDiff = result.diffBuckets.find((d) => d.metric === "conversions");
    expect(conversionsDiff).toMatchObject({ expected: 10, actual: 8, day: "2026-11-14" });
    expect(conversionsDiff?.attribution).toContain("status");
    const rejectedDiff = result.diffBuckets.find((d) => d.metric === "rejected");
    expect(rejectedDiff).toMatchObject({ expected: 5, actual: 4 });
  });

  it("flags revenue drift separately from count drift", () => {
    const buckets = [ledgerBucket({ count: 10, revenue: 100 })];
    const reportDays: ReportDay[] = [{ day: "2026-11-14", conversions: 10, rejected: 0, revenue: 90 }];
    const result = evaluateConversionLedger(buckets, reportDays, WINDOW);
    expect(result.pass).toBe(false);
    expect(result.diffBuckets.map((d) => d.metric)).toContain("revenue");
    expect(result.diffBuckets.map((d) => d.metric)).not.toContain("conversions");
  });

  it("treats a report day missing from the ledger (and vice versa) as a diff", () => {
    const result = evaluateConversionLedger(
      [],
      [{ day: "2026-11-14", conversions: 5, rejected: 0, revenue: 0 }],
      WINDOW,
    );
    expect(result.pass).toBe(false);
    expect(result.diffBuckets.some((d) => d.day === "2026-11-14" && d.actual === 5 && d.expected === 0)).toBe(true);
  });

  // #346：负值行（rejected 扣回对冲）与多币种行在对账口径内可解释——
  // I1 两侧（原始账本分桶 / 报表 CASE 口径）对同一行集求和，负值与币种不参与分桶，
  // 因此负 revenue 与混合 currency 都不会造成误报；此用例固定该性质防止未来漂移。
  it("reconciles negative-revenue clawbacks and mixed-currency rows without false diffs", () => {
    const buckets = [
      ledgerBucket({ count: 2, revenue: 6 }), // approved：10 + (-4)，负值计入 SUM
      ledgerBucket({ status: "rejected", conversionType: "rejected", count: 1, revenue: -9 }), // 扣回负 payout 存 rejected 行
    ];
    const reportDays: ReportDay[] = [{ day: "2026-11-14", conversions: 2, rejected: 1, revenue: 6 }];
    const result = evaluateConversionLedger(buckets, reportDays, WINDOW);
    expect(result.pass).toBe(true);
    expect(result.ledgerRevenue).toBe(-3);
    expect(result.reportRevenue).toBe(6);
  });
});

describe("I2 evaluateOutboxViolations", () => {
  const violation = (overrides: Partial<OutboxViolationRow>): OutboxViolationRow => ({
    id: 1,
    conversion_id: "c1",
    target_index: 0,
    state: "in_flight",
    reason: "stale_lease",
    lease_expires_at: null,
    last_error: null,
    ...overrides,
  });

  it("passes with zero violations and valid state coverage", () => {
    expect(OUTBOX_VALID_STATES).toBe(OUTBOX_STATES);
    const result = evaluateOutboxViolations([], { pending: 3, in_flight: 1, delivered: 8, failed: 2 });
    expect(result.pass).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it("fails on stale in_flight leases beyond the threshold", () => {
    const rows = [violation({ reason: "stale_lease" })];
    const result = evaluateOutboxViolations(rows, { in_flight: 1 });
    expect(result.pass).toBe(false);
    expect(result.staleLeaseThresholdMs).toBe(DEFAULT_OUTBOX_STALE_LEASE_MS);
  });

  it("fails on every forbidden field/state combination", () => {
    const rows = [
      violation({ id: 2, state: "delivered", reason: "delivered_with_lease" }),
      violation({ id: 3, state: "delivered", reason: "delivered_without_delivered_at" }),
      violation({ id: 4, state: "failed", reason: "failed_without_last_error" }),
      violation({ id: 5, state: "failed", reason: "terminal_with_lease" }),
      violation({ id: 6, state: "pending", reason: "pending_with_lease" }),
      violation({ id: 7, state: "queued", reason: "invalid_state" }),
      violation({ id: 8, state: "in_flight", reason: "in_flight_without_lease" }),
    ];
    const result = evaluateOutboxViolations(rows, { delivered: 2, failed: 2, pending: 1, queued: 1, in_flight: 1 });
    expect(result.pass).toBe(false);
    expect(result.violations).toHaveLength(7);
    expect(Object.keys(result.countsByState)).toContain("queued");
  });
});

describe("I3 evaluateClickRollup", () => {
  it("#546/#662：I3 结果携带 AE 采样口径披露（采样加权 + 14 KiB 丢弃）", () => {
    const result = evaluateClickRollup({
      window: WINDOW,
      aeClicks: 1000,
      d1Clicks: 1000,
      rollupFailedHours: 0,
      withinRetention: true,
    });
    expect(result.weightedDisclosure).toContain("采样");
    expect(result.weightedDisclosure).toContain("14 KiB");
    expect(AE_SAMPLING_DISCLOSURE).toContain("_sample_interval");
  });

  it("passes when the AE weighted clicks match D1 rollup within the threshold", () => {
    const result = evaluateClickRollup({
      window: WINDOW,
      aeClicks: 1000,
      d1Clicks: 980,
      rollupFailedHours: 0,
      withinRetention: true,
    });
    expect(result.pass).toBe(true);
    expect(result.threshold).toBe(DEFAULT_AE_D1_DIFF_RATIO);
    expect(result.diffRatio).toBeCloseTo(0.02, 5);
  });

  it("fails when the diff ratio exceeds the configurable threshold", () => {
    const result = evaluateClickRollup({
      window: WINDOW,
      aeClicks: 1000,
      d1Clicks: 900,
      rollupFailedHours: 0,
      withinRetention: true,
      threshold: 0.05,
    });
    expect(result.pass).toBe(false);
    expect(result.diffRatio).toBeCloseTo(0.1, 5);
  });

  it("fails when any rollup hour is marked not-ok (coverage cannot be trusted)", () => {
    const result = evaluateClickRollup({
      window: WINDOW,
      aeClicks: 1000,
      d1Clicks: 1000,
      rollupFailedHours: 2,
      withinRetention: true,
    });
    expect(result.pass).toBe(false);
  });

  it("passes symmetric zero windows without dividing by zero", () => {
    const result = evaluateClickRollup({
      window: WINDOW,
      aeClicks: 0,
      d1Clicks: 0,
      rollupFailedHours: 0,
      withinRetention: true,
    });
    expect(result.pass).toBe(true);
    expect(result.diffRatio).toBe(0);
  });

  it("marks windows beyond AE retention as skipped instead of failing", () => {
    const result = evaluateClickRollup({
      window: { from: "2026-01-01T00:00:00.000Z", to: "2026-01-02T00:00:00.000Z" },
      aeClicks: 0,
      d1Clicks: 5000,
      rollupFailedHours: 0,
      withinRetention: false,
    });
    expect(result.skipped).toBe(true);
    expect(result.pass).toBe(true);
  });

  // D5 F4：skipped 不再静默 `pass:true`，显式标注原因。
  it("carries skipReason=outside-ae-retention when beyond retention (not silent)", () => {
    const result = evaluateClickRollup({
      window: { from: "2026-01-01T00:00:00.000Z", to: "2026-01-02T00:00:00.000Z" },
      aeClicks: 0,
      d1Clicks: 5000,
      rollupFailedHours: 0,
      withinRetention: false,
    });
    expect(result.skipReason).toBe("outside-ae-retention");
  });
});

// D5 F4：I3 窗口默认从 1 天扩到 7 天；保留期边界守卫用窗口起点 window.from 判定。
describe("I3 窗口与 AE 保留期边界", () => {
  const databases: Awaited<ReturnType<typeof createTestD1>>[] = [];
  afterEach(() => databases.splice(0).forEach((db) => db.close()));

  it("默认窗口回看 DEFAULT_RECONCILIATION_DAYS=7 个完整 UTC 日", () => {
    expect(DEFAULT_RECONCILIATION_DAYS).toBe(7);
    const nowMs = Date.parse("2026-11-15T04:17:00.000Z");
    const w = reconciliationWindow(nowMs, DEFAULT_RECONCILIATION_DAYS);
    expect(w.from).toBe("2026-11-08T00:00:00.000Z");
    expect(w.to).toBe("2026-11-15T00:00:00.000Z");
  });

  it("保留期边界：窗口完全在保留期内 true；from 恰等于 cutoff 或更早 false", () => {
    const nowMs = Date.parse("2026-11-15T04:17:00.000Z");
    // 30 天窗口完全在 90 天保留期内 → true
    expect(windowWithinAeRetention(reconciliationWindow(nowMs, 30), nowMs, 90)).toBe(true);
    // 90 天窗口 from 恰等于保留期起点 → false（整窗不可比）
    expect(windowWithinAeRetention(reconciliationWindow(nowMs, 90), nowMs, 90)).toBe(false);
    // 120 天窗口跨越保留期 → false
    expect(windowWithinAeRetention(reconciliationWindow(nowMs, 120), nowMs, 90)).toBe(false);
    // 收窄保留期到 7 天：30 天窗口即不可比
    expect(windowWithinAeRetention(reconciliationWindow(nowMs, 30), nowMs, 7)).toBe(false);
  });

  it("env RECON_AE_RETENTION_DAYS 收窄后窗口落在保留期外 → i3 skipped + skipReason", async () => {
    const db = await createTestD1();
    databases.push(db);
    const analyticsSqlStub = { query: async () => ({ data: [{ clicks: 0 }] }) } as any;
    const report = await runDailyReconciliation(
      { DB: db as any, ANALYTICS_SQL: analyticsSqlStub, ENVIRONMENT: "production", RECON_AE_RETENTION_DAYS: "1" },
      { nowMs: Date.parse("2026-11-15T04:17:00.000Z") },
    );
    expect(report.i3.skipped).toBe(true);
    expect(report.i3.skipReason).toBe("outside-ae-retention");
  });

  it("env RECON_WINDOW_DAYS 覆盖窗口天数并写入报告", async () => {
    const db = await createTestD1();
    databases.push(db);
    const analyticsSqlStub = { query: async () => ({ data: [{ clicks: 0 }] }) } as any;
    const report = await runDailyReconciliation(
      { DB: db as any, ANALYTICS_SQL: analyticsSqlStub, ENVIRONMENT: "production", RECON_WINDOW_DAYS: "14" },
      { nowMs: Date.parse("2026-11-15T04:17:00.000Z") },
    );
    expect(report.days).toBe(14);
    expect(report.window.from).toBe("2026-11-01T00:00:00.000Z");
    expect(report.window.to).toBe("2026-11-15T00:00:00.000Z");
  });
});

describe("daily cron gate", () => {
  it("fires once per day at the fixed UTC minute", () => {
    expect(RECONCILIATION_UTC_HOUR).toBe(4);
    expect(RECONCILIATION_UTC_MINUTE).toBe(15);
    expect(isReconciliationDue(Date.parse("2026-11-15T04:15:00.000Z"))).toBe(true);
    expect(isReconciliationDue(Date.parse("2026-11-15T04:17:00.000Z"))).toBe(false);
    expect(isReconciliationDue(Date.parse("2026-11-15T04:14:00.000Z"))).toBe(false);
    expect(isReconciliationDue(Date.parse("2026-11-15T05:15:00.000Z"))).toBe(false);
  });

  it("due minute is reachable by every cron expression configured across wrangler configs (#1185)", async () => {
    // 守卫本质：fixed UTC minute 必须落在真实 `*/5` 槽上；Stage 2B 起 Cron 迁至 wrangler.admin.jsonc，
    // 合并检查 Worker A + Worker B 全部配置，同时守卫「全网仅一条唯一 cron（不双跑）」。
    // @ts-ignore Worker typecheck excludes Node types.
    const { readFileSync } = await import("node:fs");
    const extractCrons = (file: string): string[] => {
      const raw = readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "");
      const match = raw.match(/"crons"\s*:\s*\[([^\]]*)\]/);
      return [...(match?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    };
    const crons = [...extractCrons("wrangler.jsonc"), ...extractCrons("wrangler.admin.jsonc")];
    expect(crons.length, "wrangler.jsonc 或 wrangler.admin.jsonc 必须声明 triggers.crons").toBeGreaterThan(0);
    // 生产现网只允许单条 cron（免费档 cron 唯一落点原则，见 src/cron.ts）。
    expect(crons).toHaveLength(1);
    const dueUtcMs = Date.UTC(2026, 10, 15, RECONCILIATION_UTC_HOUR, RECONCILIATION_UTC_MINUTE);
    const due = new Date(dueUtcMs);
    for (const expr of crons) {
      expect(
        cronFiresAtUtcMinute(expr, due),
        `${expr} 必须在 UTC ${RECONCILIATION_UTC_HOUR}:${String(RECONCILIATION_UTC_MINUTE).padStart(2, "0")} 触发`,
      ).toBe(true);
    }
    // 反面样例：配置若退回 04:17（*/5 不可达），同一判定应为 false——证明本守卫能抓住旧缺陷。
    expect(cronFiresAtUtcMinute(crons[0], new Date(Date.UTC(2026, 10, 15, 4, 17)))).toBe(false);
  });
});

/** 极简 cron 分钟字段求值：支持 `*`、步长 `*` 斜杠 N、数字、逗号列表与 a-b 区间（wrangler.jsonc 仅用每 5 分钟步长）。 */
function cronFiresAtUtcMinute(expr: string, at: Date): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minute, hour] = fields;
  const inField = (field: string, value: number, max: number): boolean => {
    for (const part of field.split(",")) {
      const stepMatch = /^\*\/(\d+)$/.exec(part);
      if (stepMatch) {
        if (value % Number(stepMatch[1]) === 0) return true;
        continue;
      }
      if (part === "*") return true;
      const rangeMatch = /^(\d+)-(\d+)$/.exec(part);
      if (rangeMatch) {
        if (value >= Number(rangeMatch[1]) && value <= Number(rangeMatch[2])) return true;
        continue;
      }
      if (/^\d+$/.test(part) && Number(part) === value) return true;
      if (value < 0 || value > max) return false;
    }
    return false;
  };
  return inField(minute, at.getUTCMinutes(), 59) && inField(hour, at.getUTCHours(), 23);
}

describe("reconciliationToLogs", () => {
  it("writes a cron-category admin log with error summary only on failure", () => {
    const failing = {
      at: "2026-11-15T04:17:00.000Z",
      window: WINDOW,
      days: 1,
      pass: false,
      i1: evaluateConversionLedger([], [{ day: "2026-11-14", conversions: 5, rejected: 0, revenue: 0 }], WINDOW),
      i2: evaluateOutboxViolations(
        [
          {
            id: 9,
            conversion_id: "c9",
            target_index: 0,
            state: "failed",
            reason: "failed_without_last_error",
            lease_expires_at: null,
            last_error: null,
          },
        ],
        {},
      ),
      i3: evaluateClickRollup({
        window: WINDOW,
        aeClicks: 1000,
        d1Clicks: 100,
        rollupFailedHours: 0,
        withinRetention: true,
      }),
    };
    const logs = reconciliationToLogs(failing);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ category: "cron", action: "reconciliation" });
    expect(logs[0].error).toBeTruthy();
    expect(logs[0].metadata).toContain('"pass":false');
    // #546：对账落痕携带 AE 采样口径披露（可信度注解）。
    expect(logs[0].metadata).toContain('"disclosure"');
    expect(logs[0].metadata).toContain("采样");
    expect(logs[0].metadata).toContain("14 KiB");

    const passing = { ...failing, pass: true };
    const okLogs = reconciliationToLogs(passing);
    expect(okLogs).toHaveLength(1);
    expect(okLogs[0].error).toBeUndefined();
  });
});

describe("I1 runDailyReconciliation conversionTypes alignment", () => {
  const databases: Awaited<ReturnType<typeof createTestD1>>[] = [];
  afterEach(() => databases.splice(0).forEach((db) => db.close()));

  const NOW_MS = Date.parse("2026-11-15T04:17:00.000Z");
  const analyticsSqlStub = {
    query: async () => ({ data: [{ clicks: 0 }], meta: [] }),
  } as any;

  it("detects conversionTypes config drift (e.g. sale includeInRevenue: false) instead of silently passing", async () => {
    const db = await createTestD1();
    databases.push(db);
    await db
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, status, conversion_type, revenue, created_at)
         VALUES ('conv-1', 'clk-1', 'approved', 'sale', 50, '2026-11-14T12:00:00.000Z')`,
      )
      .run();

    const driftedSettings = {
      conversionTypes: [
        { id: "sale", name: "Sale", includeInConversions: true, includeInRevenue: false },
        { id: "lead", name: "Lead", includeInConversions: true, includeInRevenue: true },
      ],
    };
    const kvStub = {
      get: async () => JSON.stringify(driftedSettings),
    } as any;

    const report = await runDailyReconciliation(
      { DB: db as any, ANALYTICS_SQL: analyticsSqlStub, ENVIRONMENT: "production", DOMAIN_CONFIG_CACHE: kvStub },
      { nowMs: NOW_MS },
    );
    expect(report.i1.pass).toBe(false);
    expect(report.i1.ledgerRevenue).toBe(50);
    expect(report.i1.reportRevenue).toBe(0);
    expect(report.i1.diffBuckets).toContainEqual(
      expect.objectContaining({
        day: "2026-11-14",
        metric: "revenue",
        expected: 50,
        actual: 0,
      }),
    );

    // Without DOMAIN_CONFIG_CACHE, I1 falls back to types=undefined (status='approved') and passes
    const fallbackReport = await runDailyReconciliation(
      { DB: db as any, ANALYTICS_SQL: analyticsSqlStub, ENVIRONMENT: "production" },
      { nowMs: NOW_MS },
    );
    expect(fallbackReport.i1.pass).toBe(true);
    expect(fallbackReport.i1.reportRevenue).toBe(50);
  });
});
