import { apiFetch } from "./api";
import type { FilterRule } from "../../../shared/table-filters";
import { csvCell } from "./csv";
import { fmtDateTime, fmtMetricMoney } from "./report";
import { logDatePart, optionalLogColumns, type LogDimensionKey } from "./log-columns";
import { entityLabel } from "./entity-label";
import { CLICK_COLUMNS, type ClickColumnKey, type ClickRow } from "./clicks";
import type { ConversionContextState, ContextValue } from "../../../shared/click-context";
import { PRIVACY_DISABLED_REASON, type ConversionContextAvailability } from "../../../src/lib/conversion-context-view";

// M4.1 转化明细契约（src/routes/conversions.ts）：复合游标 (before, before_id)。
export interface ConversionRow {
  labels?: {
    campaign?: string;
    offer?: string;
    flow?: string;
    landing?: string;
    source?: string;
  };
  contextState?: ConversionContextState;
  /** #281 三态（有数据/未采集/不可用）：与 API 服务端语义一致。 */
  contextAvailability?: ConversionContextAvailability;
  /** #281 缺失原因：privacy_disabled=采集通道被隐私开关关闭；其余为 null。 */
  contextStateReason?: string | null;
  contextCapturedAt?: string | null;
  clickDatetime?: string | null;
  requestContext?: Record<string, ContextValue>;
  context?: Record<string, ContextValue>;
  clickDimensions?: Record<string, ContextValue>;
  subIds?: string[];
  id: number;
  conversionId: string;
  clickId: string;
  campaignId: string | null;
  offerId: string | null;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  status: "approved" | "rejected" | string;
  conversionType: string;
  statusRaw: string;
  revenue: number;
  payout: number;
  cost: number;
  currency: string;
  isUnique: boolean;
  createdAt: string;
  attributed: boolean;
}

export interface ConversionCursor {
  before: string;
  beforeId?: number;
}

export interface ConversionStatusObservation {
  id: number;
  fromStatus: string | null;
  fromConversionType: string | null;
  fromStatusRaw: string | null;
  toStatus: string;
  toConversionType: string;
  toStatusRaw: string;
  source: "postback" | "import" | "legacy_writer";
  observedAt: string;
}

export interface ConversionHistoryPage {
  ok: true;
  conversionId: string;
  rows: ConversionStatusObservation[];
  nextBeforeId: number | null;
}

export function fetchConversionHistory(id: number, beforeId?: number, signal?: AbortSignal) {
  const query = new URLSearchParams({ limit: "50" });
  if (beforeId !== undefined) query.set("before_id", String(beforeId));
  return apiFetch<ConversionHistoryPage>(`/api/admin/conversions/${id}/history?${query}`, { signal });
}

export interface ConversionPage {
  contextSnapshotIso?: string;
  rows: ConversionRow[];
  nextBefore: string | null;
  nextBeforeId: number | null;
}

export interface ConversionQueryArgs {
  /** Maintenance ID search; independent of saved report filter semantics. */
  idSearch?: string;
  contextSnapshotIso?: string;
  filters?: FilterRule[];
  sinceIso: string;
  untilIso?: string; // #53 可选窗口上界（左闭右开）
  cursor?: ConversionCursor;
  campaignId?: string;
  offerId?: string;
  status?: string;
  conversionId?: string;
  limit?: number;
  /** #141-B 服务端排序：API 白名单键（CONVERSION_SORT_COLUMNS）；给出即 OFFSET 分页（游标仅对默认排序有效）。 */
  sort?: string;
  order?: "asc" | "desc";
  offset?: number;
}

interface RawConversionPage {
  context_snapshot_iso?: string;
  ok: true;
  since: string;
  limit: number;
  rows: ConversionRow[];
  next_before: string | null;
  next_before_id?: number | null;
}

