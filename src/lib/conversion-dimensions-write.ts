/**
 * conversion-dimensions-write.ts —— `conversions` 11 列冗余维度回填的唯一写入真相源（#1746 C1-4）。
 *
 * DO 上下文落库（`conversion-context.ts`）与 AE 兜底回填（`conversion-dimensions-backfill.ts`）
 * 统一复用本模块的列顺序与 `COALESCE(NULLIF(..., ''), ?)` 语义（仅补空值，绝不覆盖显式已写值），
 * 消除双份 SQL 漂移与列序错位风险。
 */
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { executeSql, prepareStmt } from "../infra/db";

export interface ConversionDimensionPatch {
  country: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  subId1: string | null;
  subId2: string | null;
  subId3: string | null;
  subId4: string | null;
  subId5: string | null;
  mobileOperator: string | null;
  site: string | null;
}

const CONVERSION_DIMS_SET_CLAUSE = `country = COALESCE(NULLIF(country, ''), ?),
  device = COALESCE(NULLIF(device, ''), ?),
  os = COALESCE(NULLIF(os, ''), ?),
  browser = COALESCE(NULLIF(browser, ''), ?),
  sub_id_1 = COALESCE(NULLIF(sub_id_1, ''), ?),
  sub_id_2 = COALESCE(NULLIF(sub_id_2, ''), ?),
  sub_id_3 = COALESCE(NULLIF(sub_id_3, ''), ?),
  sub_id_4 = COALESCE(NULLIF(sub_id_4, ''), ?),
  sub_id_5 = COALESCE(NULLIF(sub_id_5, ''), ?),
  mobile_operator = COALESCE(NULLIF(mobile_operator, ''), ?),
  site = COALESCE(NULLIF(site, ''), ?)`;

const SYNC_BY_CAMPAIGN_CLICK_SQL = `UPDATE conversions SET
  ${CONVERSION_DIMS_SET_CLAUSE}
WHERE campaign_id = ? AND click_id = ?`;

const SYNC_BY_CONVERSION_CLICK_SQL = `UPDATE conversions SET
  ${CONVERSION_DIMS_SET_CLAUSE}
WHERE conversion_id = ? AND click_id = ?`;

/** 与 `CONVERSION_DIMS_SET_CLAUSE` 严格一一对应的 11 个绑定参数。 */
export function conversionDimBindValues(dims: ConversionDimensionPatch): Array<string | null> {
  return [
    dims.country,
    dims.device,
    dims.os,
    dims.browser,
    dims.subId1,
    dims.subId2,
    dims.subId3,
    dims.subId4,
    dims.subId5,
    dims.mobileOperator,
    dims.site,
  ];
}

/** 构造供 `executeBatch` 使用的按 `(campaign_id, click_id)` 回填语句（DO 上下文落库路径）。 */
export function prepareSyncConversionDimsByCampaignClick(
  db: D1Database,
  dims: ConversionDimensionPatch,
  campaignId: string,
  clickId: string,
): D1PreparedStatement {
  return prepareStmt(db, SYNC_BY_CAMPAIGN_CLICK_SQL, [...conversionDimBindValues(dims), campaignId, clickId]);
}

/** 按 `(conversion_id, click_id)` 回填单条转化缺失维度（AE 兜底回填路径）。 */
export async function syncConversionDimsByConversionClick(
  db: D1Database,
  dims: ConversionDimensionPatch,
  conversionId: string,
  clickId: string,
): Promise<boolean> {
  const res = await executeSql(db, SYNC_BY_CONVERSION_CLICK_SQL, [
    ...conversionDimBindValues(dims),
    conversionId,
    clickId,
  ]);
  return Number(res?.changes ?? 0) > 0;
}
