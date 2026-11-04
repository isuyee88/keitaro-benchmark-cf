import { apiFetch } from "./api";

// G6 点击明细契约（src/routes/clicks.ts）：复合游标 (before, beforeId) → 同秒并列不漏行。
export interface ClickRow {
  ts: string;
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  country: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  isBot: boolean;
  isUnique: boolean;
}

export interface ClickCursor {
  before: string;
  beforeId?: string;
}

export interface ClickPage {
  rows: ClickRow[];
  nextBefore: string | null;
  nextBeforeId: string | null;
}

export interface ClickQueryArgs {
  sinceIso: string;
  cursor?: ClickCursor;
  campaignId?: string;
  offerId?: string;
  country?: string;
  limit?: number;
}

interface RawClickPage {
  ok: true;
  since: string;
  limit: number;
  rows: ClickRow[];
  next_before: string | null;
  next_before_id?: string | null;
}

export async function fetchClicks(args: ClickQueryArgs): Promise<ClickPage> {
  const qs = new URLSearchParams({ since_iso: args.sinceIso });
  if (args.cursor?.before) qs.set("before", args.cursor.before);
  if (args.cursor?.beforeId) qs.set("before_id", args.cursor.beforeId);
  if (args.campaignId) qs.set("campaign_id", args.campaignId);
  if (args.offerId) qs.set("offer_id", args.offerId);
  if (args.country) qs.set("country", args.country);
  if (args.limit) qs.set("limit", String(args.limit));
  const data = await apiFetch<RawClickPage>(`/api/admin/clicks?${qs.toString()}`);
  return {
    rows: data.rows ?? [],
    nextBefore: data.next_before ?? null,
    nextBeforeId: data.next_before_id ?? null,
  };
}

export type ClickColumnKey =
  | "ts"
  | "clickId"
  | "campaignId"
  | "offerId"
  | "flowId"
  | "landingId"
  | "sourceId"
  | "country"
  | "device"
  | "os"
  | "browser"
  | "isBot"
  | "isUnique";

export interface ClickColumn {
  key: ClickColumnKey;
  label: string;
  value: (r: ClickRow) => string | number;
}

export const CLICK_COLUMNS: ClickColumn[] = [
  { key: "ts", label: "时间", value: (r) => r.ts },
  { key: "clickId", label: "Click ID", value: (r) => r.clickId },
  { key: "campaignId", label: "Campaign", value: (r) => r.campaignId },
  { key: "offerId", label: "Offer", value: (r) => r.offerId },
  { key: "flowId", label: "Flow", value: (r) => r.flowId ?? "" },
  { key: "landingId", label: "Landing", value: (r) => r.landingId ?? "" },
  { key: "sourceId", label: "Source", value: (r) => r.sourceId ?? "" },
  { key: "country", label: "国家", value: (r) => r.country ?? "" },
  { key: "device", label: "设备", value: (r) => r.device ?? "" },
  { key: "os", label: "OS", value: (r) => r.os ?? "" },
  { key: "browser", label: "浏览器", value: (r) => r.browser ?? "" },
  { key: "isBot", label: "Bot", value: (r) => (r.isBot ? "是" : "否") },
  { key: "isUnique", label: "唯一", value: (r) => (r.isUnique ? "是" : "否") },
];

export const ALL_COLUMN_KEYS = CLICK_COLUMNS.map((c) => c.key);

export const COLUMNS_STORAGE_KEY = "clicklog.columns.v1";

export function loadVisibleColumns(): ClickColumnKey[] {
  try {
    const raw = localStorage.getItem(COLUMNS_STORAGE_KEY);
    if (!raw) return ALL_COLUMN_KEYS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return ALL_COLUMN_KEYS;
    const valid = parsed.filter((k): k is ClickColumnKey => ALL_COLUMN_KEYS.includes(k));
    return valid.length > 0 ? valid : ALL_COLUMN_KEYS;
  } catch {
    return ALL_COLUMN_KEYS;
  }
}

export function saveVisibleColumns(cols: ClickColumnKey[]): void {
  try {
    localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(cols));
  } catch {
    /* 隐私模式/配额满：不阻断表格 */
  }
}

function csvCell(v: string | number): string {
  let s = String(v);
  // 防 CSV 公式注入：Excel/Sheets 会把 = + - @ 开头的单元格当公式执行。
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** 导出与表头一致的 CSV：列集合由调用方传入（= 当前可见列）。 */
export function clicksToCsv(rows: ClickRow[], columns: ClickColumn[]): string {
  const head = columns.map((c) => csvCell(c.label)).join(",");
  const body = rows.map((r) => columns.map((c) => csvCell(c.value(r))).join(","));
  return [head, ...body].join("\n");
}
