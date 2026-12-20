// import-conversions.ts —— Maintenance → Import conversions 的服务端批量写。
// 契约：一次请求 ≤200 行；逐行校验 → 逐行幂等写（conversion_id 唯一，重复行 skipped）。
// dryRun 只校验不写：文件内重复 conversion_id 报 error，库中已存在计 skipped。
// 大文件由前端分片（每片 200 行）串行调用，避免 Worker 单请求超时/子请求上限。
import type { D1Database } from "@cloudflare/workers-types";
import { queryAll } from "../infra/db";

import { validateImportRow, type ImportError } from "../../shared/import-conversions";
export { validateImportRow, type ImportError } from "../../shared/import-conversions";
import type { Env } from "../types";
import { writeConversion } from "./conversions";
import type { ConversionRecord } from "./conversions";
import { convertAmount, loadFxRates } from "./fx-rates";
import { buildPostbackRequests, type CampaignEntity, type SourceEntity } from "./postback-outbound";
import { normalizeConversionStatus, type ConversionType } from "./settings";

export interface ImportFxContext {
  env: Env;
  accountCurrency: string;
}

export interface ImportResult {
  dryRun: boolean;
  total: number;
  valid: number;
  inserted: number;
  skipped: number;
  failed: number;
  errors: ImportError[];
}

/** D1 绑定参数上限保守取 50（官方单查询上限 100，留余量）。 */
const ID_CHUNK = 50;