export async function fetchConversions(args: ConversionQueryArgs): Promise<ConversionPage> {
  const qs = new URLSearchParams({ since_iso: args.sinceIso });
  if (args.idSearch) qs.set("q", args.idSearch);
  if (args.contextSnapshotIso) qs.set("context_snapshot_iso", args.contextSnapshotIso);
  if (args.filters?.length) qs.set("filters", JSON.stringify(args.filters));
  if (args.untilIso) qs.set("until_iso", args.untilIso);
  if (args.cursor?.before) qs.set("before", args.cursor.before);
  if (args.cursor?.beforeId != null) qs.set("before_id", String(args.cursor.beforeId));
  if (args.campaignId) qs.set("campaign_id", args.campaignId);
  if (args.offerId) qs.set("offer_id", args.offerId);
  if (args.status) qs.set("status", args.status);
  if (args.conversionId) qs.set("conversion_id", args.conversionId);
  if (args.limit) qs.set("limit", String(args.limit));
  // #141-B：排序模式不游标分页，改发 sort/order/offset（服务端同名校验白名单）。
  if (args.sort) {
    qs.set("sort", args.sort);
    qs.set("order", args.order ?? "asc");
    if (args.offset) qs.set("offset", String(args.offset));
  }
  const data = await apiFetch<RawConversionPage>(`/api/admin/conversions?${qs.toString()}`);
  return {
    contextSnapshotIso: data.context_snapshot_iso,
    rows: data.rows ?? [],
    nextBefore: data.next_before ?? null,
    nextBeforeId: data.next_before_id ?? null,
  };
}

export type ConversionColumnKey =
  | LogDimensionKey
  | ClickColumnKey
  | "contextState"
  | "contextCapturedAt"
  | "ip"
  | "campaignEntityId"
  | "flowEntityId"
  | "networkId"
  | "country"
  | "state"
  | "city"
  | "os"
  | "browserLogo"
  | "connection"
  | "device"
  | "deviceModel"
  | "isBot"
  | "conversionId"
  | "campaignId"
  | "landingId"
  | "offerId"
  | "sourceId"
  | "createdAt"
  | "clickDatetime"
  | "revenue"
  | "payout"
  | "cost"
  | "currency"
  | "unique"
  | "status"
  | "clickId"
  | "flowId"
  | "statusRaw"
  | "attributed";

export interface ConversionColumn {
  key: ConversionColumnKey;
  label: string;
  /** true = D1 conversions 当前无此字段，UI 显示 —（F5/F7 补齐）。 */
  missing?: boolean;
  value: (r: ConversionRow) => string | number;
}

const STATUS_LABELS: Record<string, string> = {
  approved: "Approved",
  rejected: "Rejected",
  sale: "Sale",
  lead: "Lead",
  registration: "Registration",
  deposit: "Deposit",
  trash: "Trash",
  custom: "Custom",
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? (status || "—");
}

const DASH = "—";

const BASE_CONVERSION_COLUMNS: ConversionColumn[] = [
  { key: "conversionId", label: "Transaction ID (tid)", value: (r) => r.conversionId },
  { key: "campaignId", label: "Campaign", value: (r) => entityLabel(r.labels?.campaign, r.campaignId) },
  { key: "landingId", label: "Landing page", value: (r) => entityLabel(r.labels?.landing, r.landingId) },
  { key: "offerId", label: "Offer", value: (r) => entityLabel(r.labels?.offer, r.offerId) },
  { key: "sourceId", label: "Source", value: (r) => entityLabel(r.labels?.source, r.sourceId) },
  { key: "createdAt", label: "Date and time", value: (r) => fmtDateTime(r.createdAt) },
  {
    key: "clickDatetime",
    // #1538: rendered in the Settings → Main report timezone, so it must not claim UTC.
    label: "Click date and time",
    value: (r) => (r.clickDatetime ? fmtDateTime(r.clickDatetime) : DASH),
  },
  { key: "revenue", label: "Revenue", value: (r) => fmtMetricMoney(r.revenue, "revenue", r.currency) },
  { key: "status", label: "Conversion type", value: (r) => statusLabel(r.conversionType || r.status) },
  { key: "clickId", label: "Click UUID", value: (r) => r.clickId },
  { key: "flowId", label: "Flow", value: (r) => entityLabel(r.labels?.flow, r.flowId) },
  { key: "payout", label: "Payout", value: (r) => fmtMetricMoney(r.payout, "payout", r.currency) },
  { key: "cost", label: "Cost", value: (r) => fmtMetricMoney(r.cost, "cost", r.currency) },
  { key: "currency", label: "Currency", value: (r) => r.currency ?? "USD" },
  { key: "unique", label: "Unique", value: (r) => (r.isUnique ? "Yes" : "No") },
  { key: "statusRaw", label: "Status raw", value: (r) => r.statusRaw },
  { key: "attributed", label: "Attributed", value: (r) => (r.attributed ? "Yes" : "No") },
];

