import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import type { Env } from "../types";
import { readClickContext } from "./click-context-store";
import { loadRuntimeSettings } from "./runtime-settings";
import { executeBatch, executeSql, prepareStmt, queryAll } from "../infra/db";

/** Added to the same conversion batch, after S2S changes() is consumed. */
export function conversionContextJobStatement(db: D1Database, conversionId: string): D1PreparedStatement {
  return prepareStmt(
    db,
    `INSERT INTO conversion_context_jobs(campaign_id,click_id)
    SELECT campaign_id,click_id FROM conversions WHERE conversion_id=? AND campaign_id IS NOT NULL AND campaign_id!=''
    ON CONFLICT(campaign_id,click_id) DO NOTHING`,
    [conversionId],
  );
}
interface ContextJob {
  campaign_id: string;
  click_id: string;
  attempts: number;
  expired: number;
}
export interface ContextDrainOptions {
  limit?: number;
  allowCollectingData?: boolean;
  campaignId?: string;
  clickId?: string;
}
export async function drainConversionContexts(
  env: Env,
  options: ContextDrainOptions = {},
): Promise<{ attempted: number; resolved: number; deferred: number }> {
  const summary = { attempted: 0, resolved: 0, deferred: 0 };
  const runtime = options.allowCollectingData === undefined ? await loadRuntimeSettings(env) : null;
  const collecting =
    options.allowCollectingData ??
    (runtime?.privacy.allowCollectingData === true && runtime.privacySnapshotConfirmed === true);
  if (!collecting || !env.CLICK_CONTEXT_DO) return summary;
  const limit = Math.min(20, Math.max(1, options.limit ?? 10));
  const token = crypto.randomUUID();
  const filters = options.campaignId && options.clickId ? " AND campaign_id=? AND click_id=?" : "";
  const args = options.campaignId && options.clickId ? [options.campaignId, options.clickId] : [];
  const claimed = await queryAll<ContextJob>(
    env.DB,
    `UPDATE conversion_context_jobs
    SET lease_token=?, lease_until=strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 seconds'),attempts=attempts+1
    WHERE (campaign_id,click_id) IN (SELECT campaign_id,click_id FROM conversion_context_jobs
      WHERE state='pending' AND available_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND (lease_until IS NULL OR lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))${filters}
      ORDER BY available_at,campaign_id,click_id LIMIT ?)
    RETURNING campaign_id,click_id,attempts,CASE WHEN deadline<=strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 1 ELSE 0 END AS expired`,
    [token, ...args, limit],
  );
  for (const job of claimed) {
    summary.attempted++;
    let found = job.expired
      ? { status: "unavailable" as const }
      : await readClickContext(env, job.click_id, job.campaign_id);
    if (
      found.status === "captured" &&
      (found.context.clickId !== job.click_id || !found.context.campaignIds.includes(job.campaign_id))
    )
      found = { status: "not_linked" };
    if (found.status === "captured") {
      const value = found.context;
      const insert = prepareStmt(
        env.DB,
        `INSERT INTO conversion_click_context
        (campaign_id,click_id,schema_version,captured_at,expires_at,payload_hash,network_json,client_json,dimensions_json,sub_ids_json,raw_cf_status)
        SELECT campaign_id,click_id,?,?,?,?,?,?,?,?,? FROM conversion_context_jobs
        WHERE campaign_id=? AND click_id=? AND lease_token=? AND state='pending'
          AND EXISTS(SELECT 1 FROM conversions c WHERE c.campaign_id=conversion_context_jobs.campaign_id AND c.click_id=conversion_context_jobs.click_id)
        ON CONFLICT(campaign_id,click_id) DO NOTHING`,
        [
          value.schemaVersion,
          value.capturedAt,
          value.expiresAt,
          value.payloadHash,
          JSON.stringify(value.network),
          JSON.stringify(value.client),
          JSON.stringify(value.dimensions),
          JSON.stringify(value.subIds),
          value.rawCfStatus,
          job.campaign_id,
          job.click_id,
          token,
        ],
      );
      // 同步把 ClickContext 里的设备/国家/SubID1..5/运营商回写到 conversions 冗余维度列，
      // 供报表/趋势直接按任意维度聚合转化（仅补空值，不覆盖已显式写入的值）。
      const dims = (value.dimensions ?? {}) as unknown as Record<string, unknown>;
      const net = (value.network ?? {}) as unknown as Record<string, unknown>;
      const subArr = Array.isArray(value.subIds) ? value.subIds : [];
      const subs = (Array.isArray(value.subIds) ? {} : (value.subIds ?? {})) as unknown as Record<string, unknown>;
      const strOrNull = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
      const syncConvDims = prepareStmt(
        env.DB,
        `UPDATE conversions
           SET country = COALESCE(NULLIF(country, ''), ?),
               device = COALESCE(NULLIF(device, ''), ?),
               os = COALESCE(NULLIF(os, ''), ?),
               browser = COALESCE(NULLIF(browser, ''), ?),
               sub_id_1 = COALESCE(NULLIF(sub_id_1, ''), ?),
               sub_id_2 = COALESCE(NULLIF(sub_id_2, ''), ?),
               sub_id_3 = COALESCE(NULLIF(sub_id_3, ''), ?),
               sub_id_4 = COALESCE(NULLIF(sub_id_4, ''), ?),
               sub_id_5 = COALESCE(NULLIF(sub_id_5, ''), ?),
               mobile_operator = COALESCE(NULLIF(mobile_operator, ''), ?),
               site = COALESCE(NULLIF(site, ''), ?)
         WHERE campaign_id = ? AND click_id = ?`,
        [
          strOrNull(dims.country),
          strOrNull(dims.device),
          strOrNull(dims.os),
          strOrNull(dims.browser),
          strOrNull(subArr[0] ?? subs.sub_id_1 ?? subs.subId1),
          strOrNull(subArr[1] ?? subs.sub_id_2 ?? subs.subId2),
          strOrNull(subArr[2] ?? subs.sub_id_3 ?? subs.subId3),
          strOrNull(subArr[3] ?? subs.sub_id_4 ?? subs.subId4),
          strOrNull(subArr[4] ?? subs.sub_id_5 ?? subs.subId5),
          strOrNull(net.mobileOperator ?? net.asOrganization),
          strOrNull(subs.site),
          job.campaign_id,
          job.click_id,
        ],
      );
      const update = prepareStmt(
        env.DB,
        `UPDATE conversion_context_jobs SET state='captured',state_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),lease_token=NULL,lease_until=NULL,last_error=NULL
        WHERE campaign_id=? AND click_id=? AND lease_token=? AND EXISTS(SELECT 1 FROM conversion_click_context x WHERE x.campaign_id=conversion_context_jobs.campaign_id AND x.click_id=conversion_context_jobs.click_id AND x.payload_hash=?)`,
        [job.campaign_id, job.click_id, token, value.payloadHash],
      );
      const result = await executeBatch(env.DB, [insert, syncConvDims, update]);
      if (Number(result[2]?.meta?.changes)) summary.resolved++;
      continue;
    }
    const terminal = found.status === "not_linked" || found.status === "expired" || job.expired;
    const delay = Math.min(3600, 30 * 2 ** Math.min(job.attempts, 7));
    await executeSql(
      env.DB,
      `UPDATE conversion_context_jobs SET state=?,state_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),last_error=?,lease_token=NULL,lease_until=NULL,
      available_at=strftime('%Y-%m-%dT%H:%M:%fZ','now',?) WHERE campaign_id=? AND click_id=? AND lease_token=?`,
      [terminal ? found.status : "pending", found.status, `+${delay} seconds`, job.campaign_id, job.click_id, token],
    );
    if (!terminal) summary.deferred++;
  }
  return summary;
}