/** 按 ID 分片批量预取 campaigns 与 sources，避免导入循环内每行 2 次串行 D1 查询（N+1）。 */
async function prefetchImportEntities(
  db: D1Database,
  valid: Array<{ rec: ConversionRecord; row: number }>,
): Promise<{ campaigns: Map<string, CampaignEntity>; sources: Map<string, SourceEntity> }> {
  const campaignIds = [...new Set(valid.map((v) => v.rec.campaignId).filter((id): id is string => Boolean(id)))];
  const sourceIds = [...new Set(valid.map((v) => v.rec.sourceId).filter((id): id is string => Boolean(id)))];
  const campaigns = new Map<string, CampaignEntity>();
  const sources = new Map<string, SourceEntity>();

  for (let i = 0; i < campaignIds.length; i += ID_CHUNK) {
    const chunk = campaignIds.slice(i, i + ID_CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await queryAll<CampaignEntity>(
      db,
      `SELECT id, s2s_postbacks FROM campaigns WHERE id IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) campaigns.set(String(row.id), row);
  }

  for (let i = 0; i < sourceIds.length; i += ID_CHUNK) {
    const chunk = sourceIds.slice(i, i + ID_CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await queryAll<SourceEntity>(
      db,
      `SELECT id, s2s_postback, s2s_statuses, s2s_status_mapping, s2s_min_payout FROM sources WHERE id IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) sources.set(String(row.id), row);
  }

  return { campaigns, sources };
}

/** 与 postback 结算同口径：按账户币种一次性加载 FX 汇率并填充 revenueAccount / payoutAccount。 */
async function applyImportFxSettlement(
  valid: Array<{ rec: ConversionRecord; row: number }>,
  fx: ImportFxContext | undefined,
): Promise<void> {
  if (!fx || valid.length === 0) return;
  const accountCurrency = (fx.accountCurrency || "USD").toUpperCase();
  const needsFx = valid.some((v) => (v.rec.currency || "USD").toUpperCase() !== accountCurrency);
  const rates = needsFx ? (await loadFxRates(fx.env)).rates : null;

  for (const { rec } of valid) {
    const sourceCurrency = (rec.currency || "USD").toUpperCase();
    const revenue = Number(rec.revenue ?? 0);
    const payout = Number(rec.payout ?? 0);
    rec.accountCurrency = accountCurrency;
    if (sourceCurrency === accountCurrency) {
      rec.revenueAccount = revenue;
      rec.payoutAccount = payout;
    } else if (rates) {
      const revConv = convertAmount(revenue, sourceCurrency, accountCurrency, rates);
      const payConv = convertAmount(payout, sourceCurrency, accountCurrency, rates);
      rec.revenueAccount = revConv.ok ? revConv.amount : null;
      rec.payoutAccount = payConv.ok ? payConv.amount : null;
    }
  }
}

async function existingIds(db: D1Database, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await queryAll<{ id: string }>(
      db,
      `SELECT conversion_id AS id FROM conversions WHERE conversion_id IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) found.add(String(row.id));
  }
  return found;
}

/** 行级校验 + 文件内去重；dryRun 下重复行计 error，实导入计 skipped。 */
function validateImportBatch(
  rows: unknown[],
  conversionTypes: ConversionType[],
  dryRun: boolean,
): { errors: ImportError[]; valid: Array<{ rec: ConversionRecord; row: number }>; duplicates: number } {
  const errors: ImportError[] = [];
  const valid: Array<{ rec: ConversionRecord; row: number }> = [];
  const seen = new Set<string>();
  let duplicates = 0;
  rows.forEach((raw, i) => {
    const row = i + 1;
    const parsed = validateImportRow(raw, row);
    if ("error" in parsed) {
      errors.push(parsed.error);
      return;
    }
    if (seen.has(parsed.rec.conversionId)) {
      // 预检按验收要求逐行报错；真实导入不重复写，计入 skipped（幂等语义）。
      if (dryRun) {
        errors.push({
          row,
          conversionId: parsed.rec.conversionId,
          field: "conversionId",
          message: "duplicate conversionId within file",
        });
      } else {
        duplicates++;
      }
      return;
    }
    seen.add(parsed.rec.conversionId);
    valid.push({
      rec: {
        ...parsed.rec,
        status: normalizeConversionStatus(parsed.rec.status, conversionTypes),
        statusRaw: parsed.rec.status,
      },
      row,
    });
  });
  return { errors, valid, duplicates };
}

export async function importConversions(
  db: D1Database,
  rows: unknown[],
  dryRun: boolean,
  conversionTypes: ConversionType[] = [],
  /**
   * 可选内部收集器（私有，不进入公开 ImportResult / 路由 JSON）：
   * 本片实际 `inserted:true` 且生成了非空回传目标的 conversionId。
   * dryRun、全 skipped、失败或无目标不会写入。
   */
  scope?: string[],
  /**
   * #666-B/缓存收敛 方案 A：转化写入后同步写回容量缓存键的可选回调。
   * route 层持有 env 时传入 (db, rec)，在 res.inserted 后触发 write-through，命中即读到实时计数。
   */
  onInserted?: (db: D1Database, rec: ConversionRecord) => Promise<void> | void,
  /** 可选账户币种与 FX 环境：与 postback 结算同口径填充 revenueAccount / payoutAccount。 */
  fx?: ImportFxContext,
): Promise<ImportResult> {
  const { errors, valid, duplicates } = validateImportBatch(rows, conversionTypes, dryRun);
  if (dryRun) return dryRunImportResult(db, valid, rows.length, errors);
  const write = await performImportWrites(db, valid, duplicates, conversionTypes, scope, onInserted, fx);
  return {
    dryRun: false,
    total: rows.length,
    valid: valid.length,
    inserted: write.inserted,
    skipped: write.skipped,
    failed: errors.length + write.writeFailed,
    errors: [...errors, ...write.errors],
  };
}

/** dryRun：只读去重后的实际已存在数汇总。 */
async function dryRunImportResult(
  db: D1Database,
  valid: Array<{ rec: ConversionRecord; row: number }>,
  total: number,
  errors: ImportError[],
): Promise<ImportResult> {
  const existing = await existingIds(
    db,
    valid.map((v) => v.rec.conversionId),
  );
  return {
    dryRun: true,
    total,
    valid: valid.length,
    inserted: 0,
    skipped: valid.filter((v) => existing.has(v.rec.conversionId)).length,
    failed: errors.length,
    errors,
  };
}

/** 实导入写循环：批量预取实体 + 统一 FX 换汇 + 逐行写转化与容量 write-through；失败计入 errors。 */
async function performImportWrites(
  db: D1Database,
  valid: Array<{ rec: ConversionRecord; row: number }>,
  duplicates: number,
  conversionTypes: ConversionType[],
  scope?: string[],
  onInserted?: (db: D1Database, rec: ConversionRecord) => Promise<void> | void,
  fx?: ImportFxContext,
): Promise<{ inserted: number; skipped: number; writeFailed: number; errors: ImportError[] }> {
  const errors: ImportError[] = [];
  let inserted = 0;
  let skipped = duplicates;
  let writeFailed = 0;
  const [{ campaigns, sources }] = await Promise.all([
    prefetchImportEntities(db, valid),
    applyImportFxSettlement(valid, fx),
  ]);
  for (const { rec, row } of valid) {
    try {
      const campaign = rec.campaignId ? (campaigns.get(rec.campaignId) ?? null) : null;
      const source = rec.sourceId ? (sources.get(rec.sourceId) ?? null) : null;
      const requests = buildPostbackRequests(rec, campaign, source, null, conversionTypes);
      const res = await writeConversion(db, rec, requests, conversionTypes);
      if (res.inserted) {
        inserted++;
        if (requests.length > 0) scope?.push(rec.conversionId);
        // #666-B/缓存收敛 方案 A：write-through 写回容量缓存（fire-and-forget，失败不影响导入）。
        if (onInserted && rec.offerId) {
          try {
            await onInserted(db, rec);
          } catch {
            /* 写回失败忽略 */
          }
        }
      } else skipped++;
    } catch (e: any) {
      writeFailed++;
      errors.push({
        row,
        conversionId: rec.conversionId,
        message: String(e?.message || "write failed"),
      });
    }
  }
  return { inserted, skipped, writeFailed, errors };
}
