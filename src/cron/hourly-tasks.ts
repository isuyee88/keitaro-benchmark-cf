/**
 * @module cron/hourly-tasks
 * @description Parallel hourly Cron task runners (UTC minute 05/07).
 * Running independent I/O-bound tasks concurrently via `Promise.allSettled` reduces
 * low-traffic hourly Cron wallTime P99 from sum(T_i) (~15-35s) to max(T_i) (~2-5s).
 */
import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { failedRollupHours, mergeRollupHours, recentCompleteHours, runRollup } from "../lib/rollup";
import { computeRollupFreshness } from "../routes/admin-rollup";
import { cronTaskTimeoutMs, rollupFreshnessSloHours, rollupLookbackHours } from "../lib/env-tuning";
import { runDomainChecks } from "../lib/domain-check";
import { batchInsertAdminLogs } from "../lib/admin-logs";
import { runFlowClickLedger } from "../lib/flow-click-ledger-schedule";
import { syncCfRumVitals } from "../lib/cf-rum-sync";
import { checkRecentHourlyConversionAnomalies, recordNetworkAnomalyPauses } from "../lib/postback-anomaly";
import { runDueNetworkOfferSyncs } from "./network-offer-sync";
import { runScheduledOfferDeadLinkProbes } from "./offer-dead-link-probe";

export interface HourlyCronDeps {
  runWithTimeout: <T>(
    task: Promise<T> | ((signal: AbortSignal) => Promise<T>),
    timeoutMs?: number,
    label?: string,
  ) => Promise<T>;
  queueHasLiveWork: (
    db: D1Database | undefined,
    sql: string,
    ...params: (string | number | null)[]
  ) => Promise<boolean>;
}

