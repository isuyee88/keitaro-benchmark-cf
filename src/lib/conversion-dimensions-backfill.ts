/**
 * conversion-dimensions-backfill.ts —— 转化维度回填引擎（AE → conversions）。
 *
 * 根因（2026-12-08 生产）：conversions 的 country/device/os/browser/sub_id_1..5 冗余维度列此前仅由
 * drainConversionContexts（CLICK_CONTEXT_DO + privacy 双开关）回填；该链路在未捕获上下文时留 NULL，
 * 导致报表按 subId1 聚合时旧转化全部落空键（—），与新点击行对不上。
 *
 * 本模块提供一条与 DO 无关的兜底回填：直接从 Analytics Engine 点击事件（blob1=clickId, blob6..b18 维度）
 * 反查点击维度并写入 conversions（仅补空值，绝不覆盖已显式写入的值）。接线：
 * - postback 落库成功后 waitUntil 补当前转化；
 * - Cron 周期扫描最近缺维度的转化；
 * - 管理端 POST /api/admin/maintenance/backfill-conversion-dimensions 手动修复存量。
 */
import type { Env } from "../types";
import { clickAeDataset, clickAeTable } from "./ae-dataset";
import { queryReport } from "./report";
import { executeSql, queryAll } from "../infra/db";

export interface ClickDimensionSnapshot {
  country: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  subId1: string | null;
  subId2: string | null;
  subId3: string | null;
  subId4: string | null;
  subId5: string | null;
  site: string | null;
  mobileOperator: string | null;
}

export function parseClickDimensions(row: Record<string, unknown>): ClickDimensionSnapshot {
  const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
  return {
    country: str(row.country),
    device: str(row.device),
    os: str(row.os),
    browser: str(row.browser),
    subId1: str(row.subId1),
    subId2: str(row.subId2),
    subId3: str(row.subId3),
    subId4: str(row.subId4),
    subId5: str(row.subId5),
    site: str(row.site),
    mobileOperator: str(row.mobileOperator),
  };
}

/** AE 行所有维度槽位均为空的快照（点击存在但无维度信息，同样无法回填，按缺失处理）。 */
export function hasAnyDimension(dims: ClickDimensionSnapshot): boolean {
  return Boolean(
    dims.country ||
    dims.device ||
    dims.os ||
    dims.browser ||
    dims.subId1 ||
    dims.subId2 ||
    dims.subId3 ||
    dims.subId4 ||
    dims.subId5 ||
    dims.site ||
    dims.mobileOperator,
  );
}

/** AE SQL 强制要求 timestamp 过滤；回填窗口 = 归因窗口上限（35 天覆盖 30d 归因）。 */
const AE_LOOKBACK_DAYS = 35;

/** 缺失 AE 事件的 click 在落库超过该时长后被记入 conversion_backfill_state（不再重复查询）。 */
const MISSING_RETIRE_HOURS = 6;

function safeJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** AE 行 → 维度行：site 取 b20 ctx.site；运营商取 b19 mobileOperator ?? asOrganization（与 DO 侧口径一致）。 */
function withContextDimensions(row: Record<string, unknown>): Record<string, unknown> {
  const ctx = safeJsonObject(row.ctx);
  const reqCtx = safeJsonObject(row.reqCtx);
  return {
    ...row,
    site: typeof ctx.site === "string" ? ctx.site : null,
    mobileOperator:
      typeof reqCtx.mobileOperator === "string"
        ? reqCtx.mobileOperator
        : typeof reqCtx.asOrganization === "string"
          ? reqCtx.asOrganization
          : null,
  };
}

/** 从 AE 按 clickId 批量拉取点击维度（b1=clickId; b6..b9=country/device/os/browser; b14..b18=subId1..5;
 * b19=requestContext; b20=context JSON）。 */
export async function fetchClickDimensionsFromAe(
  env: Env,
  clickIds: readonly (string | null | undefined)[],
): Promise<Map<string, ClickDimensionSnapshot>> {
  const out = new Map<string, ClickDimensionSnapshot>();
  if (!env.ANALYTICS_SQL) return out;
  const ids = [...new Set(clickIds.filter((x): x is string => Boolean(x)))].slice(0, 100);
  if (!ids.length) return out;

  const since = new Date(Date.now() - AE_LOOKBACK_DAYS * 24 * 3600_000).toISOString();
  const params: Record<string, string> = { since };
  const slots = ids.map((id, i) => {
    params[`id${i}`] = id;
    return `$id${i}`;
  });
  const rows = await queryReport<Record<string, unknown>>(env.ANALYTICS_SQL, {
    sql: `SELECT
            blob1 AS clickId,
            blob6 AS country,
            blob7 AS device,
            blob8 AS os,
            blob9 AS browser,
            blob14 AS subId1,
            blob15 AS subId2,
            blob16 AS subId3,
            blob17 AS subId4,
            blob18 AS subId5,
            blob19 AS reqCtx,
            blob20 AS ctx
          FROM ${clickAeTable(clickAeDataset(env.ENVIRONMENT))}
          WHERE timestamp >= $since AND blob1 IN (${slots.join(", ")}) LIMIT 500`,
    params,
  });
  for (const row of rows) {
    const clickId = row.clickId == null ? "" : String(row.clickId);
    if (!clickId || out.has(clickId)) continue;
    out.set(clickId, parseClickDimensions(withContextDimensions(row)));
  }
  return out;
}

export interface BackfillStats {
  attempted: number;
  updated: number;
  missingClickIds: string[];
  retired: number;
}

