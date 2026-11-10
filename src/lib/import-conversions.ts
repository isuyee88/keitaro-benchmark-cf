// import-conversions.ts —— Maintenance → Import conversions 的服务端批量写。
// 契约：一次请求 ≤200 行；逐行校验 → 逐行幂等写（conversion_id 唯一，重复行 skipped）。
// dryRun 只校验不写：文件内重复 conversion_id 报 error，库中已存在计 skipped。
// 大文件由前端分片（每片 200 行）串行调用，避免 Worker 单请求超时/子请求上限。
import type { D1Database } from "@cloudflare/workers-types";

import { normalizeCurrency, normalizeUnique, parseMoney } from "./conversion-input";
import { writeConversion, type ConversionOutboxRequest, type ConversionRecord } from "./conversions";
import { buildPostbackRequests, type CampaignEntity, type NetworkEntity, type SourceEntity } from "./postback-outbound";
import { normalizeConversionStatus, type ConversionType } from "./settings";

export interface ImportError {
  /** 文件内数据行号（1 起，不含表头）。 */
  row: number;
  conversionId: string;
  field?: string;
  message: string;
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

const MAX_ID = 128;
const MAX_CLICK_ID = 512;
const MAX_STATUS = 64;

function str(v: unknown, max: number): string | null {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  return s.length <= max ? s : null;
}

/** 单行校验；返回 record 或首条错误（每行只报一个字段，减少噪音）。 */
export function validateImportRow(raw: unknown, row: number): { rec: ConversionRecord } | { error: ImportError } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: { row, conversionId: "", message: "row must be an object" } };
  }
  const r = raw as Record<string, unknown>;
  const conversionId = str(r.conversionId, MAX_ID);
  const clickId = str(r.clickId, MAX_CLICK_ID);
  const status = str(r.status, MAX_STATUS);
  const campaignId = str(r.campaignId, MAX_ID);
  const offerId = str(r.offerId, MAX_ID);
  const flowId = str(r.flowId, MAX_ID);
  const landingId = str(r.landingId, MAX_ID);
  const sourceId = str(r.sourceId, MAX_ID);

  if (!conversionId) {
    return { error: { row, conversionId: "", field: "conversionId", message: "conversionId is required (max 128)" } };
  }
  if (!clickId) {
    return { error: { row, conversionId, field: "clickId", message: "clickId is required (max 512)" } };
  }
  for (const [field, value] of [
    ["campaignId", campaignId],
    ["offerId", offerId],
    ["flowId", flowId],
    ["landingId", landingId],
    ["sourceId", sourceId],
    ["status", status],
  ] as const) {
    if (value === null) {
      return { error: { row, conversionId, field, message: `${field} must be a string` } };
    }
  }
  const revenue = parseMoney(r.revenue);
  const payout = parseMoney(r.payout);
  const cost = parseMoney(r.cost);
  if (revenue === null)
    return { error: { row, conversionId, field: "revenue", message: "revenue must be a non-negative number" } };
  if (payout === null)
    return { error: { row, conversionId, field: "payout", message: "payout must be a non-negative number" } };
  if (cost === null)
    return { error: { row, conversionId, field: "cost", message: "cost must be a non-negative number" } };
  const currency = normalizeCurrency(r.currency);
  if (currency === null) {
    return { error: { row, conversionId, field: "currency", message: "currency must be ISO-4217 (3 letters)" } };
  }
  const isUnique = normalizeUnique(r.isUnique);
  if (isUnique === null) {
    return { error: { row, conversionId, field: "isUnique", message: "isUnique must be boolean" } };
  }

  return {
    rec: {
      conversionId,
      clickId,
      campaignId: campaignId || undefined,
      offerId: offerId || undefined,
      flowId: flowId || undefined,
      landingId: landingId || undefined,
      sourceId: sourceId || undefined,
      status: status || undefined,
      revenue,
      payout,
      cost,
      currency,
      isUnique,
    },
  };
}

/** D1 绑定参数上限保守取 50（官方单查询上限 100，留余量）。 */
const ID_CHUNK = 50;

async function postbackRequestsFor(db: D1Database, rec: ConversionRecord): Promise<ConversionOutboxRequest[]> {
  const [campaign, source, network] = await Promise.all([
    rec.campaignId
      ? db.prepare("SELECT id, s2s_postbacks FROM campaigns WHERE id = ?").bind(rec.campaignId).first<CampaignEntity>()
      : Promise.resolve(null),
    rec.sourceId
      ? db.prepare("SELECT id, s2s_postback FROM sources WHERE id = ?").bind(rec.sourceId).first<SourceEntity>()
      : Promise.resolve(null),
    rec.offerId
      ? db
          .prepare(
            "SELECT n.id, n.postback_url, n.offer_parameters FROM networks n JOIN offers o ON o.network_id = n.id WHERE o.id = ?",
          )
          .bind(rec.offerId)
          .first<NetworkEntity>()
      : Promise.resolve(null),
  ]);
  return buildPostbackRequests(rec, campaign, source, network);
}

async function existingIds(db: D1Database, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    const res = await db
      .prepare(`SELECT conversion_id AS id FROM conversions WHERE conversion_id IN (${placeholders})`)
      .bind(...chunk)
      .all<{ id: string }>();
    for (const row of res.results ?? []) found.add(String(row.id));
  }
  return found;
}

export async function importConversions(
  db: D1Database,
  rows: unknown[],
  dryRun: boolean,
  conversionTypes: ConversionType[] = [],
): Promise<ImportResult> {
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

  if (dryRun) {
    const existing = await existingIds(
      db,
      valid.map((v) => v.rec.conversionId),
    );
    return {
      dryRun: true,
      total: rows.length,
      valid: valid.length,
      inserted: 0,
      skipped: valid.filter((v) => existing.has(v.rec.conversionId)).length,
      failed: errors.length,
      errors,
    };
  }

  const invalid = errors.length;
  let inserted = 0;
  let skipped = duplicates;
  let writeFailed = 0;
  for (const { rec, row } of valid) {
    try {
      const requests = await postbackRequestsFor(db, rec);
      const res = await writeConversion(db, rec, requests, conversionTypes);
      if (res.inserted) inserted++;
      else skipped++;
    } catch (e: any) {
      writeFailed++;
      errors.push({
        row,
        conversionId: rec.conversionId,
        message: String(e?.message || "write failed"),
      });
    }
  }

  return {
    dryRun: false,
    total: rows.length,
    valid: valid.length,
    inserted,
    skipped,
    failed: invalid + writeFailed,
    errors,
  };
}
