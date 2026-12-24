import type { Env } from "../types";
import { executeSql, prepareStmt, queryOne } from "../infra/db";
import { flowCampaignLinkSql } from "./flow-visibility";
import { rollupFlowClickHour } from "./flow-click-ledger";
import { VALID_RECEIPT } from "./flow-click-ledger-store";
import {
  FLOW_CLICK_HOUR_MS,
  FLOW_CLICK_SOURCE_WINDOW_MS,
  flowClickDeadline,
  ledgerTime,
} from "./flow-click-ledger-query";

export const FLOW_LEDGER_CAMPAIGNS_PER_RUN = 2;
export const FLOW_LEDGER_HOURS_PER_CAMPAIGN = 6;
const FLOW_LEDGER_HOUR_CONCURRENCY = 4;
const RUN_DEADLINE_MS = 15_000;
// 调度游标存 D1 app_meta（#665 M1，原报表缓存 KV 命名空间）：D1 没有 KV 同键 1 次/秒限流（#627），
// 同轮多个 Campaign 可逐个推进游标，无需写入间隔；每轮至多 maxCampaigns 次单行 upsert。
const CURSOR_READ_SQL = "SELECT value FROM app_meta WHERE key=?";
const CURSOR_WRITE_SQL = `INSERT INTO app_meta(key,value,updated_at) VALUES(?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`;
interface CampaignBoundary {
  campaignId: string;
  createdAt: string;
}
interface ScheduleResult {
  campaigns: number;
  attempted: number;
  published: number;
  failed: number;
  code?: string;
}
type ScheduleEnv = Pick<Env, "DB" | "ANALYTICS_SQL" | "ENVIRONMENT">;

type Bounded = <T>(operation: () => Promise<T>) => Promise<T>;

interface ScheduleOptions {
  nowMs: number;
  maxCampaigns?: number;
  maxHoursPerCampaign?: number;
  deadlineMs?: number;
}

function resolveScheduleOptions(
  options: ScheduleOptions,
):
  | { ok: true; nowMs: number; maxCampaigns: number; maxHours: number; duration: number }
  | { ok: false; summary: ScheduleResult } {
  const nowMs = options.nowMs;
  const maxCampaigns = options.maxCampaigns ?? FLOW_LEDGER_CAMPAIGNS_PER_RUN;
  const maxHours = options.maxHoursPerCampaign ?? FLOW_LEDGER_HOURS_PER_CAMPAIGN;
  const duration = options.deadlineMs ?? RUN_DEADLINE_MS;
  if (
    !Number.isFinite(nowMs) ||
    !Number.isInteger(maxCampaigns) ||
    maxCampaigns < 1 ||
    maxCampaigns > 20 ||
    !Number.isInteger(maxHours) ||
    maxHours < 3 ||
    maxHours > 24 ||
    !Number.isFinite(duration) ||
    duration < 1 ||
    duration > RUN_DEADLINE_MS
  )
    return { ok: false, summary: { campaigns: 0, attempted: 0, published: 0, failed: 0, code: "invalid_options" } };
  return { ok: true, nowMs, maxCampaigns, maxHours, duration };
}

function makeDeadlineBounded(deadlineMs: number): Bounded {
  return async <T>(operation: () => Promise<T>): Promise<T> => {
    const remaining = deadlineMs - Date.now();
    if (remaining < 1) throw new Error("Scheduling deadline");
    return flowClickDeadline(operation(), remaining);
  };
}

/**
 * 串行化同轮并发小时汇总中的 `db.batch()` 事务写，避免单连接 SQLite / D1 并发开启事务冲突，
 * 同时保持耗时大头 `ANALYTICS_SQL.query()` 以并发度 4 平行执行。
 */
