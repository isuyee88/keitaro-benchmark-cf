// import-conversions.ts —— Maintenance → Import conversions 的服务端批量写。
// 契约：一次请求 ≤200 行；逐行校验 → 逐行幂等写（conversion_id 唯一，重复行 skipped）。
// dryRun 只校验不写：文件内重复 conversion_id 报 error，库中已存在计 skipped。
// 大文件由前端分片（每片 200 行）串行调用，避免 Worker 单请求超时/子请求上限。
import type { D1Database } from "@cloudflare/workers-types";
import { queryAll, queryOne } from "../infra/db";

import { validateImportRow, type ImportError } from "../../shared/import-conversions";
export { validateImportRow, type ImportError } from "../../shared/import-conversions";
import { writeConversion, type ConversionOutboxRequest } from "./conversions";
import type { ConversionRecord } from "./conversions";
import { buildPostbackRequests, loadSourcePostback, type CampaignEntity } from "./postback-outbound";
import { normalizeConversionStatus, type ConversionType } from "./settings";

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

async function postbackRequestsFor(
  db: D1Database,
  rec: ConversionRecord,
  conversionTypes: ConversionType[],
): Promise<ConversionOutboxRequest[]> {
  const [campaign, source] = await Promise.all([
    rec.campaignId
      ? queryOne<CampaignEntity>(db, "SELECT id, s2s_postbacks FROM campaigns WHERE id = ?", [rec.campaignId])
      : Promise.resolve(null),
    rec.sourceId ? loadSourcePostback(db, rec.sourceId) : Promise.resolve(null),
  ]);
  return buildPostbackRequests(rec, campaign, source, null, conversionTypes);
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
): Promise<ImportResult> {
  const { errors, valid, duplicates } = validateImportBatch(rows, conversionTypes, dryRun);
  if (dryRun) return dryRunImportResult(db, valid, rows.length, errors);
  const write = await performImportWrites(db, valid, duplicates, conversionTypes, scope, onInserted);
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

/** 实导入写循环：每行写转化 + 容量 write-through；失败计入 errors。 */
async function performImportWrites(
  db: D1Database,
  valid: Array<{ rec: ConversionRecord; row: number }>,
  duplicates: number,
  conversionTypes: ConversionType[],
  scope?: string[],
  onInserted?: (db: D1Database, rec: ConversionRecord) => Promise<void> | void,
): Promise<{ inserted: number; skipped: number; writeFailed: number; errors: ImportError[] }> {
  const errors: ImportError[] = [];
  let inserted = 0;
  let skipped = duplicates;
  let writeFailed = 0;
  for (const { rec, row } of valid) {
    try {
      const requests = await postbackRequestsFor(db, rec, conversionTypes);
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