const CONTEXT_STATE_LABELS: Record<ConversionContextState, string> = {
  captured: "Linked to original click",
  pending: "Pending",
  not_linked: "Original click not linked",
  expired: "Outside online retention",
  unavailable: "Unavailable",
  legacy_unknown: "Historical data unavailable",
};

/** Visitor facts are adapted once; final conversion attribution stays in the base columns. */
export function originalClick(row: ConversionRow): ClickRow {
  const dimensions = row.clickDimensions ?? {};
  const text = (key: string) => (typeof dimensions[key] === "string" ? (dimensions[key] as string) : null);
  return {
    labels: row.labels,
    clickId: row.clickId,
    ts: row.contextCapturedAt ?? "",
    campaignId: row.campaignId ?? "",
    offerId: row.offerId ?? "",
    flowId: row.flowId,
    landingId: row.landingId,
    sourceId: row.sourceId,
    subId: null,
    country: text("country") ?? (typeof row.requestContext?.country === "string" ? row.requestContext.country : null),
    device: text("device"),
    os: text("os"),
    browser: text("browser"),
    referrer: text("referrer"),
    isBot: dimensions.isBot === true || dimensions.isBot === "true",
    isUnique: row.isUnique,
    requestContext: row.requestContext,
    context: row.context,
    subIds: row.subIds,
  };
}

const CONVERSION_COLUMN_CANDIDATES: ConversionColumn[] = [
  ...BASE_CONVERSION_COLUMNS,
  ...optionalLogColumns<ConversionRow>(BASE_CONVERSION_COLUMNS, {
    eventType: () => "Conversion",
    landingPageId: (r) => entityLabel(r.labels?.landing, r.landingId),
    offerEntityId: (r) => entityLabel(r.labels?.offer, r.offerId),
    trafficSourceId: (r) => entityLabel(r.labels?.source, r.sourceId),
    year: (r) => logDatePart(r.createdAt, "year"),
    month: (r) => logDatePart(r.createdAt, "month"),
    day: (r) => logDatePart(r.createdAt, "day"),
    hour: (r) => logDatePart(r.createdAt, "hour"),
  }),
  { key: "campaignEntityId", label: "Camp. ID", value: (r) => entityLabel(r.labels?.campaign, r.campaignId) },
  { key: "flowEntityId", label: "Flow ID", value: (r) => entityLabel(r.labels?.flow, r.flowId) },
  {
    key: "contextState",
    label: "Visitor context",
    value: (r) => {
      // #281 隐私开关关闭时，缺失快照不会再来：如实标注为「采集被隐私关闭」，而非 pending。
      if (r.contextStateReason === PRIVACY_DISABLED_REASON) return "Collection disabled (privacy)";
      return CONTEXT_STATE_LABELS[r.contextState ?? "legacy_unknown"] ?? "Unavailable";
    },
  },
  {
    key: "contextCapturedAt",
    // #1538: same displayed clock as the primary time column.
    label: "Click captured at",
    value: (r) => (r.contextCapturedAt ? fmtDateTime(r.contextCapturedAt) : DASH),
  },
  // 点击日志已移除 X-Requested-With（直接点击恒为空值）；转化日志仍展示原始点击抓到的该字段。
  {
    key: "requestedWith",
    label: "X-Requested-With",
    value: (r) => {
      if (r.contextState !== "captured") return DASH;
      const raw = r.context?.xRequestedWith ?? r.requestContext?.xRequestedWith;
      return typeof raw === "string" && raw.trim() !== "" && raw !== "—" ? raw : DASH;
    },
  },
  ...CLICK_COLUMNS.filter(
    (column) =>
      !BASE_CONVERSION_COLUMNS.some((base) => base.key === column.key || base.label === column.label) &&
      column.key !== "isUnique",
  ).map((column): ConversionColumn => ({
    ...column,
    value: (row) => {
      if (row.contextState !== "captured") return DASH;
      if (
        column.key === "isBot" &&
        typeof row.clickDimensions?.isBot !== "boolean" &&
        !["true", "false"].includes(String(row.clickDimensions?.isBot))
      )
        return DASH;
      return column.value(originalClick(row));
    },
  })),
];
export const CONVERSION_COLUMNS = CONVERSION_COLUMN_CANDIDATES.reduce<ConversionColumn[]>((columns, column) => {
  // Captured readers replace shared catalog placeholders, retaining their display position.
  const existing = columns.findIndex((candidate) => candidate.key === column.key || candidate.label === column.label);
  if (existing < 0) return [...columns, column];
  if (!columns[existing].missing || column.missing) return columns;
  return columns.map((candidate, index) => (index === existing ? column : candidate));
}, []);