function serializeLedgerDb(db: ScheduleEnv["DB"]): ScheduleEnv["DB"] {
  if (!db || typeof db.batch !== "function") return db;
  let queue: Promise<unknown> = Promise.resolve();
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return <T = unknown>(statements: Parameters<D1Database["batch"]>[0]) => {
          const run = queue.then(() => target.batch<T>(statements));
          queue = run.catch(() => undefined);
          return run;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function loadCampaignPage(
  env: ScheduleEnv,
  bounded: Bounded,
  after: string,
  maxCampaigns: number,
): Promise<CampaignBoundary[]> {
  const result = await bounded(() =>
    prepareStmt(
      env.DB,
      `SELECT CAST(c.id AS TEXT) AS campaignId,MIN(f.created_at) AS createdAt
      FROM campaigns c
      JOIN (${flowCampaignLinkSql()}) link ON link.campaign_id=CAST(c.id AS TEXT)
      JOIN flows f ON f.id=link.flow_id
      WHERE c.archived_at IS NULL AND f.archived_at IS NULL AND c.id>?
      GROUP BY c.id ORDER BY c.id ASC LIMIT ?`,
      [after, maxCampaigns],
    ).all<CampaignBoundary>(),
  );
  if (result.success !== true || !Array.isArray(result.results) || result.results.length > maxCampaigns)
    throw new Error("Invalid campaign page");
  return result.results;
}

function recentHours(cutoff: number, since: number): string[] {
  return [1, 2, 3]
    .map((offset) => cutoff - offset * FLOW_CLICK_HOUR_MS)
    .filter((hour) => hour >= since)
    .map((hour) => new Date(hour).toISOString());
}

async function loadMissingHours(
  env: ScheduleEnv,
  bounded: Bounded,
  role: string,
  campaignId: string,
  since: number,
  cutoff: number,
  maxHours: number,
): Promise<string[]> {
  const recent = recentHours(cutoff, since);
  const missing = await bounded(() =>
    prepareStmt(
      env.DB,
      `WITH RECURSIVE candidate(hour_ms) AS (
        SELECT ? UNION ALL SELECT hour_ms+${FLOW_CLICK_HOUR_MS} FROM candidate WHERE hour_ms+${FLOW_CLICK_HOUR_MS}<?
      ) SELECT strftime('%Y-%m-%dT%H:%M:%fZ',candidate.hour_ms/1000,'unixepoch') AS hour
      FROM candidate LEFT JOIN flow_click_ledger_hours h
        ON h.resource_role=? AND h.campaign_id=? AND h.hour_start_utc=strftime('%Y-%m-%dT%H:%M:%fZ',candidate.hour_ms/1000,'unixepoch')
      LEFT JOIN flow_click_ledger_snapshots s ON s.id=h.published_snapshot_id
      WHERE h.hour_key IS NULL OR NOT (${VALID_RECEIPT}) ORDER BY candidate.hour_ms LIMIT ?`,
      [since, cutoff, role, campaignId, maxHours - recent.length],
    ).all<{ hour: string }>(),
  );
  if (missing.success !== true || !Array.isArray(missing.results) || missing.results.length > maxHours - recent.length)
    throw new Error("Invalid hour page");
  return [...new Set([...missing.results.map((row) => row.hour), ...recent])];
}

async function rollCampaignHours(
  env: ScheduleEnv,
  bounded: Bounded,
  deadline: number,
  nowMs: number,
  role: "preview" | "production",
  campaign: CampaignBoundary,
  cutoff: number,
  sourceStart: number,
  maxHours: number,
): Promise<{ attempted: number; published: number; failed: number }> {
  const outcome = { attempted: 0, published: 0, failed: 0 };
  if (!ledgerTime(campaign.createdAt) || Date.parse(campaign.createdAt) > nowMs) return { ...outcome, failed: 1 };
  const since = Math.max(
    Math.floor(Date.parse(campaign.createdAt) / FLOW_CLICK_HOUR_MS) * FLOW_CLICK_HOUR_MS,
    sourceStart,
  );
  if (since >= cutoff) return outcome;
  const hours = await loadMissingHours(env, bounded, role, campaign.campaignId, since, cutoff, maxHours);
  const serializedEnv: ScheduleEnv = { ...env, DB: serializeLedgerDb(env.DB) };
  let cursor = 0;
  const worker = async () => {
    while (cursor < hours.length) {
      const remaining = deadline - Date.now();
      if (remaining < 1) break;
      const hour = hours[cursor++];
      outcome.attempted++;
      const result = await rollupFlowClickHour(
        serializedEnv,
        { resourceRole: role, campaignId: campaign.campaignId },
        hour,
        { nowMs, timeoutMs: Math.min(4000, remaining) },
      );
      if (result.ok) outcome.published++;
      else outcome.failed++;
    }
  };
  const workers = Array.from({ length: Math.min(FLOW_LEDGER_HOUR_CONCURRENCY, hours.length) }, () => worker());
  await Promise.all(workers);
  return outcome;
}

/** Bounded, cursor-rotated work; missing historical hours never become coverage. */
export async function runFlowClickLedger(env: ScheduleEnv, options: ScheduleOptions): Promise<ScheduleResult> {
  const summary: ScheduleResult = { campaigns: 0, attempted: 0, published: 0, failed: 0 };
  const opts = resolveScheduleOptions(options);
  if (!opts.ok) return opts.summary;
  const { nowMs, maxCampaigns, maxHours, duration } = opts;
  if (typeof env.DB?.prepare !== "function") return { ...summary, code: "binding_missing" };
  const role = env.ENVIRONMENT === "preview" ? "preview" : "production";
  const cursorKey = `flow-click-ledger:cursor:${role}`;
  const deadline = Date.now() + duration;
  const bounded = makeDeadlineBounded(deadline);
  // 游标是调度进度，不是发布覆盖证据（覆盖证据在 flow_click_ledger_hours/snapshots）。
  async function persistCursor(campaignId: string): Promise<void> {
    await bounded(() => executeSql(env.DB, CURSOR_WRITE_SQL, [cursorKey, campaignId]));
  }
  try {
    const rawCursor = (await bounded(() => queryOne<{ value: unknown }>(env.DB, CURSOR_READ_SQL, [cursorKey])))?.value;
    const cursor = typeof rawCursor === "string" && /^[1-9][0-9]{0,19}$/.test(rawCursor) ? rawCursor : "0";
    let campaigns = await loadCampaignPage(env, bounded, cursor, maxCampaigns);
    if (!campaigns.length && cursor !== "0") campaigns = await loadCampaignPage(env, bounded, "0", maxCampaigns);
    const cutoff = Math.floor(nowMs / FLOW_CLICK_HOUR_MS) * FLOW_CLICK_HOUR_MS;
    const sourceStart = Math.ceil((nowMs - FLOW_CLICK_SOURCE_WINDOW_MS) / FLOW_CLICK_HOUR_MS) * FLOW_CLICK_HOUR_MS;
    for (const campaign of campaigns) {
      if (Date.now() >= deadline) break;
      if (!campaign || !/^[1-9][0-9]{0,19}$/.test(campaign.campaignId)) throw new Error("Invalid campaign identity");
      // Advance before potentially slow work, so a repeatedly failing first Campaign cannot starve the rest.
      // This cursor is scheduling progress and never evidence of published coverage.
      await persistCursor(campaign.campaignId);
      summary.campaigns++;
      const delta = await rollCampaignHours(
        env,
        bounded,
        deadline,
        nowMs,
        role,
        campaign,
        cutoff,
        sourceStart,
        maxHours,
      );
      summary.attempted += delta.attempted;
      summary.published += delta.published;
      summary.failed += delta.failed;
    }
    return summary;
  } catch {
    return { ...summary, code: "schedule_unavailable" };
  }
}
