import type { Env } from "../types";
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
// #627：Workers KV 对同一 key 每秒至多一次写，写入间隔不足会抛 429。
// 同一轮内多个 Campaign 共用同一 `flow-click-ledger:cursor:<role>` 键，若紧接写入会让
// 第二个 Campaign 的游标持久化被打断并整轮退避。固定 >1s 的有界间隔（比 1s 限流留出余量）。
export const CURSOR_WRITE_MIN_GAP_MS = 1100;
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
type ScheduleEnv = Pick<Env, "DB" | "ANALYTICS_SQL" | "ENVIRONMENT"> & Partial<Pick<Env, "AE_STATS_CACHE">>;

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
  if (
    typeof env.AE_STATS_CACHE?.get !== "function" ||
    typeof env.AE_STATS_CACHE?.put !== "function" ||
    typeof env.DB?.prepare !== "function"
  )
    return { ...summary, code: "binding_missing" };
  const role = env.ENVIRONMENT === "preview" ? "preview" : "production";
  const cursorKey = `flow-click-ledger:cursor:${role}`;
  const deadline = Date.now() + duration;
  async function bounded<T>(operation: () => Promise<T>): Promise<T> {
    const remaining = deadline - Date.now();
    if (remaining < 1) throw new Error("Scheduling deadline");
    return flowClickDeadline(operation(), remaining);
  }
  // 游标是调度进度，不是发布覆盖证据（覆盖证据在 flow_click_ledger_hours/snapshots）。
  // 同键写入要满足 KV 每秒一次限流：上一笔不足间隔时在有界预算内等足间隔再写；
  // 剩余预算放不下间隔则跳过本次推进（本轮仍处理该 Campaign，下一轮从旧游标继续收敛）。
  let lastCursorWriteAt = -Infinity;
  async function persistCursor(campaignId: string): Promise<void> {
    const waitMs = CURSOR_WRITE_MIN_GAP_MS - (Date.now() - lastCursorWriteAt);
    if (waitMs > 0 && deadline - Date.now() > waitMs) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    if (Date.now() - lastCursorWriteAt >= CURSOR_WRITE_MIN_GAP_MS) {
      await bounded(() => env.AE_STATS_CACHE!.put(cursorKey, campaignId));
      lastCursorWriteAt = Date.now();
    }
  }
  try {
    const rawCursor = await bounded(() => env.AE_STATS_CACHE!.get(cursorKey));
    const cursor = rawCursor && /^[1-9][0-9]{0,19}$/.test(rawCursor) ? rawCursor : "0";
    const load = async (after: string): Promise<CampaignBoundary[]> => {
      const result = await bounded(() =>
        env.DB.prepare(
          `SELECT CAST(c.id AS TEXT) AS campaignId,MIN(f.created_at) AS createdAt
        FROM campaigns c
        JOIN (${flowCampaignLinkSql()}) link ON link.campaign_id=CAST(c.id AS TEXT)
        JOIN flows f ON f.id=link.flow_id
        WHERE c.archived_at IS NULL AND f.archived_at IS NULL AND c.id>?
        GROUP BY c.id ORDER BY c.id ASC LIMIT ?`,
        )
          .bind(after, maxCampaigns)
          .all<CampaignBoundary>(),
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
      // #627：同键写入做有界间隔，避免同一秒内第二个 Campaign 的游标写触发 KV 429 而整轮退避。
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
        env.DB.prepare(
          `WITH RECURSIVE candidate(hour_ms) AS (
          SELECT ? UNION ALL SELECT hour_ms+${FLOW_CLICK_HOUR_MS} FROM candidate WHERE hour_ms+${FLOW_CLICK_HOUR_MS}<?
        ) SELECT strftime('%Y-%m-%dT%H:%M:%fZ',candidate.hour_ms/1000,'unixepoch') AS hour
        FROM candidate LEFT JOIN flow_click_ledger_hours h
          ON h.resource_role=? AND h.campaign_id=? AND h.hour_start_utc=strftime('%Y-%m-%dT%H:%M:%fZ',candidate.hour_ms/1000,'unixepoch')
        LEFT JOIN flow_click_ledger_snapshots s ON s.id=h.published_snapshot_id
        WHERE h.hour_key IS NULL OR NOT (${VALID_RECEIPT}) ORDER BY candidate.hour_ms LIMIT ?`,
        )
          .bind(since, cutoff, role, campaign.campaignId, maxHours - recent.length)
          .all<{ hour: string }>(),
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