export const DEFAULT_CONVERSION_COLUMNS: ConversionColumnKey[] = [
  "conversionId",
  "clickId",
  "campaignId",
  "landingId",
  "offerId",
  "sourceId",
  "createdAt",
  "revenue",
  "status",
  "contextState",
];

export const ALL_CONVERSION_COLUMN_KEYS = CONVERSION_COLUMNS.map((c) => c.key);

export const CONVERSION_COLUMNS_STORAGE_KEY = "conversionlog.columns.v2";

// #141-B 可排序列（= 服务端 CONVERSION_SORT_COLUMNS 覆盖的非 missing 基础列；派生/诊断列不进）。
// URL 与 API 统一用服务端白名单键；两个 UI 键与服务端不同名，经转换表映射：
// unique→isUnique（响应字段名）、status→conversionType（该列显示 conversion_type||status，按类型列排序才与展示一致）。
const UI_SORT_KEY_BY_COLUMN: Partial<Record<ConversionColumnKey, string>> = {
  unique: "isUnique",
  status: "conversionType",
};
export const CONVERSION_SORTABLE_KEYS: readonly ConversionColumnKey[] = [
  "conversionId",
  "clickId",
  "campaignId",
  "offerId",
  "flowId",
  "landingId",
  "sourceId",
  "createdAt",
  "revenue",
  "payout",
  "cost",
  "currency",
  "unique",
  "status",
  "statusRaw",
  "attributed",
];

/** UI 列键 → 服务端排序白名单键；不可排序列返回 null。 */
export function conversionSortKey(column: ConversionColumnKey): string | null {
  if (!CONVERSION_SORTABLE_KEYS.includes(column)) return null;
  return UI_SORT_KEY_BY_COLUMN[column] ?? column;
}

export function loadConversionColumns(): ConversionColumnKey[] {
  try {
    const raw = localStorage.getItem(CONVERSION_COLUMNS_STORAGE_KEY);
    if (!raw) return DEFAULT_CONVERSION_COLUMNS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_CONVERSION_COLUMNS;
    const migrated = parsed.map((key) => (key === "subId" ? "clickId" : key));
    const valid = [
      ...new Set(migrated.filter((k): k is ConversionColumnKey => ALL_CONVERSION_COLUMN_KEYS.includes(k))),
    ];
    return valid.length > 0 ? valid : DEFAULT_CONVERSION_COLUMNS;
  } catch {
    return DEFAULT_CONVERSION_COLUMNS;
  }
}

export function saveConversionColumns(cols: ConversionColumnKey[]): void {
  try {
    localStorage.setItem(CONVERSION_COLUMNS_STORAGE_KEY, JSON.stringify(cols));
  } catch {
    /* 隐私模式/配额满：不阻断表格 */
  }
}

/** #1549 CSV 表头策略：始终使用规范英文源 label（与服务端导出/机器消费一致），屏幕列名由 `log.col.*` 本地化。 */
export function conversionsToCsv(rows: ConversionRow[], columns: ConversionColumn[]): string {
  const head = columns.map((c) => csvCell(c.label)).join(",");
  const body = rows.map((r) => columns.map((c) => csvCell(c.value(r))).join(","));
  // RFC 4180：记录分隔符统一 CRLF——单元格内可含转义换行，LF 分隔会让记录边界有歧义。
  return [head, ...body].join("\r\n");
}
