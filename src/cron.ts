// cron.ts —— Workers Cron 入口：每小时 AE 点击汇总进 D1 + Domains 健康探测（#50）。
// 调度：wrangler.jsonc `triggers.crons`（UTC）。Cron 在整点后触发，汇总「最近 N 个完整小时」，
// 重算前几小时以吸收 AE 迟到数据（UPSERT 幂等，不会重复计数）。见 docs/m5-rollup-plan.md。
import type { Env } from "./types";
import { executeBatch, prepareStmt, queryOne } from "./infra/db";
import {
  DEFAULT_CRON_TASK_TIMEOUT_MS,
  DEFAULT_ROLLUP_LOOKBACK_HOURS,
  backfillConversionIntervalMinutes,
  clickRawContextMode,
} from "./lib/env-tuning";
import { loadRuntimeSettings } from "./lib/runtime-settings";
import { configuredCapiSecretEnv } from "./lib/postback-outbox-capi";
import { drainPostbackOutbox } from "./lib/postback-outbox";
import { createAeMacroContextResolver } from "./lib/click-macro-context-ae";
import { batchInsertAdminLogs, postbackResultsToLogs } from "./lib/admin-logs";
import { runDueMonitoringTasks } from "./lib/monitoring";
import { drainFlowRuntimePublications } from "./lib/flow-runtime-mutation";
import { drainConversionContexts } from "./lib/conversion-context";
import { backfillConversionDimensions } from "./lib/conversion-dimensions-backfill";
import { runPeriodicCronTasks } from "./cron/five-minute-tasks";
import { runHourlyCronTasks } from "./cron/hourly-tasks";

/** 每次重算的完整小时数：当前小时不计；越大越能吸收迟到数据，但 AE 查询/ D1 写也越多。 */
export const ROLLUP_LOOKBACK_HOURS = DEFAULT_ROLLUP_LOOKBACK_HOURS;

/** #975 单子任务超时隔离上限（ms），防止任一慢任务拖垮整条 Cron 链路。 */
export const CRON_TASK_TIMEOUT_MS = DEFAULT_CRON_TASK_TIMEOUT_MS;

export async function runWithTimeout<T>(
  task: Promise<T> | ((signal: AbortSignal) => Promise<T>),
  timeoutMs = CRON_TASK_TIMEOUT_MS,
  label = "cron-task",
): Promise<T> {
  const controller = new AbortController();
  const promise = typeof task === "function" ? task(controller.signal) : task;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`${label} timed out after ${timeoutMs}ms`);
          controller.abort(err);
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 轻量索引探测（#753-C3）：表中是否存在命中 WHERE 的行（LIMIT 1，命中即停，不读全表）。
 *  空表 / 无匹配 → false。DB 缺失或探测失败 → 返回 true（fail-open，仍执行主任务，保持既有语义）。
 *  仅供 cron 低频/队列任务做「空队列直接跳过」的前置门控，避免空队列时的全表遍历。 */
export async function queueHasLiveWork(
  db: D1Database | undefined,
  sql: string,
  ...params: (string | number | null)[]
): Promise<boolean> {
  if (!db || typeof (db as { prepare?: unknown }).prepare !== "function") return true;
  try {
    const row = await queryOne(db, sql, params);
    return row != null;
  } catch {
    return true; // 探测不可用 → 不跳过（fail-open），保证既有任务语义不变。
  }
}

/**
 * 批量轻量索引探测：用单次 `db.batch()` 合并多个只读 `LIMIT 1` 探针，把 Cron 顶部的多次串行 D1 往返
 * 压成 1 次；当测试替身未实现 `batch` 时并行回退到 `queueHasLiveWork`；`batch` 异常时 fail-open 返回全 `true`。
 */
