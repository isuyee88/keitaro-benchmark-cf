/**
 * @module web/src/components/entity-list/types
 * Shared types, constants, and pure helper functions for MantineEntityList submodules.
 */
import type { ReconcileClassification } from "../../lib/bulk-group";
import type { BulkDeliveryReference, EntityName } from "../../lib/entities";
import type { ENTITY_UI } from "../../lib/entity-ui";
import i18n from "../../lib/i18n";
import type { Dim, LandingProgressionRow, ReportRow } from "../../lib/report";

/** Available page size options for the entity list pagination control. */
export const PAGE_SIZE_OPTIONS = [25, 50, 100, 250, 500, 1000];

/** Audit columns supported for server-side sorting across all entities. */
export const AUDIT_SORT_COLUMNS = ["id", "created_at", "updated_at"] as const;

/** Metric column keys that support server-side sorting on sources/networks. */
export const METRIC_SORT_COLUMNS = new Set([
  "sales",
  "leads",
  "rejected",
  "cpc",
  "clicks",
  "uniques",
  "conversions",
  "cr",
  "revenue",
  "reportPayout",
  "cost",
  "profit",
  "roi",
  "epc",
  "offers",
  // #491 Sources 补充运营列（bot/UC stream·global/per-status 收入；botShare 为派生比例不入排序）。
  "bots",
  "streamUniques",
  "globalUniques",
  "revenueSale",
  "revenueLead",
  "revenueRejected",
  "revenueTrash",
]);

/** Mapping from entity name to its corresponding report dimension key. */
export const REPORT_DIM: Partial<Record<EntityName, Dim>> = {
  campaigns: "campaignId",
  offers: "offerId",
  landings: "landingId",
  sources: "sourceId",
};

/** Maximum rows allowed for select-all and CSV export operations. */
export const EXPORT_MAX_ROWS = 5000;

/** Page size used when paginating through all entities for bulk/export operations. */
export const EXPORT_PAGE_SIZE = 250;

/** Default column widths keyed by column accessor. */
export const BASE_WIDTH_BY_KEY: Record<string, number> = {
  id: 72,
  name: 320,
  source: 150,
  flows: 84,
  clicks: 92,
  conversions: 88,
  cr: 92,
  revenue: 132,
  cost: 92,
  profit: 154,
  roi: 116,
  group: 140,
  uniques: 116,
  epc: 92,
  reportPayout: 104,
  sales: 82,
  leads: 82,
  rejected: 92,
  cpc: 82,
  lpViews: 96,
  lpClicks: 96,
  lpCtr: 92,
  avgDwellMs: 96,
  avgScrollPct: 108,
  scrollOffer1Rate: 112,
  interactiveRate: 104,
};

/** Supported bulk action types in the entity list. */
/** UI configuration specification for a single entity list page. */
export type EntityUiSpec = (typeof ENTITY_UI)[EntityName];

export type BulkAction = "assign" | "state" | "clone" | "delete";

/** Confirmation dialog request state for destructive or bulk actions. */
export interface PendingConfirm {
  title: string;
  message: string;
  tone: "default" | "danger";
  confirmLabel?: string;
  onConfirm: () => void;
}

/** Result summary state displayed after a bulk operation completes or is interrupted. */
export interface BulkResultState {
  updated: number;
  failed: Array<{ id: string; reason: string; references?: BulkDeliveryReference[] }>;
  error?: string;
  /** #538：本次批量动作类型（决定结果文案与确认语义）。 */
  action?: BulkAction;
  /** 分片中断后结果未知的对象（先只读对账）。 */
  unknown?: string[];
  /** 分片中断后尚未尝试的对象。 */
  untried?: string[];
  /** 未知项只读对账结果。 */
  reconciled?: ReconcileClassification;
  /** 本次确认时选定的目标组（对账必须用原目标，禁止按后来改动的下拉误判）。 */
  targetGroup?: string;
  /** clone 无法只读映射到新 ID：刷新列表后由用户显式确认。 */
  acknowledged?: boolean;
}

/** Persistent unresolved bulk state blocking duplicate submissions until reconciled. */
export interface UnresolvedBulkState {
  action: BulkAction;
  unknown: string[];
  untried: string[];
  target: string;
  /** state 动作的目标状态，只读对账按它比较。 */
  stateValue?: string;
  failed: Array<{ id: string; reason: string }>;
}