async function runFlowLedgerTask(
  controller: ScheduledController,
  env: Env,
  nowMs: number,
  deps: HourlyCronDeps,
): Promise<void> {
  try {
    const ledger = await deps.runWithTimeout(
      runFlowClickLedger(env, { nowMs }),
      cronTaskTimeoutMs(env),
      "flow-click-ledger",
    );
    console.log(JSON.stringify({ event: "flow-click-ledger", cron: controller.cron, ...ledger }));
  } catch (e) {
    console.error(
      JSON.stringify({
        event: "flow-click-ledger-failed",
        cron: controller.cron,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function checkRollupFreshnessSlo(controller: ScheduledController, env: Env, nowMs: number): Promise<void> {
  try {
    const latestOk = await queryOne<{ hour_utc: string; updated_at: string }>(
      env.DB,
      "SELECT hour_utc, updated_at FROM rollup_runs WHERE ok = 1 ORDER BY hour_utc DESC LIMIT 1",
    );
    const freshness = computeRollupFreshness(latestOk, rollupFreshnessSloHours(env), nowMs);
    if (freshness.status !== "stale") return;
    console.warn(JSON.stringify({ event: "rollup-freshness-slo-breach", cron: controller.cron, ...freshness }));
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
  } catch {
    /* SLO 观测失败不阻断后续任务 */
  }
}

async function runRollupTask(
  controller: ScheduledController,
  env: Env,
  nowMs: number,
  deps: HourlyCronDeps,
): Promise<void> {
  try {
    const sinceISO = new Date(nowMs - 7 * 86_400_000).toISOString();
    const hasFailedHours = await deps.queueHasLiveWork(
      env.DB,
      "SELECT 1 FROM rollup_runs WHERE ok = 0 AND hour_utc >= ? LIMIT 1",
      sinceISO,
    );
    const failedHours = hasFailedHours ? await failedRollupHours(env.DB, { limit: 6, sinceISO }).catch(() => []) : [];
    const hours = mergeRollupHours(recentCompleteHours(nowMs, rollupLookbackHours(env)), failedHours);
    const results = await deps.runWithTimeout(
      (signal) => runRollup(env, hours, { signal }),
      cronTaskTimeoutMs(env),
      "rollup",
    );
    const failed = results.filter((r) => !r.ok);
    await checkRollupFreshnessSlo(controller, env, nowMs);
    console.log(
      JSON.stringify({
        event: "rollup",
        cron: controller.cron,
        at: new Date(nowMs).toISOString(),
        hours,
        rows: results.reduce((n, r) => n + r.rows, 0),
        failed: failed.length,
        results,
      }),
    );
  } catch (e) {
    console.error(
      JSON.stringify({
        event: "rollup-failed",
        cron: controller.cron,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runDomainCheckTask(
  controller: ScheduledController,
  env: Env,
  nowMs: number,
  deps: HourlyCronDeps,
): Promise<void> {
  try {
    const checks = await deps.runWithTimeout(runDomainChecks(env), cronTaskTimeoutMs(env), "domain-check");
    console.log(
      JSON.stringify({
        event: "domain-check",
        cron: controller.cron,
        at: new Date(nowMs).toISOString(),
        total: checks.total,
        failed: checks.failed,
        results: checks.results,
      }),
    );
  } catch (e) {
    console.log(
      JSON.stringify({
        event: "domain-check",
        cron: controller.cron,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runNetworkSyncTask(controller: ScheduledController, env: Env, deps: HourlyCronDeps): Promise<void> {
  const hasNetworks = await deps.queueHasLiveWork(
    env.DB,
    "SELECT 1 FROM networks WHERE sync_enabled = 1 AND archived_at IS NULL LIMIT 1",
  );
  if (!hasNetworks) return;
  try {
    const netSync = await deps.runWithTimeout(
      runDueNetworkOfferSyncs(env),
      cronTaskTimeoutMs(env),
      "network-offer-sync",
    );
    if (netSync.attempted > 0) {
      console.log(JSON.stringify({ event: "network-offer-sync", cron: controller.cron, ...netSync }));
    }
  } catch (e) {
    console.warn(JSON.stringify({ event: "network-offer-sync", error: e instanceof Error ? e.message : String(e) }));
  }
}

async function runCfRumTask(
  controller: ScheduledController,
  env: Env,
  nowMs: number,
  deps: HourlyCronDeps,
): Promise<void> {
  try {
    const rumHours = recentCompleteHours(nowMs, rollupLookbackHours(env));
    const rum = await deps.runWithTimeout(syncCfRumVitals(env, rumHours), cronTaskTimeoutMs(env), "cf-rum-sync");
    console.log(
      JSON.stringify({
        event: "cf-rum-sync",
        cron: controller.cron,
        at: new Date(nowMs).toISOString(),
        hours: rumHours,
        ...rum,
      }),
    );
  } catch (e) {
    console.warn(
      JSON.stringify({
        event: "cf-rum-sync",
        cron: controller.cron,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runPostbackAnomalyCheckTask(
  controller: ScheduledController,
  env: Env,
  nowMs: number,
  deps: HourlyCronDeps,
): Promise<void> {
  try {
    const anomalies = await deps.runWithTimeout(
      checkRecentHourlyConversionAnomalies(env.DB, nowMs),
      cronTaskTimeoutMs(env),
      "postback-anomaly",
    );
    if (anomalies.length === 0) return;
    await recordNetworkAnomalyPauses(env.DB, anomalies, nowMs);
    console.warn(
      JSON.stringify({
        event: "postback-anomaly-spike",
        cron: controller.cron,
        count: anomalies.length,
        anomalies,
      }),
    );
    await batchInsertAdminLogs(
      env.DB,
      anomalies.map((item) => ({
        category: "postback",
        entityType: "network",
        entityId: item.networkId ?? "unassigned",
        action: "hourly_anomaly_spike",
        status: 429,
        error: `Hourly anomaly (${item.reasons.join(",")}): currency=${item.currency}, count=${item.conversionCount}, rev=${item.revenueAmount}, refund=${item.refundAmount}`,
        metadata: JSON.stringify(item),
      })),
    );
  } catch (e) {
    console.warn(
      JSON.stringify({
        event: "postback-anomaly-failed",
        cron: controller.cron,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

async function runOfferDeadLinkProbeTask(
  controller: ScheduledController,
  env: Env,
  nowMs: number,
  deps: HourlyCronDeps,
): Promise<void> {
  try {
    const summary = await deps.runWithTimeout(
      runScheduledOfferDeadLinkProbes(env, { now: () => new Date(nowMs) }),
      cronTaskTimeoutMs(env),
      "offer-dead-link-probe",
    );
    if (summary.probed > 0) {
      console.log(JSON.stringify({ event: "offer-dead-link-probe", cron: controller.cron, ...summary }));
    }
  } catch (e) {
    console.warn(
      JSON.stringify({
        event: "offer-dead-link-probe-failed",
        cron: controller.cron,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

/**
 * Runs all independent hourly Cron jobs concurrently with per-task timeout and error isolation.
 */
export async function runHourlyCronTasks(
  controller: ScheduledController,
  env: Env,
  nowMs: number,
  deps: HourlyCronDeps,
): Promise<void> {
  await Promise.allSettled([
    runFlowLedgerTask(controller, env, nowMs, deps),
    runRollupTask(controller, env, nowMs, deps),
    runDomainCheckTask(controller, env, nowMs, deps),
    runNetworkSyncTask(controller, env, deps),
    runOfferDeadLinkProbeTask(controller, env, nowMs, deps),
    runCfRumTask(controller, env, nowMs, deps),
    runPostbackAnomalyCheckTask(controller, env, nowMs, deps),
  ]);
}
