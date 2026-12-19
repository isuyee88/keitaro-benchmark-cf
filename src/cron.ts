// cron.ts —— Workers Cron 入口：每小时 AE 点击汇总进 D1 + Domains 健康探测（#50）。
// 调度：wrangler.jsonc `triggers.crons`（UTC）。Cron 在整点后触发，汇总「最近 N 个完整小时」，
// 重算前几小时以吸收 AE 迟到数据（UPSERT 幂等，不会重复计数）。见 docs/m5-rollup-plan.md。
import type { Env } from "./types";
import { executeBatch, prepareStmt, queryOne } from "./infra/db";
import { failedRollupHours, mergeRollupHours, recentCompleteHours, runRollup } from "./lib/rollup";
import { computeRollupFreshness } from "./routes/admin-rollup";
import {
  backfillConversionIntervalMinutes,
  cronTaskTimeoutMs,
  rollupFreshnessSloHours,
  rollupLookbackHours,
} from "./lib/env-tuning";
import { runDomainChecks } from "./lib/domain-check";
import { drainPostbackOutbox } from "./lib/postback-outbox";
import { createAeMacroContextResolver } from "./lib/click-macro-context-ae";
import { batchInsertAdminLogs, postbackResultsToLogs } from "./lib/admin-logs";
import { runDueMonitoringTasks } from "./lib/monitoring";
import { drainFlowRuntimePublications } from "./lib/flow-runtime-mutation";
import { runFlowClickLedger } from "./lib/flow-click-ledger-schedule";
import { repairRuntimeSnapshots } from "./lib/runtime-snapshot-repair";
import { drainConversionContexts } from "./lib/conversion-context";
import { backfillConversionDimensions } from "./lib/conversion-dimensions-backfill";
import { isReconciliationDue, reconciliationToLogs, runDailyReconciliation } from "./lib/reconciliation";
import { reconcileCapacityCounters } from "./lib/offer-capacity-count-reconcile";
import { auditRetentionDryRun } from "./lib/retention";
import { runPlacementStopLossCron } from "./lib/placement-stop-loss";
import { prunePlacementTelemetryDedup } from "./lib/placement-telemetry";
import { runIpDbUpdatesDue } from "./lib/ip-dbs";
import { runDueConnectorSyncs } from "./lib/connector-scheduler";
import { prewarmActiveCampaignConfigs } from "./lib/live-config-prewarm";
import { refreshEntityCountsSnapshot } from "./lib/admin-counts-snapshot";
import { createAlarmRuntime } from "./lib/alarm-runtime";
import { runAlarmEvaluation } from "./lib/alarm-cron";
import { listEnabledAlarmRules } from "./lib/alarm-rules-store";
import { loadClickCost } from "./lib/alarm-metrics";
import { clickAeDataset } from "./lib/ae-dataset";
import { runCapiAutoDispatch } from "./lib/capi";
import { syncCfRumVitals } from "./lib/cf-rum-sync";
import { runDueNetworkOfferSyncs } from "./cron/network-offer-sync";

/** 每次重算的完整小时数：当前小时不计；越大越能吸收迟到数据，但 AE 查询/ D1 写也越多。 */
export const ROLLUP_LOOKBACK_HOURS = 3;