/** Dry-run or committed preview state for Offer CSV import. */
export interface ImportPreviewState {
  total: number;
  valid: number;
  skipped: Array<{ index: number; reason: string }>;
  failed: Array<{ index: number; reason: string }>;
}

/** Result preview state for bulk offer domain replacement. */
export interface ReplacePreviewState {
  applied: number;
  skipped: Array<{ id: string; reason: string }>;
}

/** Unresolved domain replacement state awaiting read-only reconciliation. */
export interface ReplaceUnresolvedState {
  ids: string[];
  host: string;
}

/** Progress counter for bulk offer domain replacement. */
export interface ReplaceProgressState {
  done: number;
  total: number;
}

/**
 * Translates an inline entity-list key with an English fallback.
 */
export function entityTr(key: string, defaultValue: string, values?: Record<string, unknown>): string {
  return i18n.t(key, { defaultValue, ...(values ?? {}) }) as string;
}

/**
 * Builds the merged stats map (dimension report + Landings LP progression) shared by table rendering and CSV export.
 */
export function buildEntityStats(
  statsRows: ReportRow[] | undefined,
  landingRows: Map<string, LandingProgressionRow> | undefined,
  name: EntityName,
): Map<string, ReportRow> {
  const map = new Map<string, ReportRow>();
  for (const row of statsRows ?? []) map.set(row.name, row);
  // #465：只增强已在列表中的 landing 的 LP 指标；不凭空造行（phantom 行会污染列表渲染）。
  if (name === "landings" && landingRows) {
    for (const [landingId, lp] of landingRows) {
      const existing = map.get(landingId);
      if (!existing) continue;
      map.set(landingId, {
        ...existing,
        lpViews: lp.lpViews,
        lpClicks: lp.lpClicks,
        lpCtr: lp.lpCtr ?? undefined,
      });
    }
  }
  return map;
}

/**
 * Returns the accessible aria-label for a sortable column header button.
 */
export function entitySortLabel(label: string, active: "asc" | "desc" | null): string {
  return active === "asc"
    ? i18n.t("ui.column.sortAsc", { label, defaultValue: `Sort by ${label} (ascending)` })
    : active === "desc"
      ? i18n.t("ui.column.sortDesc", { label, defaultValue: `Sort by ${label} (descending)` })
      : i18n.t("ui.column.sortBy", { label, defaultValue: `Sort by ${label}` });
}

/**
 * Parses Offer CSV text into normalized row objects using header aliases.
 */
const CSV_HEADER_ALIAS: Record<string, string> = {
  name: "name",
  "offer name": "name",
  url: "url",
  "offer url": "url",
  payout: "payout",
  currency: "currency",
  group: "group_name",
  "group name": "group_name",
  group_name: "group_name",
  network: "network_id",
  "network id": "network_id",
  network_id: "network_id",
  "offer type": "offer_type",
  offer_type: "offer_type",
  status: "status",
  notes: "notes",
};

function parseCsvRecords(text: string): string[][] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (const ch of normalized) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" && !quoted) {
      row.push(cell);
      cell = "";
      records.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    records.push(row);
  }
  return records;
}

export function parseCsvRows(text: string): Array<Record<string, string>> {
  const records = parseCsvRecords(text);
  const header = (records.shift() ?? []).map((name) => name.trim().toLowerCase());
  const out: Array<Record<string, string>> = [];
  for (const record of records) {
    if (record.length === 1 && record[0].trim() === "") continue;
    const object: Record<string, string> = {};
    for (let index = 0; index < record.length; index += 1) {
      const key = CSV_HEADER_ALIAS[header[index]];
      const value = key ? record[index].trim() : "";
      if (key && value) object[key] = value;
    }
    if (Object.keys(object).length > 0) out.push(object);
  }
  return out;
}

/**
 * Replaces the host of a URL while preserving its path and query string.
 */
export function replaceHost(url: string, host: string): string | null {
  try {
    const parsed = new URL(url);
    parsed.host = host;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Extracts the lowercase host from a URL string, or returns null if invalid.
 */
export function urlHost(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}
