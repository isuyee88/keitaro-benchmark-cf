/**
 * @module cron/five-minute-tasks
 * @description Parallel periodic Cron runners (every 5m, 15m, and daily UTC 04:15 reconciliation).
 * Consolidates previously sequential barriers into a single `Promise.allSettled` wave so
 * periodic Cron wallTime P99 scales with `max(T_i)` instead of `sum(T_i)`.
 */
import type { Env } from "../types";
import { cronTaskTimeoutMs } from "../lib/env-tuning";
import { batchInsertAdminLogs } from "../lib/admin-logs";
import { repairRuntimeSnapshots } from "../lib/runtime-snapshot-repair";
import { isReconciliationDue, reconciliationToLogs, runDailyReconciliation } from "../lib/reconciliation";
import { reconcileCapacityCounters } from "../lib/offer-capacity-count-reconcile";
import { auditRetentionDryRun } from "../lib/retention";
import { runPlacementStopLossCron } from "../lib/placement-stop-loss";
import { prunePlacementTelemetryDedup } from "../lib/placement-telemetry";
import { runIpDbUpdatesDue } from "../lib/ip-dbs";
import { runDueConnectorSyncs } from "../lib/connector-scheduler";
import { prewarmActiveCampaignConfigs } from "../lib/live-config-prewarm";
import { refreshEntityCountsSnapshot } from "../lib/admin-counts-snapshot";
import { createAlarmRuntime } from "../lib/alarm-runtime";
import { runAlarmEvaluation } from "../lib/alarm-cron";
import { listEnabledAlarmRules } from "../lib/alarm-rules-store";
import { loadClickCost } from "../lib/alarm-metrics";
import { clickAeDataset } from "../lib/ae-dataset";
import { runCapiAutoDispatch } from "../lib/capi";
import type { HourlyCronDeps } from "./hourly-tasks";

export interface PeriodicCronContext {
  controller: ScheduledController;
  env: Env;
  nowMs: number;
  utcMin: number;
  fiveMinuteSlot: boolean;
  repairDue: boolean;
  defaultTimeoutMs: number;
  deps: HourlyCronDeps;
}

async function runRepairTask(ctx: PeriodicCronContext): Promise<void> {
  try {
    const repair = await repairRuntimeSnapshots(ctx.env, { limit: 10 });
    if (repair.failed > 0) {
      console.warn(JSON.stringify({ event: "runtime-snapshot-repair", cron: ctx.controller.cron, ...repair }));
    } else if (repair.repaired > 0) {
      console.log(JSON.stringify({ event: "runtime-snapshot-repair", cron: ctx.controller.cron, ...repair }));
    }
  } catch {
    console.warn(
      JSON.stringify({
        event: "runtime-snapshot-repair",
        cron: ctx.controller.cron,
        error: "snapshot-repair-unavailable",
      }),
    );
  }
}