/** 扫描 conversions 中维度缺失的行并回填。仅补空值；AE 无对应点击行时记入 missingClickIds，
 * 且当该 click 的所有待回填转化已早于 MISSING_RETIRE_HOURS 时写入 conversion_backfill_state 静默，
 * 避免 Cron 每轮重复查询同一批无 AE 事件的 click（省 AE 配额）。
 */
/** 缺维度判定（扫描/老化共用）：sub_id_1、country、site、mobile_operator 任一为空即视为待回填。 */
const MISSING_DIMS_PREDICATE = `(sub_id_1 IS NULL OR sub_id_1 = '' OR country IS NULL OR country = ''
              OR site IS NULL OR site = '' OR mobile_operator IS NULL OR mobile_operator = '')`;

export async function backfillConversionDimensions(
  env: Env,
  opts: { limit?: number; conversionId?: string; ignoreRetired?: boolean } = {},
): Promise<BackfillStats> {
  if (!env.DB) return { attempted: 0, updated: 0, missingClickIds: [], retired: 0 };
  const limit = Math.min(200, Math.max(1, opts.limit ?? 25));

  const rows =
    opts.conversionId !== undefined && opts.conversionId !== ""
      ? await queryAll<{ conversion_id: string; click_id: string; created_at: string }>(
          env.DB,
          "SELECT conversion_id, click_id, created_at FROM conversions WHERE conversion_id = ?",
          [opts.conversionId],
        )
      : await queryAll<{ conversion_id: string; click_id: string; created_at: string }>(
          env.DB,
          `SELECT conversion_id, click_id, created_at FROM conversions
            WHERE click_id != '' AND ${MISSING_DIMS_PREDICATE}
              AND (? = 1 OR NOT EXISTS (SELECT 1 FROM conversion_backfill_state b WHERE b.click_id = conversions.click_id))
            ORDER BY created_at DESC LIMIT ?`,
          [opts.ignoreRetired ? 1 : 0, limit],
        );

  const byClick = await fetchClickDimensionsFromAe(
    env,
    rows.map((r) => r.click_id),
  );
  // missingClickIds：AE 无行/无维度 —— 保留老化重试窗口（防止 AE 写入延迟导致的假阴性）。
  const missingClickIds = new Set<string>();
  // hitClickIds：AE 命中且已写维度 —— AE 是终态，缺列永不再补，立即 retire 停止空转。
  const hitClickIds = new Set<string>();
  let updated = 0;
  for (const row of rows) {
    const dims = byClick.get(row.click_id);
    if (!dims || !hasAnyDimension(dims)) {
      missingClickIds.add(row.click_id);
      continue;
    }
    if (await writeRowDimensions(env, row, dims)) updated += 1;
    hitClickIds.add(row.click_id);
  }

  const retired =
    (await retireMissingClicks(env, hitClickIds, true)).retired +
    (await retireMissingClicks(env, missingClickIds, false)).retired;
  return { attempted: rows.length, updated, missingClickIds: [...missingClickIds], retired };
}

const WRITE_DIMS_SQL = `UPDATE conversions SET
  country = COALESCE(NULLIF(country, ''), ?),
  device = COALESCE(NULLIF(device, ''), ?),
  os = COALESCE(NULLIF(os, ''), ?),
  browser = COALESCE(NULLIF(browser, ''), ?),
  sub_id_1 = COALESCE(NULLIF(sub_id_1, ''), ?),
  sub_id_2 = COALESCE(NULLIF(sub_id_2, ''), ?),
  sub_id_3 = COALESCE(NULLIF(sub_id_3, ''), ?),
  sub_id_4 = COALESCE(NULLIF(sub_id_4, ''), ?),
  sub_id_5 = COALESCE(NULLIF(sub_id_5, ''), ?),
  site = COALESCE(NULLIF(site, ''), ?),
  mobile_operator = COALESCE(NULLIF(mobile_operator, ''), ?)
WHERE conversion_id = ? AND click_id = ?`;

async function writeRowDimensions(
  env: Env,
  row: { conversion_id: string; click_id: string },
  d: ClickDimensionSnapshot,
): Promise<boolean> {
  const res = await executeSql(env.DB!, WRITE_DIMS_SQL, [
    d.country,
    d.device,
    d.os,
    d.browser,
    d.subId1,
    d.subId2,
    d.subId3,
    d.subId4,
    d.subId5,
    d.site,
    d.mobileOperator,
    row.conversion_id,
    row.click_id,
  ]);
  return Number(res?.changes ?? 0) > 0;
}

/** 对仍缺 AE 事件的 click：老化（或 immediate）后记入 conversion_backfill_state 静默。 */
async function retireMissingClicks(env: Env, clickIds: Set<string>, immediate: boolean): Promise<{ retired: number }> {
  if (clickIds.size === 0) return { retired: 0 };
  const cutoff = new Date(Date.now() - MISSING_RETIRE_HOURS * 3600_000).toISOString();
  let retired = 0;
  for (const clickId of clickIds) {
    if (immediate) {
      await retireClick(env, clickId);
      retired += 1;
      continue;
    }
    const oldest = await queryAll<{ oldest_created: string }>(
      env.DB!,
      `SELECT MIN(created_at) AS oldest_created FROM conversions
        WHERE click_id = ? AND ${MISSING_DIMS_PREDICATE}`,
      [clickId],
    );
    const oldestCreated = oldest[0]?.oldest_created;
    if (!oldestCreated || oldestCreated >= cutoff) continue;
    await retireClick(env, clickId);
    retired += 1;
  }
  return { retired };
}

async function retireClick(env: Env, clickId: string): Promise<void> {
  await executeSql(
    env.DB!,
    `INSERT INTO conversion_backfill_state(click_id, reason) VALUES (?, 'no_ae_event')
     ON CONFLICT(click_id) DO UPDATE SET last_probe_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [clickId],
  );
}
