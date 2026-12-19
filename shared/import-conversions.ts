/**
 * @module shared/import-conversions
 * Row-level validation and deterministic conversion ID derivation for CSV/bulk conversion imports.
 */
// Pure import contract shared by browser preflight and server validation.
import { normalizeCurrency, normalizeUnique, parseMoney } from "./conversion-input";

/** Row-level validation error produced during conversion import. */
export interface ImportError {
  /** 文件内数据行号（1 起，不含表头）。 */
  row: number;
  conversionId: string;
  field?: string;
  message: string;
}

/** Optional i18n resolver for import validation error messages. */
export type ImportLabelResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

function importMessage(
  t: ImportLabelResolver | undefined,
  key: string,
  fallback: string,
  values?: Record<string, unknown>,
): string {
  return t ? t(`importConversions.error.${key}`, fallback, values) : fallback;
}

/** Normalized and validated conversion record ready for persistence. */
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

function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Conversion ID 可选：缺省时按 clickId + status 派生稳定键，保证重复导入仍幂等。 */
export function deriveImportConversionId(clickId: string, status?: string): string {
  const statusKey = (status ?? "").trim().toLowerCase() || "sale";
  const natural = `auto:${clickId}:${statusKey}`;
  return natural.length <= MAX_ID ? natural : `auto:${stableHash(natural)}`;
}

function str(v: unknown, max: number): string | null {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  return s.length <= max ? s : null;
}

/** 单行校验；返回 record 或首条错误（每行只报一个字段，减少噪音）。 */
export function validateImportRow(
  raw: unknown,
  row: number,
  t?: ImportLabelResolver,
): { rec: ValidatedImportRecord } | { error: ImportError } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: { row, conversionId: "", message: importMessage(t, "rowNotObject", "row must be an object") } };
  }
  const r = raw as Record<string, unknown>;
  const parsedConversionId = str(r.conversionId, MAX_ID);
  const clickId = str(r.clickId, MAX_CLICK_ID);
  const status = str(r.status, MAX_STATUS);
  const campaignId = str(r.campaignId, MAX_ID);
  const offerId = str(r.offerId, MAX_ID);
  const flowId = str(r.flowId, MAX_ID);
  const landingId = str(r.landingId, MAX_ID);
  const sourceId = str(r.sourceId, MAX_ID);

  if (!clickId) {
    return {
      error: {
        row,
        conversionId: parsedConversionId ?? "",
        field: "clickId",
        message: importMessage(t, "clickIdRequired", "Click ID / Sub ID is required (max 512)"),
      },
    };
  }
  const conversionId = parsedConversionId || deriveImportConversionId(clickId, status || undefined);
  for (const [field, value] of [
    ["campaignId", campaignId],
    ["offerId", offerId],
    ["flowId", flowId],
    ["landingId", landingId],
    ["sourceId", sourceId],
    ["status", status],
  ] as const) {
    if (value === null) {
      return {
        error: {
          row,
          conversionId,
          field,
          message: importMessage(t, "fieldString", `${field} must be a string`, { field }),
        },
      };
    }
  }
  const revenueMissing =
    r.revenue === undefined || r.revenue === null || (typeof r.revenue === "string" && r.revenue.trim() === "");
  if (revenueMissing) {
    return {
      error: {
        row,
        conversionId,
        field: "revenue",
        message: importMessage(t, "revenueRequired", "revenue is required"),
      },
    };
  }
  const revenue = parseMoney(r.revenue);
  const payout = parseMoney(r.payout);
  const cost = parseMoney(r.cost);
  // #346：负值合法（rejected 扣回对冲，Keitaro 口径），parseMoney 只挡非有限数与超界值。
  if (revenue === null)
    return {
      error: {
        row,
        conversionId,
        field: "revenue",
        message: importMessage(t, "revenueFinite", "revenue must be a finite number within ±1e12"),
      },
    };
  if (payout === null)
    return {
      error: {
        row,
        conversionId,
        field: "payout",
        message: importMessage(t, "payoutFinite", "payout must be a finite number within ±1e12"),
      },
    };
  if (cost === null)
    return {
      error: {
        row,
        conversionId,
        field: "cost",
        message: importMessage(t, "costFinite", "cost must be a finite number within ±1e12"),
      },
    };
  const currency = normalizeCurrency(r.currency);
  if (currency === null) {
    return {
      error: {
        row,
        conversionId,
        field: "currency",
        message: importMessage(t, "currencyIso", "currency must be ISO-4217 (3 letters)"),
      },
    };
  }
  const isUnique = normalizeUnique(r.isUnique);
  if (isUnique === null) {
    return {
      error: {
        row,
        conversionId,
        field: "isUnique",
        message: importMessage(t, "uniqueBoolean", "isUnique must be boolean"),
      },
    };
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