/** #975 单子任务超时隔离上限（ms），防止任一慢任务拖垮整条 Cron 链路。 */
export const CRON_TASK_TIMEOUT_MS = 20_000;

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
  if (hasConversionJobs) {
    try {
      const contexts = await drainConversionContexts(env);
      if (contexts.attempted) console.log({ event: "conversion-context", ...contexts });
    } catch {
      console.warn({ event: "conversion-context", error: "resolution-unavailable" });
    }
  }
  // 转化维度 AE 兜底回填：按 BACKFILL_CONVERSION_INTERVAL_MIN 门控（默认 5 分钟槽，0=关闭，1=每次执行）。
  const backfillIntervalMin = backfillConversionIntervalMinutes(env);
  const backfillDue = backfillIntervalMin > 0 && (!hasRealDb || utcMin % backfillIntervalMin === 0);
  if (backfillDue && env.DB && env.ANALYTICS_SQL) {
    try {
      const backfill = await backfillConversionDimensions(env, { limit: 20 });
      if (backfill.attempted)
        console.log(JSON.stringify({ event: "conversion-dimensions-backfill", cron: controller.cron, ...backfill }));
    } catch (error) {
      console.warn({ event: "conversion-dimensions-backfill", error: String(error) });
    }
  }
  if (hasPostbackOutbox) {
    try {
      const outbox = await drainPostbackOutbox(env.DB, {
        macroContextFallback: createAeMacroContextResolver(env),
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

  const fiveMinuteSlot = !hasRealDb || utcMin % 5 === 0;

  if (hasMonitoringTasks) {
    try {
      const monitoring = await runDueMonitoringTasks(env, { now: nowMs });
      if (monitoring.attempted > 0) {
        console.log(
          JSON.stringify({ event: "flow-monitoring", cron: controller.cron, attempted: monitoring.attempted }),
        );
      }
    } catch {
      console.log(JSON.stringify({ event: "flow-monitoring", cron: controller.cron, error: "monitoring-unavailable" }));
    }
  }

  if (hasPendingMutations || hasPendingPublications) {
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

  // #682 E2 + 稳态写降噪：
  // - live-config 预热保持每 5 分钟检查（事件驱动 skipIfKvPresent，稳态 0 KV 写）。
  // - runtime-snapshot-repair 仅在整点（utcMin === 0）做兜底巡检，或在存在 pending 变更/发布时立即收敛，
  //   避免稳态每 5 分钟空扫并无条件回写 runtime:repair:v1:* 游标（288 次/天 → 24 次/天，-91.7%）。
  const repairDue = !hasRealDb || utcMin === 0 || hasPendingMutations || hasPendingPublications;
  if (fiveMinuteSlot) {
    await Promise.allSettled([
      ...(repairDue
        ? [
            (async () => {
              try {
                const repair = await repairRuntimeSnapshots(env, { limit: 10 });
                if (repair.failed > 0) {
                  console.warn(JSON.stringify({ event: "runtime-snapshot-repair", cron: controller.cron, ...repair }));
                } else if (repair.repaired > 0) {
                  console.log(JSON.stringify({ event: "runtime-snapshot-repair", cron: controller.cron, ...repair }));
                }
              } catch {
                console.warn(
                  JSON.stringify({
                    event: "runtime-snapshot-repair",
                    cron: controller.cron,
                    error: "snapshot-repair-unavailable",
                  }),
                );
              }
            })(),
          ]
        : []),
      // #perf-P0-B：预热 active Campaign 的 live-config 到 KV + Cache API + L1 快照，
      // 消除真实点击回源 D1 的冷击尾部（实测 cfgSrc=d1 的 workerMs p50=1076ms / p95=2152ms）。
      // 开关 CONFIG_PREWARM_ENABLED=off 可停；单个 Campaign 失败只计数，不阻断后续任务。
      (async () => {
        try {
          const prewarmed = await runWithTimeout(
            prewarmActiveCampaignConfigs(env),
            cronTaskTimeoutMs(env),
            "live-config-prewarm",
          );
          if (prewarmed.attempted > 0) {
            console.log(JSON.stringify({ event: "live-config-prewarm", cron: controller.cron, ...prewarmed }));
          }
        } catch (e) {
          console.warn(
            JSON.stringify({
              event: "live-config-prewarm",
              cron: controller.cron,
              error: e instanceof Error ? e.message : String(e),
            }),
          );
        }
      })(),
    ]);
  }

  // A2（task-13）每日完整性对账：UTC 04:15 跑一次（真实 */5 槽；旧 04:17 永不触发，#1185），只读查询（conversions/outbox/AE vs rollup），
  // 结果落 admin_logs（category=cron, action=reconciliation）+ 结构化日志。对账失败不阻断后续任务，
  // 也不写任何业务数据——告警消费方是运维（admin Logs 页 + Workers Logs 检索 event=reconciliation）。
  const reconciliationDue = isReconciliationDue(nowMs);
  if (reconciliationDue) {
    try {
      const report = await runDailyReconciliation(env, { nowMs });
      console.log(
        JSON.stringify({
          event: "reconciliation",
          cron: controller.cron,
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
      await batchInsertAdminLogs(env.DB, reconciliationToLogs(report));
    } catch (e) {
      console.log(
        JSON.stringify({
          event: "reconciliation",
          cron: controller.cron,
          at: new Date(nowMs).toISOString(),
          error: e instanceof Error ? e.message : String(e),
        }),
      );
    }
  }

  // #379 容量计数对账：每日同一 UTC 04:15 槽，重算并自愈物化容量计数器（漂移安全网）。
  // 写路径已与转化同批次原子累加，此处兜底漏写/状态翻转/回溯修改。失败只记日志，不阻断后续任务。
  if (reconciliationDue) {
    try {
      const counter = await reconcileCapacityCounters(env.DB, { nowMs });
      console.log(JSON.stringify({ event: "capacity-counter-reconcile", cron: controller.cron, ...counter }));
    } catch (e) {
      console.log(
        JSON.stringify({
          event: "capacity-counter-reconcile",
          cron: controller.cron,
          at: new Date(nowMs).toISOString(),
          error: e instanceof Error ? e.message : String(e),
        }),
      );
    }

    // D11/D5 保留期只读 dry-run 审计：每日同一 UTC 04:15 槽统计高增长表过期行数（绝不自动 DELETE）。
    // 物理清理只走管理员显式触发的 POST /api/admin/maintenance/retention/purge（默认 off；见 retention.ts），
    // 本 cron 槽只读、即使 RETENTION_PURGE_MODE=apply 也不得自动删除。
    try {
      const retention = await auditRetentionDryRun(env.DB, { nowMs });
      const summary = {
        checkedAt: retention.checkedAt,
        totalExpired: retention.totalExpired,
        tables: retention.tables.map((t) => ({
          table: t.table,
          retentionDays: t.retentionDays,
          expiredCount: t.expiredCount,
        })),
      };
      console.log(JSON.stringify({ event: "retention-dry-run", cron: controller.cron, ...summary }));
      await batchInsertAdminLogs(env.DB, [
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
          cron: controller.cron,
          at: new Date(nowMs).toISOString(),
          error: e instanceof Error ? e.message : String(e),
        }),
      );
    }
  }

  // #682 E2：IP 库更新 / 流量源同步 / CAPI 自动投递 / 实体计数快照均降频至每 5 分钟且互不依赖，
  // 通过 Promise.allSettled 并行执行，避免多路 D1/KV/外部 I/O 串行累加拖慢 */5 Cron wall time。
  if (fiveMinuteSlot) {
    await Promise.allSettled([
      (async () => {
        try {
          const ipdb = await runIpDbUpdatesDue(env, nowMs);
          if (ipdb?.length) console.log(JSON.stringify({ event: "ipdb-update", cron: controller.cron, results: ipdb }));
        } catch (e) {
          console.log(
            JSON.stringify({
              event: "ipdb-update",
              cron: controller.cron,
              error: e instanceof Error ? e.message : String(e),
            }),
          );
        }
      })(),
      // 流量源成本 & 联盟 Offer 定时自动同步：前置 1 行索引探活，未开启定时同步时 0 KV / 0 外部调用。
      (async () => {
        if (
          !(await queueHasLiveWork(
            env.DB,
            "SELECT 1 FROM sync_jobs WHERE enabled = 1 AND kind IN ('source_cost', 'network_offers') LIMIT 1",
          ))
        )
          return;
        try {
          const synced = await runWithTimeout(runDueConnectorSyncs(env, nowMs), CRON_TASK_TIMEOUT_MS, "connector-sync");
          if (synced.attempted > 0) {
            console.log(JSON.stringify({ event: "connector-sync", cron: controller.cron, ...synced }));
          }
        } catch (e) {
          console.warn(
            JSON.stringify({
              event: "connector-sync",
              cron: controller.cron,
              error: e instanceof Error ? e.message : String(e),
            }),
          );
        }
      })(),
      // #1188 F8-P1：CAPI 转化自动投递（每 5 分钟）。
      (async () => {
        if (!env.DB) return;
        try {
          const capiSummaries = await runCapiAutoDispatch(env, { now: () => nowMs });
          if (capiSummaries.length > 0) {
            console.log(
              JSON.stringify({
                event: "capi-autodispatch",
                cron: controller.cron,
                at: new Date(nowMs).toISOString(),
                summaries: capiSummaries,
              }),
            );
          }
        } catch (e) {
          console.warn(
            JSON.stringify({
              event: "capi-autodispatch",
              cron: controller.cron,
              at: new Date(nowMs).toISOString(),
              error: e instanceof Error ? e.message : String(e),
            }),
          );
        }
      })(),
      // #974(S1) 每 5 分钟刷新一次管理端实体计数快照（app_meta），避免 /api/admin/system/status 每次请求跑 7×COUNT(*)。
      (async () => {
        if (!env.DB) return;
        try {
          await runWithTimeout(
            refreshEntityCountsSnapshot(env.DB, new Date(nowMs).toISOString()),
            CRON_TASK_TIMEOUT_MS,
            "entity-counts-snapshot",
          );
        } catch (e) {
          console.warn(
            JSON.stringify({
              event: "entity-counts-snapshot",
              cron: controller.cron,
              error: e instanceof Error ? e.message : String(e),
            }),
          );
        }
      })(),
    ]);
  }

  // #1196 P1-y：每 5 分钟（utcMin % 5 === 0）评估指标告警，依赖 cooldown KV 防重复通知。
  // #953/#954 指标告警：读启用规则 + 指标 → 评估（含冷却）。有启用规则即评估并落 admin_logs（#929 scope-2，
  // 通知中心可读）；FEISHU_WEBHOOK_URL 配置后才外发飞书卡片；未配置或无启用规则不做事。
  if (utcMin % 5 === 0) {
    try {
      if (await queueHasLiveWork(env.DB, "SELECT 1 FROM alarm_rules WHERE enabled = 1 LIMIT 1")) {
        const runtime = createAlarmRuntime({
          db: env.DB,
          kv: env.DOMAIN_CONFIG_CACHE,
          listRules: () => listEnabledAlarmRules(env.DB),
          feishuWebhook: env.FEISHU_WEBHOOK_URL ?? null,
          now: () => nowMs,
          // #1185 D4 F4：成本按评估目标作用域过滤（campaign→AE index1；offer→AE blob2；account→全账户）。
          cost: (scope) =>
            loadClickCost(
              env.ANALYTICS_SQL,
              clickAeDataset(env.ENVIRONMENT),
              new Date(nowMs - 86_400_000).toISOString(),
              new Date(nowMs).toISOString(),
              scope,
            ),
        });
        const fired = await runAlarmEvaluation(runtime, nowMs);
        if (fired.length) {
          // 评估结果落 admin_logs（软指标；失败不阻断）。
          await batchInsertAdminLogs(
            env.DB,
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
              cron: controller.cron,
              fired: fired.map((f) => `${f.ruleId}:${f.scopeType ?? "account"}:${f.scopeId ?? "account"}`),
            }),
          );
        }
      }
    } catch (e) {
      console.log(
        JSON.stringify({
          event: "alarm",
          cron: controller.cron,
          error: e instanceof Error ? e.message : String(e),
        }),
      );
    }
  }

  // #1554 媒体位（Site ID）三层漏斗自动止损巡检：每 15 分钟执行一次，前置空表门卫避免无流量空扫。
  if (
    new Date(nowMs).getUTCMinutes() % 15 === 0 &&
    (await queueHasLiveWork(env.DB, "SELECT 1 FROM placement_stats WHERE status <> 'blocked' LIMIT 1"))
  ) {
    try {
      const stopLoss = await runWithTimeout(
        runPlacementStopLossCron(env, nowMs),
        cronTaskTimeoutMs(env),
        "placement-stop-loss",
      );
      console.log(JSON.stringify({ event: "placement-stop-loss", cron: controller.cron, ...stopLoss }));
      await runWithTimeout(
        prunePlacementTelemetryDedup(env.DB, 7 * 86_400_000, nowMs),
        cronTaskTimeoutMs(env),
        "placement-dedup-prune",
      );
    } catch (e) {
      console.warn(JSON.stringify({ event: "placement-stop-loss", error: e instanceof Error ? e.message : String(e) }));
    }
  }

  // #975 兼容 */5 Cron（UTC 05 分触发）与旧测试夹具（UTC 07 分触发）。
  if (utcMin !== 5 && utcMin !== 7) return;
  // #663 C1：小时任务逐个隔离——任一任务抛错只记结构化失败事件，不得跳过后续任务。
  try {
    const ledger = await runWithTimeout(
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
    const results = await runWithTimeout(
      (signal) => runRollup(env, hours, { signal }),
      cronTaskTimeoutMs(env),
      "rollup",
    );
    const failed = results.filter((r) => !r.ok);
    // #1034 Rollup 新鲜度 SLO 水位线检查：若最新成功小时滞后超过 ROLLUP_FRESHNESS_SLO_HOURS，记入 admin_logs 告警。
    try {
      const latestOk = await queryOne<{ hour_utc: string; updated_at: string }>(
        env.DB,
        "SELECT hour_utc, updated_at FROM rollup_runs WHERE ok = 1 ORDER BY hour_utc DESC LIMIT 1",
      );
      const freshness = computeRollupFreshness(latestOk, rollupFreshnessSloHours(env), nowMs);
      if (freshness.status === "stale") {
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
      }
    } catch {
      /* SLO 观测失败不阻断后续任务 */
    }
    // 结构化日志：Cron Events / Workers Logs 可直接检索 event=rollup。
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

  // #50 Domains 健康探测：同一落点串行执行（免费档 cron 唯一落点原则，不加第二条 crons）。
  // 探测失败不抛——域名不可达是待运营处置的数据，不是流水线故障；结果结构化落日志。
  try {
    const checks = await runWithTimeout(runDomainChecks(env), cronTaskTimeoutMs(env), "domain-check");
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

  // Phase 4: 联盟 Offer 自动同步（PartnerBoost / Impact），带熔断与飞书告警。
  if (await queueHasLiveWork(env.DB, "SELECT 1 FROM networks WHERE sync_enabled = 1 AND archived_at IS NULL LIMIT 1")) {
    try {
      const netSync = await runWithTimeout(runDueNetworkOfferSyncs(env), cronTaskTimeoutMs(env), "network-offer-sync");
      if (netSync.attempted > 0) {
        console.log(JSON.stringify({ event: "network-offer-sync", cron: controller.cron, ...netSync }));
      }
    } catch (e) {
      console.warn(JSON.stringify({ event: "network-offer-sync", error: e instanceof Error ? e.message : String(e) }));
    }
  }

  // Cloudflare Web Analytics (RUM) 小时同步：回看最近 N 个完整小时，隔离超时与失败。
  try {
    const rumHours = recentCompleteHours(nowMs, rollupLookbackHours(env));
    const rum = await runWithTimeout(syncCfRumVitals(env, rumHours), cronTaskTimeoutMs(env), "cf-rum-sync");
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
