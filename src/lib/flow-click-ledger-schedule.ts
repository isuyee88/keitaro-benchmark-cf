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

/** Bounded, cursor-rotated work; missing historical hours never become coverage. */
export async function runFlowClickLedger(
  env: ScheduleEnv,
  options: { nowMs: number; maxCampaigns?: number; maxHoursPerCampaign?: number; deadlineMs?: number },
): Promise<ScheduleResult> {
  const summary: ScheduleResult = { campaigns: 0, attempted: 0, published: 0, failed: 0 };
  const { nowMs } = options;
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
    return { ...summary, code: "invalid_options" };
  if (typeof env.DB?.prepare !== "function") return { ...summary, code: "binding_missing" };
  const role = env.ENVIRONMENT === "preview" ? "preview" : "production";
  const cursorKey = `flow-click-ledger:cursor:${role}`;
  const deadline = Date.now() + duration;
  async function bounded<T>(operation: () => Promise<T>): Promise<T> {
    const remaining = deadline - Date.now();
    if (remaining < 1) throw new Error("Scheduling deadline");
    return flowClickDeadline(operation(), remaining);
  }
  // 游标是调度进度，不是发布覆盖证据（覆盖证据在 flow_click_ledger_hours/snapshots）。
  async function persistCursor(campaignId: string): Promise<void> {
    await bounded(() => executeSql(env.DB, CURSOR_WRITE_SQL, [cursorKey, campaignId]));
  }
  try {
    const rawCursor = (await bounded(() => queryOne<{ value: unknown }>(env.DB, CURSOR_READ_SQL, [cursorKey])))?.value;
    const cursor = typeof rawCursor === "string" && /^[1-9][0-9]{0,19}$/.test(rawCursor) ? rawCursor : "0";
    const load = async (after: string): Promise<CampaignBoundary[]> => {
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
    };
    let campaigns = await load(cursor);
    if (!campaigns.length && cursor !== "0") campaigns = await load("0");
    const cutoff = Math.floor(nowMs / FLOW_CLICK_HOUR_MS) * FLOW_CLICK_HOUR_MS;
    const sourceStart = Math.ceil((nowMs - FLOW_CLICK_SOURCE_WINDOW_MS) / FLOW_CLICK_HOUR_MS) * FLOW_CLICK_HOUR_MS;
    for (const campaign of campaigns) {
      if (Date.now() >= deadline) break;
      if (!campaign || !/^[1-9][0-9]{0,19}$/.test(campaign.campaignId)) throw new Error("Invalid campaign identity");
      // Advance before potentially slow work, so a repeatedly failing first Campaign cannot starve the rest.
      // This cursor is scheduling progress and never evidence of published coverage.
      await persistCursor(campaign.campaignId);
      summary.campaigns++;
      if (!ledgerTime(campaign.createdAt) || Date.parse(campaign.createdAt) > nowMs) {
        summary.failed++;
        continue;
      }
      const since = Math.max(
        Math.floor(Date.parse(campaign.createdAt) / FLOW_CLICK_HOUR_MS) * FLOW_CLICK_HOUR_MS,
        sourceStart,
      );
      if (since >= cutoff) continue;
      const recent = [1, 2, 3]
        .map((offset) => cutoff - offset * FLOW_CLICK_HOUR_MS)
        .filter((hour) => hour >= since)
        .map((hour) => new Date(hour).toISOString());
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
          [since, cutoff, role, campaign.campaignId, maxHours - recent.length],
        ).all<{ hour: string }>(),
      );
      if (
        missing.success !== true ||
        !Array.isArray(missing.results) ||
        missing.results.length > maxHours - recent.length
      )
        throw new Error("Invalid hour page");
      const hours = [...new Set([...missing.results.map((row) => row.hour), ...recent])];
      for (const hour of hours) {
        const remaining = deadline - Date.now();
        if (remaining < 1) break;
        summary.attempted++;
        const result = await rollupFlowClickHour(env, { resourceRole: role, campaignId: campaign.campaignId }, hour, {
          nowMs,
          timeoutMs: Math.min(4000, remaining),
        });
        if (result.ok) summary.published++;
        else summary.failed++;
      }
    }
    return summary;
  } catch {
    return { ...summary, code: "schedule_unavailable" };
  }
}
