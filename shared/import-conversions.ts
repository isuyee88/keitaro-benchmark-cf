// Pure import contract shared by browser preflight and server validation.
import { normalizeCurrency, normalizeUnique, parseMoney } from "./conversion-input";

export interface ImportError {
  /** 文件内数据行号（1 起，不含表头）。 */
  row: number;
  conversionId: string;
  field?: string;
  message: string;
}

export interface ValidatedImportRecord {
  conversionId: string;
  clickId: string;
  campaignId?: string;
  offerId?: string;
  flowId?: string;
  landingId?: string;
  sourceId?: string;
  status?: string;
  revenue: number;
  payout: number;
  cost: number;
  currency: string;
  isUnique: boolean;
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
export function validateImportRow(raw: unknown, row: number): { rec: ValidatedImportRecord } | { error: ImportError } {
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
  // #346：负值合法（rejected 扣回对冲，Keitaro 口径），parseMoney 只挡非有限数与超界值。
  if (revenue === null)
    return { error: { row, conversionId, field: "revenue", message: "revenue must be a finite number within ±1e12" } };
  if (payout === null)
    return { error: { row, conversionId, field: "payout", message: "payout must be a finite number within ±1e12" } };
  if (cost === null)
    return { error: { row, conversionId, field: "cost", message: "cost must be a finite number within ±1e12" } };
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