async function runPrewarmTask(ctx: PeriodicCronContext): Promise<void> {
  try {
    const prewarmed = await ctx.deps.runWithTimeout(
      prewarmActiveCampaignConfigs(ctx.env),
      cronTaskTimeoutMs(ctx.env),
      "live-config-prewarm",
    );
    if (prewarmed.attempted > 0) {
      console.log(JSON.stringify({ event: "live-config-prewarm", cron: ctx.controller.cron, ...prewarmed }));
    }
  } catch (e) {
    console.warn(
      JSON.stringify({
        event: "live-config-prewarm",
        cron: ctx.controller.cron,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runReconciliationTask(ctx: PeriodicCronContext): Promise<void> {
  try {
    const report = await runDailyReconciliation(ctx.env, { nowMs: ctx.nowMs });
    console.log(
      JSON.stringify({
        event: "reconciliation",
        cron: ctx.controller.cron,
        at: report.at,
        pass: report.pass,
        i1: { pass: report.i1.pass, diffs: report.i1.diffBuckets.length },
        i2: { pass: report.i2.pass, violations: report.i2.violations.length },
        i3: {
          pass: report.i3.pass,
          skipped: report.i3.skipped,
          diffRatio: report.i3.diffRatio,
          threshold: report.i3.threshold,
        },
      }),
    );
    await batchInsertAdminLogs(ctx.env.DB, reconciliationToLogs(report));
  } catch (e) {
    console.log(
      JSON.stringify({
        event: "reconciliation",
        cron: ctx.controller.cron,
        at: new Date(ctx.nowMs).toISOString(),
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runCapacityReconcileTask(ctx: PeriodicCronContext): Promise<void> {
  try {
    const counter = await reconcileCapacityCounters(ctx.env.DB, { nowMs: ctx.nowMs });
    console.log(JSON.stringify({ event: "capacity-counter-reconcile", cron: ctx.controller.cron, ...counter }));
  } catch (e) {
    console.log(
      JSON.stringify({
        event: "capacity-counter-reconcile",
        cron: ctx.controller.cron,
        at: new Date(ctx.nowMs).toISOString(),
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runRetentionDryRunTask(ctx: PeriodicCronContext): Promise<void> {
  try {
    const retention = await auditRetentionDryRun(ctx.env.DB, { nowMs: ctx.nowMs });
    const summary = {
      checkedAt: retention.checkedAt,
      totalExpired: retention.totalExpired,
      tables: retention.tables.map((t) => ({
        table: t.table,
        retentionDays: t.retentionDays,
        expiredCount: t.expiredCount,
      })),
    };
    console.log(JSON.stringify({ event: "retention-dry-run", cron: ctx.controller.cron, ...summary }));
    await batchInsertAdminLogs(ctx.env.DB, [
      {
        category: "cron",
        entityType: "retention",
        entityId: "daily",
        action: "retention_dry_run",
        metadata: JSON.stringify(summary),
      },
    ]);
  } catch (e) {
    console.log(
      JSON.stringify({
        event: "retention-dry-run",
        cron: ctx.controller.cron,
        at: new Date(ctx.nowMs).toISOString(),
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runIpDbTask(ctx: PeriodicCronContext): Promise<void> {
  try {
    const ipdb = await runIpDbUpdatesDue(ctx.env, ctx.nowMs);
    if (ipdb?.length) console.log(JSON.stringify({ event: "ipdb-update", cron: ctx.controller.cron, results: ipdb }));
  } catch (e) {
    console.log(
      JSON.stringify({
        event: "ipdb-update",
        cron: ctx.controller.cron,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runConnectorSyncTask(ctx: PeriodicCronContext): Promise<void> {
  const hasJobs = await ctx.deps.queueHasLiveWork(
    ctx.env.DB,
    "SELECT 1 FROM sync_jobs WHERE enabled = 1 AND kind IN ('source_cost', 'network_offers') LIMIT 1",
  );
  if (!hasJobs) return;
  try {
    const synced = await ctx.deps.runWithTimeout(
      runDueConnectorSyncs(ctx.env, ctx.nowMs),
      ctx.defaultTimeoutMs,
      "connector-sync",
    );
    if (synced.attempted > 0) {
      console.log(JSON.stringify({ event: "connector-sync", cron: ctx.controller.cron, ...synced }));
    }
  } catch (e) {
    console.warn(
      JSON.stringify({
        event: "connector-sync",
        cron: ctx.controller.cron,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runCapiDispatchTask(ctx: PeriodicCronContext): Promise<void> {
  if (!ctx.env.DB) return;
  try {
    const capiSummaries = await runCapiAutoDispatch(ctx.env, { now: () => ctx.nowMs });
    if (capiSummaries.length > 0) {
      console.log(
        JSON.stringify({
          event: "capi-autodispatch",
          cron: ctx.controller.cron,
          at: new Date(ctx.nowMs).toISOString(),
          summaries: capiSummaries,
        }),
      );
    }
  } catch (e) {
    console.warn(
      JSON.stringify({
        event: "capi-autodispatch",
        cron: ctx.controller.cron,
        at: new Date(ctx.nowMs).toISOString(),
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runEntityCountsTask(ctx: PeriodicCronContext): Promise<void> {
  if (!ctx.env.DB) return;
  try {
    await ctx.deps.runWithTimeout(
      refreshEntityCountsSnapshot(ctx.env.DB, new Date(ctx.nowMs).toISOString()),
      ctx.defaultTimeoutMs,
      "entity-counts-snapshot",
    );
  } catch (e) {
    console.warn(
      JSON.stringify({
        event: "entity-counts-snapshot",
        cron: ctx.controller.cron,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runAlarmTask(ctx: PeriodicCronContext): Promise<void> {
  try {
    if (!(await ctx.deps.queueHasLiveWork(ctx.env.DB, "SELECT 1 FROM alarm_rules WHERE enabled = 1 LIMIT 1"))) return;
    const runtime = createAlarmRuntime({
      db: ctx.env.DB,
      kv: ctx.env.DOMAIN_CONFIG_CACHE,
      listRules: () => listEnabledAlarmRules(ctx.env.DB),
      feishuWebhook: ctx.env.FEISHU_WEBHOOK_URL ?? null,
      now: () => ctx.nowMs,
      cost: (scope) =>
        loadClickCost(
          ctx.env.ANALYTICS_SQL,
          clickAeDataset(ctx.env.ENVIRONMENT),
          new Date(ctx.nowMs - 86_400_000).toISOString(),
          new Date(ctx.nowMs).toISOString(),
          scope,
        ),
    });
    const fired = await runAlarmEvaluation(runtime, ctx.nowMs);
    if (!fired.length) return;
    await batchInsertAdminLogs(
      ctx.env.DB,
      fired.map((f) => ({
        category: "alarm",
        entityType: "alarm_rule",
        entityId: f.ruleId,
        action: "rule_fired",
        metadata: JSON.stringify({
          metric: f.metric,
          message: f.message,
          scopeType: f.scopeType,
          scopeId: f.scopeId,
          targetLabel: f.targetLabel,
        }),
      })),
    );
    console.log(
      JSON.stringify({
        event: "alarm",
        cron: ctx.controller.cron,
        fired: fired.map((f) => `${f.ruleId}:${f.scopeType ?? "account"}:${f.scopeId ?? "account"}`),
      }),
    );
  } catch (e) {
    console.log(
      JSON.stringify({
        event: "alarm",
        cron: ctx.controller.cron,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runPlacementStopLossTask(ctx: PeriodicCronContext): Promise<void> {
  const hasPlacements = await ctx.deps.queueHasLiveWork(
    ctx.env.DB,
    "SELECT 1 FROM placement_stats WHERE status <> 'blocked' LIMIT 1",
  );
  if (!hasPlacements) return;
  try {
    const stopLoss = await ctx.deps.runWithTimeout(
      runPlacementStopLossCron(ctx.env, ctx.nowMs),
      cronTaskTimeoutMs(ctx.env),
      "placement-stop-loss",
    );
    console.log(JSON.stringify({ event: "placement-stop-loss", cron: ctx.controller.cron, ...stopLoss }));
    await ctx.deps.runWithTimeout(
      prunePlacementTelemetryDedup(ctx.env.DB, 7 * 86_400_000, ctx.nowMs),
      cronTaskTimeoutMs(ctx.env),
      "placement-dedup-prune",
    );
  } catch (e) {
    console.warn(JSON.stringify({ event: "placement-stop-loss", error: e instanceof Error ? e.message : String(e) }));
  }
}

/**
 * Executes all due periodic Cron tasks (every 5m, 15m, and daily UTC 04:15) in a single parallel wave.
 */
export async function runPeriodicCronTasks(ctx: PeriodicCronContext): Promise<void> {
  const tasks: Promise<void>[] = [];
  if (ctx.fiveMinuteSlot) {
    if (ctx.repairDue) tasks.push(runRepairTask(ctx));
    tasks.push(
      runPrewarmTask(ctx),
      runIpDbTask(ctx),
      runConnectorSyncTask(ctx),
      runCapiDispatchTask(ctx),
      runEntityCountsTask(ctx),
    );
  }
  if (isReconciliationDue(ctx.nowMs)) {
    tasks.push(runReconciliationTask(ctx), runCapacityReconcileTask(ctx), runRetentionDryRunTask(ctx));
  }
  if (ctx.utcMin % 5 === 0) tasks.push(runAlarmTask(ctx));
  if (ctx.utcMin % 15 === 0) tasks.push(runPlacementStopLossTask(ctx));
  if (tasks.length > 0) await Promise.allSettled(tasks);
}
