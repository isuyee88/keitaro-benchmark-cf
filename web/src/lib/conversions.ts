import { apiFetch } from "./api";
import { csvCell } from "./csv";

// M4.1 转化明细契约（src/routes/conversions.ts）：复合游标 (before, before_id)。
export interface ConversionRow {
  id: number;
  conversionId: string;
  clickId: string;
  campaignId: string | null;
  offerId: string | null;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  status: "approved" | "rejected" | string;
  statusRaw: string;
  revenue: number;
  payout: number;
  createdAt: string;
  attributed: boolean;
}

export interface ConversionCursor {
  before: string;
  beforeId?: number;
}

export interface ConversionPage {
  rows: ConversionRow[];
  nextBefore: string | null;
  nextBeforeId: number | null;
}

export interface ConversionQueryArgs {
  sinceIso: string;
  cursor?: ConversionCursor;
  campaignId?: string;
  offerId?: string;
  status?: string;
  conversionId?: string;
  limit?: number;
}

interface RawConversionPage {
  ok: true;
  since: string;
  limit: number;
  rows: ConversionRow[];
  next_before: string | null;
  next_before_id?: number | null;
}

export async function fetchConversions(args: ConversionQueryArgs): Promise<ConversionPage> {
  const qs = new URLSearchParams({ since_iso: args.sinceIso });
  if (args.cursor?.before) qs.set("before", args.cursor.before);
  if (args.cursor?.beforeId != null) qs.set("before_id", String(args.cursor.beforeId));
  if (args.campaignId) qs.set("campaign_id", args.campaignId);
  if (args.offerId) qs.set("offer_id", args.offerId);
  if (args.status) qs.set("status", args.status);
  if (args.conversionId) qs.set("conversion_id", args.conversionId);
  if (args.limit) qs.set("limit", String(args.limit));
  const data = await apiFetch<RawConversionPage>(`/api/admin/conversions?${qs.toString()}`);
  return {
    rows: data.rows ?? [],
    nextBefore: data.next_before ?? null,
    nextBeforeId: data.next_before_id ?? null,
  };
}

export type ConversionColumnKey =
  | "createdAt"
  | "conversionId"
  | "clickId"
  | "campaignId"
  | "offerId"
  | "flowId"
  | "landingId"
  | "sourceId"
  | "status"
  | "revenue"
  | "payout"
  | "attributed";

export interface ConversionColumn {
  key: ConversionColumnKey;
  label: string;
  value: (r: ConversionRow) => string | number;
}

export function statusLabel(status: string): string {
  if (status === "approved") return "通过";
  if (status === "rejected") return "拒绝";
  return status || "—";
}

export const CONVERSION_COLUMNS: ConversionColumn[] = [
  { key: "createdAt", label: "时间", value: (r) => r.createdAt },
  { key: "conversionId", label: "Conversion ID", value: (r) => r.conversionId },
  { key: "clickId", label: "Click ID", value: (r) => r.clickId },
  { key: "campaignId", label: "Campaign", value: (r) => r.campaignId ?? "" },
  { key: "offerId", label: "Offer", value: (r) => r.offerId ?? "" },
  { key: "flowId", label: "Flow", value: (r) => r.flowId ?? "" },
  { key: "landingId", label: "Landing", value: (r) => r.landingId ?? "" },
  { key: "sourceId", label: "Source", value: (r) => r.sourceId ?? "" },
  { key: "status", label: "状态", value: (r) => statusLabel(r.status) },
  { key: "revenue", label: "收入", value: (r) => r.revenue.toFixed(2) },
  { key: "payout", label: "Payout", value: (r) => r.payout.toFixed(2) },
  { key: "attributed", label: "归因", value: (r) => (r.attributed ? "是" : "否") },
];

export const ALL_CONVERSION_COLUMN_KEYS = CONVERSION_COLUMNS.map((c) => c.key);

export const CONVERSION_COLUMNS_STORAGE_KEY = "conversionlog.columns.v1";

export function loadConversionColumns(): ConversionColumnKey[] {
  try {
    const raw = localStorage.getItem(CONVERSION_COLUMNS_STORAGE_KEY);
    if (!raw) return ALL_CONVERSION_COLUMN_KEYS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return ALL_CONVERSION_COLUMN_KEYS;
    const valid = parsed.filter((k): k is ConversionColumnKey => ALL_CONVERSION_COLUMN_KEYS.includes(k));
    return valid.length > 0 ? valid : ALL_CONVERSION_COLUMN_KEYS;
  } catch {
    return ALL_CONVERSION_COLUMN_KEYS;
  }
}

export function saveConversionColumns(cols: ConversionColumnKey[]): void {
  try {
    localStorage.setItem(CONVERSION_COLUMNS_STORAGE_KEY, JSON.stringify(cols));
  } catch {
    /* 隐私模式/配额满：不阻断表格 */
  }
}

export function conversionsToCsv(rows: ConversionRow[], columns: ConversionColumn[]): string {
  const head = columns.map((c) => csvCell(c.label)).join(",");
  const body = rows.map((r) => columns.map((c) => csvCell(c.value(r))).join(","));
  return [head, ...body].join("\n");
}
