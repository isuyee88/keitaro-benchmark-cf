// cron-job-hourly.ts —— 每整点（UTC 05/07 槽）的串行小时档任务（从 src/lib/cron-jobs.ts 再拆分）。
// ledger 汇总 + rollup 重算/新鲜度 SLO + Domains 健康探测；任一失败不阻断后续（各自隔离）。
import { queryOne } from "../infra/db";
import { failedRollupHours, mergeRollupHours, recentCompleteHours, runRollup } from "./rollup";
import { computeRollupFreshness } from "../routes/admin-rollup";
import { cronTaskTimeoutMs, rollupFreshnessSloHours, rollupLookbackHours } from "./env-tuning";
import { runDomainChecks } from "./domain-check";
import { runFlowClickLedger } from "./flow-click-ledger-schedule";
import { batchInsertAdminLogs } from "./admin-logs";
import { runWithTimeout, queueHasLiveWork, type CronJobContext } from "./cron-jobs";

export async function runHourlyLedgerAndRollup(ctx: CronJobContext): Promise<void> {
  const { env, cron, nowMs } = ctx;
  // #663 C1：小时任务逐个隔离——任一任务抛错只记结构化失败事件，不得跳过后续任务。
  try {
    const ledger = await runWithTimeout(
      runFlowClickLedger(env, { nowMs }),
      cronTaskTimeoutMs(env),
      "flow-click-ledger",
    );
    console.log(JSON.stringify({ event: "flow-click-ledger", cron, ...ledger }));
  } catch (e) {
    console.error(
      JSON.stringify({ event: "flow-click-ledger-failed", cron, error: e instanceof Error ? e.message : String(e) }),
    );
  }
  try {
    const sinceISO = new Date(nowMs - 7 * 86_400_000).toISOString();
    // #753-C3：rollup 回填前置探测——近 7 天无失败小时则跳过 failedRollupHours（不遍历 rollup_runs 找失败）。
    const hasFailedHours = await queueHasLiveWork(
      env.DB,
      "SELECT 1 FROM rollup_runs WHERE ok = 0 AND hour_utc >= ? LIMIT 1",
      sinceISO,
    );
    const failedHours = hasFailedHours ? await failedRollupHours(env.DB, { limit: 6, sinceISO }).catch(() => []) : [];
    const hours = mergeRollupHours(recentCompleteHours(nowMs, rollupLookbackHours(env)), failedHours);
    const results = await runWithTimeout(runRollup(env, hours), cronTaskTimeoutMs(env), "rollup");
    const failed = results.filter((r) => !r.ok);
    // #1034 Rollup 新鲜度 SLO 水位线检查：若最新成功小时滞后超过 ROLLUP_FRESHNESS_SLO_HOURS，记入 admin_logs 告警。
    try {
      const latestOk = await queryOne<{ hour_utc: string; updated_at: string }>(
        env.DB,
        "SELECT hour_utc, updated_at FROM rollup_runs WHERE ok = 1 ORDER BY hour_utc DESC LIMIT 1",
      );
      const freshness = computeRollupFreshness(latestOk, rollupFreshnessSloHours(env), nowMs);
      if (freshness.status === "stale") {
        console.warn(JSON.stringify({ event: "rollup-freshness-slo-breach", cron, ...freshness }));
        await batchInsertAdminLogs(env.DB, [
          {
            category: "cron",
            entityType: "rollup",
            entityId: freshness.expectedHour,
            action: "rollup_freshness_stale",
            status: 503,
            error: `Rollup lag ${freshness.lagHours ?? "unknown"}h exceeds SLO ${freshness.sloHours}h`,
            metadata: JSON.stringify(freshness),
          },
        ]);
      }
    } catch {
      /* SLO 观测失败不阻断后续任务 */
    }
    // 结构化日志：Cron Events / Workers Logs 可直接检索 event=rollup。
    console.log(
      JSON.stringify({
        event: "rollup",
        cron,
        at: new Date(nowMs).toISOString(),
        hours,
        rows: results.reduce((n, r) => n + r.rows, 0),
        failed: failed.length,
        results,
      }),
    );
  } catch (e) {
    console.error(JSON.stringify({ event: "rollup-failed", cron, error: e instanceof Error ? e.message : String(e) }));
  }

  // #50 Domains 健康探测：同一落点串行执行（免费档 cron 唯一落点原则，不加第二条 crons）。
  // 探测失败不抛——域名不可达是待运营处置的数据，不是流水线故障；结果结构化落日志。
  try {
    const checks = await runWithTimeout(runDomainChecks(env), cronTaskTimeoutMs(env), "domain-check");
    console.log(
      JSON.stringify({
        event: "domain-check",
        cron,
        at: new Date(nowMs).toISOString(),
        total: checks.total,
        failed: checks.failed,
        results: checks.results,
      }),
    );
  } catch (e) {
    console.log(JSON.stringify({ event: "domain-check", cron, error: e instanceof Error ? e.message : String(e) }));
  }
}