export async function batchQueueHasLiveWork(db: D1Database | undefined, sqls: readonly string[]): Promise<boolean[]> {
  if (sqls.length === 0) return [];
  if (!db || typeof (db as { prepare?: unknown }).prepare !== "function") return sqls.map(() => true);
  if (typeof (db as { batch?: unknown }).batch === "function") {
    try {
      const results = await executeBatch(
        db,
        sqls.map((sql) => prepareStmt(db, sql)),
      );
      return sqls.map((_, i) => {
        const entry = results[i] as { results?: unknown[] } | undefined;
        return Array.isArray(entry?.results) ? entry.results.length > 0 : true;
      });
    } catch {
      return sqls.map(() => true);
    }
  }
  return Promise.all(sqls.map((sql) => queueHasLiveWork(db, sql)));
}

async function runConversionContextWave(env: Env): Promise<void> {
  if (!env.CLICK_CONTEXT_DO || clickRawContextMode(env) === "off") return;
  try {
    const contexts = await drainConversionContexts(env);
    if (contexts.attempted) console.log({ event: "conversion-context", ...contexts });
  } catch {
    console.warn({ event: "conversion-context", error: "resolution-unavailable" });
  }
}

async function runPostbackOutboxWave(
  controller: ScheduledController,
  env: Env,
  nowMs: number,
  s2sRetryBaseSeconds: number | undefined,
): Promise<void> {
  try {
    const capiEnv = configuredCapiSecretEnv(env);
    const outbox = await drainPostbackOutbox(env.DB, {
      macroContextFallback: createAeMacroContextResolver(env),
      ...(capiEnv ? { capiEnv } : {}),
      ...(typeof s2sRetryBaseSeconds === "number" ? { baseRetryDelayMs: s2sRetryBaseSeconds * 1000 } : {}),
    });
    if (outbox.attempted > 0) {
      const logs = postbackResultsToLogs(outbox.results);
      if (logs.length > 0) await batchInsertAdminLogs(env.DB, logs);
      console.log(
        JSON.stringify({
          event: "postback-outbox",
          cron: controller.cron,
          at: new Date(nowMs).toISOString(),
          attempted: outbox.attempted,
          delivered: outbox.delivered,
          failed: outbox.failed,
          deferred: outbox.deferred,
        }),
      );
    }
  } catch (error) {
    console.log(
      JSON.stringify({
        event: "postback-outbox",
        cron: controller.cron,
        at: new Date(nowMs).toISOString(),
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

async function runRuntimeDependentWaves(
  controller: ScheduledController,
  env: Env,
  nowMs: number,
  utcMin: number,
  hasRealDb: boolean,
  hasPostbackOutbox: boolean,
): Promise<void> {
  let runtimeSystem: Awaited<ReturnType<typeof loadRuntimeSettings>>["system"] | undefined;
  if (env.DOMAIN_CONFIG_CACHE) {
    try {
      runtimeSystem = (await loadRuntimeSettings(env)).system;
    } catch {
      /* fail-open to env-tuning defaults */
    }
  }
  const subTasks: Promise<void>[] = [];
  const backfillIntervalMin = backfillConversionIntervalMinutes(env, runtimeSystem?.backfillIntervalMinutes);
  const backfillDue = backfillIntervalMin > 0 && (!hasRealDb || utcMin % backfillIntervalMin === 0);
  if (backfillDue && env.DB && env.ANALYTICS_SQL) {
    subTasks.push(
      (async () => {
        try {
          const backfill = await backfillConversionDimensions(env, { limit: 20 });
          if (backfill.attempted)
            console.log(
              JSON.stringify({ event: "conversion-dimensions-backfill", cron: controller.cron, ...backfill }),
            );
        } catch (error) {
          console.warn({ event: "conversion-dimensions-backfill", error: String(error) });
        }
      })(),
    );
  }
  if (hasPostbackOutbox) {
    subTasks.push(runPostbackOutboxWave(controller, env, nowMs, runtimeSystem?.s2sRetryBaseSeconds));
  }
  if (subTasks.length > 0) await Promise.allSettled(subTasks);
}

async function runMonitoringWave(controller: ScheduledController, env: Env, nowMs: number): Promise<void> {
  try {
    const monitoring = await runDueMonitoringTasks(env, { now: nowMs });
    if (monitoring.attempted > 0) {
      console.log(JSON.stringify({ event: "flow-monitoring", cron: controller.cron, attempted: monitoring.attempted }));
    }
  } catch {
    console.log(JSON.stringify({ event: "flow-monitoring", cron: controller.cron, error: "monitoring-unavailable" }));
  }
}

async function runPublicationWave(controller: ScheduledController, env: Env): Promise<void> {
  try {
    const publication = await drainFlowRuntimePublications(env);
    if (publication.attempted > 0) {
      console.log(JSON.stringify({ event: "flow-runtime-publication", cron: controller.cron, ...publication }));
    }
  } catch {
    console.log(
      JSON.stringify({ event: "flow-runtime-publication", cron: controller.cron, error: "publication-unavailable" }),
    );
  }
}

export async function scheduled(controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
  const nowMs = controller.scheduledTime || Date.now();
  const utcMin = new Date(nowMs).getUTCMinutes();
  const hasRealDb = Boolean(env.DB && typeof (env.DB as { prepare?: unknown }).prepare === "function");
  // #753-C3：队列类任务前置轻量索引探测——1 次 db.batch 合并 5 个 LIMIT 1 探针，空队列直接跳过主查询。
  const [hasConversionJobs, hasPostbackOutbox, hasMonitoringTasks, hasPendingMutations, hasPendingPublications] =
    await batchQueueHasLiveWork(env.DB, [
      "SELECT 1 FROM conversion_context_jobs WHERE state = 'pending' LIMIT 1",
      "SELECT 1 FROM postback_outbox WHERE state IN ('pending','in_flight') LIMIT 1",
      "SELECT 1 FROM monitoring_tasks WHERE state = 'active' LIMIT 1",
      "SELECT 1 FROM flow_runtime_mutations WHERE publication_state = 'pending' LIMIT 1",
      "SELECT 1 FROM flow_campaign_publications WHERE generation <> published_generation LIMIT 1",
    ]);

  const fiveMinuteSlot = !hasRealDb || utcMin % 5 === 0;
  const repairDue = !hasRealDb || utcMin === 0 || hasPendingMutations || hasPendingPublications;
  const waves: Promise<void>[] = [];

  if (hasConversionJobs) waves.push(runConversionContextWave(env));
  if (hasPostbackOutbox || (env.DB && env.ANALYTICS_SQL)) {
    waves.push(runRuntimeDependentWaves(controller, env, nowMs, utcMin, hasRealDb, hasPostbackOutbox));
  }
  if (hasMonitoringTasks) waves.push(runMonitoringWave(controller, env, nowMs));
  if (hasPendingMutations || hasPendingPublications) waves.push(runPublicationWave(controller, env));

  // #682 E2 + PERF-TAIL-1：将所有互不依赖的队列/周期/小时任务合并为单波次 Promise.allSettled，
  // 消除顶层串行 await 屏障，将 Cron 墙钟 P99 从 sum(T_i) 压降至 max(T_i)。
  waves.push(
    runPeriodicCronTasks({
      controller,
      env,
      nowMs,
      utcMin,
      fiveMinuteSlot,
      repairDue,
      defaultTimeoutMs: CRON_TASK_TIMEOUT_MS,
      deps: { runWithTimeout, queueHasLiveWork },
    }),
  );

  // 仅在 */5 Cron 的 UTC 05 分槽触发小时级任务（#1746 C1-9：已移除旧 UTC 07 分测试兼容分支）。
  if (utcMin === 5) {
    waves.push(runHourlyCronTasks(controller, env, nowMs, { runWithTimeout, queueHasLiveWork }));
  }

  await Promise.allSettled(waves);
}
