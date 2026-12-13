// cron.ts —— Workers Cron 入口（调度骨架；各任务执行体单源在 src/lib/cron-jobs.ts）。
// 调度：wrangler.jsonc `triggers.crons`（UTC）。Cron 在整点后触发，汇总「最近 N 个完整小时」，
// 重算前几小时以吸收 AE 迟到数据（UPSERT 幂等，不会重复计数）。见 docs/m5-rollup-plan.md。
import type { Env } from "./types";
import { isReconciliationDue } from "./lib/reconciliation";
import {
  runAlarmEvaluationJob,
  runCapiAutoDispatchJob,
  runCapacityCounterReconcile,
  runConnectorSync,
  runConversionContextQueue,
  runConversionDimensionsBackfill,
  runDailyReconciliationJob,
  runEntityCountsSnapshot,
  runFlowMonitoring,
  runFlowRuntimePublication,
  runHourlyLedgerAndRollup,
  runIpDbUpdates,
  runLiveConfigPrewarm,
  runPostbackOutboxQueue,
  runRetentionDryRun,
  runSnapshotRepair,
  type CronJobContext,
} from "./lib/cron-jobs";

export { CRON_TASK_TIMEOUT_MS, queueHasLiveWork, runWithTimeout } from "./lib/cron-jobs";

/** 每次重算的完整小时数：当前小时不计；越大越能吸收迟到数据，但 AE 查询/ D1 写也越多。 */
export const ROLLUP_LOOKBACK_HOURS = 3;

export async function scheduled(controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
  const nowMs = controller.scheduledTime || Date.now();
  const ctx: CronJobContext = { env, cron: controller.cron, nowMs, reconciliationDue: isReconciliationDue(nowMs) };
  const realDb = Boolean(env.DB && typeof (env.DB as { prepare?: unknown }).prepare === "function");
  const fiveMinute = !realDb || new Date(nowMs).getUTCMinutes() % 5 === 0;

  await runConversionContextQueue(ctx);
  await runConversionDimensionsBackfill(ctx);
  await runPostbackOutboxQueue(ctx);
  await runFlowMonitoring(ctx);
  await runFlowRuntimePublication(ctx);

  // #682 E2：低优先级巡检任务降频至每 5 分钟。
  if (fiveMinute) {
    await runSnapshotRepair(ctx);
    // #perf-P0-B：预热 active Campaign 的 live-config 到 KV + Cache API + L1 快照。
    await runLiveConfigPrewarm(ctx);
  }

  // A2/每日对账（UTC 04:17 槽）+ 容量计数对账 + 保留期 dry-run。
  await runDailyReconciliationJob(ctx);
  await runCapacityCounterReconcile(ctx);
  await runRetentionDryRun(ctx);

  // #682 E2：IP 库更新 / 流量源同步 / CAPI 自动投递 每 5 分钟。
  if (fiveMinute) {
    await runIpDbUpdates(ctx);
    await runConnectorSync(ctx);
    await runCapiAutoDispatchJob(ctx);
  }
  // #974(S1)：每 5 分钟刷新管理端实体计数快照。
  if (fiveMinute && env.DB) await runEntityCountsSnapshot(ctx);
  // #1196 P1-y：每 5 分钟评估指标告警。
  await runAlarmEvaluationJob(ctx);

  // #975 兼容 */5 Cron（UTC 05 分触发）与旧测试夹具（UTC 07 分触发）。
  const utcMin = new Date(nowMs).getUTCMinutes();
  if (utcMin !== 5 && utcMin !== 7) return;
  // #663 C1：小时任务逐个隔离（ledger + rollup + domains 健康探测）。
  await runHourlyLedgerAndRollup(ctx);
}
