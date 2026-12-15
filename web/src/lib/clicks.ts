import { apiFetch } from "./api";
import type { FilterRule } from "../../../shared/table-filters";
import type { ContextValue } from "../../../shared/click-context";
import { csvCell } from "./csv";
import { fmtDateTime, fmtMetricMoney } from "./report";
import { logDatePart, optionalLogColumns, type LogDimensionKey } from "./log-columns";
import { entityLabel } from "./entity-label";

// G6 点击明细契约（src/routes/clicks.ts）：复合游标 (before, beforeId) → 同秒并列不漏行。
export interface ClickRow {
  labels?: {
    campaign?: string;
    offer?: string;
    flow?: string;
    landing?: string;
    source?: string;
  };
  ts: string;
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  subId: string | null;
  country: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  isBot: boolean;
  isUnique: boolean;
  referrer?: string | null;
  cost?: number;
  requestContext?: Record<string, ContextValue>;
  context?: Record<string, unknown>;
  subIds?: string[];
  subId1?: string;
  subId2?: string;
  subId3?: string;
  subId4?: string;
  subId5?: string;
  schemaVersion?: number;
  httpStatus?: number;
  botScore?: number;
  workerMs?: number;
  outboundAction?: string;
}

export interface ClickCursor {
  before: string;
  beforeId?: string;
}

export interface ClickPage {
  rows: ClickRow[];
  nextBefore: string | null;
  nextBeforeId: string | null;
  /** #35：服务端排序模式下 hasNext 的唯一依据（cursor 模式与 nextBefore 等价）。 */
  hasMore: boolean;
}

export interface ClickQueryArgs {
  /** Maintenance ID search; independent of saved report filter semantics. */
  idSearch?: string;
  filters?: FilterRule[];
  sinceIso: string;
  cursor?: ClickCursor;
  /** #35 服务端排序：sort=白名单键；order 默认 asc；offset 与 untilIso 仅排序模式使用。 */
  sort?: string;
  order?: "asc" | "desc";
  offset?: number;
  untilIso?: string;
  campaignId?: string;
  offerId?: string;
  country?: string;
  subId?: string;
  limit?: number;
}

export interface RawClickPage {
  ok: true;
  since: string;
  limit: number;
  rows: ClickRow[];
  has_more?: boolean;
  next_before: string | null;
  next_before_id?: string | null;
}

export function normalizeClickPage(data: RawClickPage): ClickPage {
  return {
    rows: data.rows ?? [],
    nextBefore: data.next_before ?? null,
    nextBeforeId: data.next_before_id ?? null,
    hasMore: data.has_more ?? data.next_before != null,
  };
}

export async function fetchClicks(args: ClickQueryArgs): Promise<ClickPage> {
  const qs = new URLSearchParams({ since_iso: args.sinceIso });
  if (args.idSearch) qs.set("q", args.idSearch);
  if (args.filters?.length) qs.set("filters", JSON.stringify(args.filters));
  if (args.untilIso) qs.set("until_iso", args.untilIso);
  if (args.cursor?.before) qs.set("before", args.cursor.before);
  if (args.cursor?.beforeId) qs.set("before_id", args.cursor.beforeId);
  if (args.sort) {
    qs.set("sort", args.sort);
    if (args.order) qs.set("order", args.order);
    if (typeof args.offset === "number") qs.set("offset", String(args.offset)); // 0 也是合法偏移，显式携带
  }
  if (args.untilIso) qs.set("until_iso", args.untilIso);
  if (args.campaignId) qs.set("campaign_id", args.campaignId);
  if (args.offerId) qs.set("offer_id", args.offerId);
  if (args.country) qs.set("country", args.country);
  if (args.subId) qs.set("sub_id", args.subId);
  if (args.limit) qs.set("limit", String(args.limit));
  const data = await apiFetch<RawClickPage>(`/api/admin/clicks?${qs.toString()}`);
  return normalizeClickPage(data);
}

/** 参考 Click log 默认 20 列；AE 未采集的列显式标记 missing，不伪造值。 */
export type ClickColumnKey =
  | LogDimensionKey
  | "asn"
  | "asOrganization"
  | "colo"
  | "timezone"
  | "continent"
  | "postalCode"
  | "httpProtocol"
  | "tlsVersion"
  | "tlsCipher"
  | "clientTcpRtt"
  | "clientQuicRtt"
  | "edgeDeliveryRate"
  | "secFetchMode"
  | "secFetchDest"
  | "secFetchSite"
  | "inboundUrl"
  | "httpStatus"
  | "creativeId"
  | "currency"
  | "cfRay"
  | "ipSource"
  | "ipClass"
  | "ipScore"
  | "botScore"
  | "workerMs"
  | "isEuCountry"
  | "workerVersion"
  | "browserLogo"
  | "clickId"
  | "ts"
  | "ip"
  | "campaignId"
  | "flowId"
  | "landingId"
  | "offerId"
  | "sourceId"
  | "networkId"
  | "country"
  | "state"
  | "city"
  | "os"
  | "browser"
  | "connection"
  | "device"
  | "deviceModel"
  | "isBot"
  | "isUnique";

export interface ClickColumn {
  key: ClickColumnKey;
  label: string;
  /** true = 当前 AE schema 未采集，UI 显示 —（F7 补齐）。 */
  missing?: boolean;
  value: (r: ClickRow) => string | number;
}

const DASH = "—";
const capturedText = (value: unknown): string =>
  typeof value === "string" && value !== ""
    ? value
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : DASH;
const network = (row: ClickRow, key: string) => capturedText(row.requestContext?.[key]);
const domainFromInbound = (row: ClickRow): string => {
  const direct = context(row, "domain");
  if (direct !== DASH) return direct;
  const inbound = row.context?.inboundUrl;
  if (typeof inbound === "string" && inbound) {
    try {
      return new URL(inbound).hostname || DASH;
    } catch {
      return DASH;
    }
  }
  return DASH;
};
const context = (row: ClickRow, key: string) => capturedText(row.context?.[key] ?? row.requestContext?.[key]);
const subIdValue = (row: ClickRow, index: number) => {
  const values = row.subIds ?? (Array.isArray(row.context?.subIds) ? row.context.subIds : []);
  return capturedText(values[index]);
};

const DEFAULT_COLUMNS: ClickColumn[] = [
  { key: "clickId", label: "Click UUID", value: (r) => r.clickId },
  { key: "ts", label: "Date and time", value: (r) => fmtDateTime(r.ts) },
  { key: "ip", label: "IP", value: (r) => network(r, "ip") },
  { key: "campaignId", label: "Camp. ID", value: (r) => entityLabel(r.labels?.campaign, r.campaignId) },
  { key: "flowId", label: "Flow ID", value: (r) => entityLabel(r.labels?.flow, r.flowId) },
  { key: "landingId", label: "Landing page", value: (r) => entityLabel(r.labels?.landing, r.landingId) },
  { key: "offerId", label: "Offer", value: (r) => entityLabel(r.labels?.offer, r.offerId) },
  { key: "sourceId", label: "Source", value: (r) => entityLabel(r.labels?.source, r.sourceId) },
  { key: "subId1", label: "Sub ID 1", value: (r) => subIdValue(r, 0) },
  { key: "cost", label: "Cost", value: (r) => (r.cost == null ? DASH : fmtMetricMoney(r.cost, "cost")) },
  { key: "country", label: "Country flag", value: (r) => r.country ?? "" },
  { key: "state", label: "State/region", value: (r) => network(r, "region") },
  { key: "city", label: "City", value: (r) => network(r, "city") },
  { key: "os", label: "OS Logo", value: (r) => r.os ?? "" },
  { key: "browser", label: "Browser", value: (r) => r.browser ?? "" },
  { key: "device", label: "Device type", value: (r) => r.device ?? "" },
  { key: "deviceModel", label: "Device model", value: (r) => network(r, "deviceModel") },
  { key: "isBot", label: "Bot", value: (r) => (r.isBot ? "Yes" : "No") },
  { key: "isUnique", label: "UC (campaign)", value: (r) => (r.isUnique ? "1" : "0") },
];

export const DEFAULT_CLICK_COLUMNS: ClickColumnKey[] = DEFAULT_COLUMNS.map((c) => c.key);

// 点击日志精简掉无法从点击事件采集的静态分组/联盟网络列及普通点击恒为空的 X-Requested-With；
// 转化日志仍保留完整维度（含原始点击数据里的 requestedWith 等）。
const CLICK_OMITTED_DIMENSIONS = [
  "requestedWith",
  "campaignGroup",
  "campaignGroupId",
  "landingGroup",
  "landingGroupId",
  "offerGroup",
  "offerGroupId",
  "affiliateNetworkId",
  "domainGroup",
  "domainGroupId",
] as const;

export const CLICK_COLUMNS: ClickColumn[] = [
  ...DEFAULT_COLUMNS,
  ...optionalLogColumns<ClickRow>(
    DEFAULT_COLUMNS,
    {
      ...Object.fromEntries(
        Array.from({ length: 10 }, (_, index) => [`subId${index + 1}`, (r: ClickRow) => subIdValue(r, index)]),
      ),
      campaignName: (r) => entityLabel(r.labels?.campaign, r.campaignId),
      flowName: (r) => entityLabel(r.labels?.flow, r.flowId),
      site: (r) => context(r, "site"),
      searchEngine: (r) => context(r, "searchEngine"),
      keyword: (r) => context(r, "keyword"),
      visitorCode: (r) => context(r, "visitorCode"),
      adCampaignId: (r) => context(r, "adCampaignId"),
      externalId: (r) => context(r, "externalId"),
      mobileOperator: (r) => network(r, "mobileOperator"),
      isp: (r) => network(r, "asOrganization"),
      userAgent: (r) => context(r, "userAgent"),
      language: (r) => network(r, "acceptLanguage"),
      eventType: () => "Click",
      landingPageId: (r) => entityLabel(r.labels?.landing, r.landingId),
      offerEntityId: (r) => entityLabel(r.labels?.offer, r.offerId),
      trafficSourceId: (r) => entityLabel(r.labels?.source, r.sourceId),
      referrer: (r) => r.referrer ?? "—",
      cost: (r) => (r.cost == null ? "—" : fmtMetricMoney(r.cost, "cost")),
      countryName: (r) => r.country ?? "—",
      operatingSystem: (r) => r.os ?? "—",
      osVersion: (r) => context(r, "osVersion"),
      browserVersion: (r) => context(r, "browserVersion"),
      domain: (r) => domainFromInbound(r),
      year: (r) => logDatePart(r.ts, "year"),
      month: (r) => logDatePart(r.ts, "month"),
      day: (r) => logDatePart(r.ts, "day"),
      hour: (r) => logDatePart(r.ts, "hour"),
    },
    { omit: CLICK_OMITTED_DIMENSIONS },
  ),
  ...(
    [
      ["asn", "ASN"],
      ["asOrganization", "AS organization"],
      ["colo", "Cloudflare edge"],
      ["timezone", "IP timezone"],
      ["continent", "Continent"],
      ["postalCode", "Postal code"],
      ["httpProtocol", "HTTP protocol"],
      ["tlsVersion", "TLS version"],
      ["tlsCipher", "TLS cipher"],
      ["clientTcpRtt", "Client TCP RTT"],
      ["clientQuicRtt", "Client QUIC RTT"],
      ["edgeDeliveryRate", "Edge delivery rate"],
      ["cfRay", "CF Ray"],
      ["ipSource", "IP source"],
    ] as const
  ).map(([key, label]) => ({ key, label, value: (r: ClickRow) => network(r, key) })),
  {
    key: "workerMs",
    label: "Worker ms",
    value: (r: ClickRow) => (r.workerMs != null ? `${r.workerMs} ms` : DASH),
  },
  // 出站行为字段：复用原 secFetch* 槽位（向后兼容旧记录/测试），展示采取的措施、Offer 网址与最终去向网址。
  {
    key: "secFetchMode",
    label: "Outbound action",
    value: (r) => {
      if (r.outboundAction) return r.outboundAction;
      const action = context(r, "outboundAction");
      return action !== DASH ? action : network(r, "secFetchMode");
    },
  },
  {
    key: "secFetchDest",
    label: "Offer URL",
    value: (r) => {
      const url = context(r, "offerUrl");
      return url !== DASH ? url : network(r, "secFetchDest");
    },
  },
  {
    key: "secFetchSite",
    label: "Destination URL",
    value: (r) => {
      const url = context(r, "destinationUrl");
      return url !== DASH ? url : network(r, "secFetchSite");
    },
  },
  { key: "inboundUrl", label: "Request URL", value: (r) => context(r, "inboundUrl") },
  {
    key: "httpStatus",
    label: "HTTP status",
    value: (r) => (r.httpStatus != null && r.httpStatus > 0 ? String(r.httpStatus) : DASH),
  },
  { key: "creativeId", label: "Creative ID", value: (r) => context(r, "creativeId") },
  { key: "currency", label: "Currency", value: (r) => context(r, "currency") },
  { key: "ipClass", label: "IP reputation", value: (r) => network(r, "ip_class") },
  { key: "ipScore", label: "IP score", value: (r) => network(r, "ip_score") },
  {
    key: "botScore",
    label: "Bot score",
    value: (r) => (r.botScore != null ? String(r.botScore) : network(r, "bot_score")),
  },
  {
    key: "isEuCountry",
    label: "EU country",
    value: (r) => {
      const raw = r.requestContext?.isEuCountry;
      return raw === true ? "Yes" : raw === false ? "No" : DASH;
    },
  },
  { key: "workerVersion", label: "Worker version", value: (r) => context(r, "workerVersion") },
  { key: "browserLogo", label: "Browser logo", value: (r) => r.browser ?? "—" },
];
export const ALL_COLUMN_KEYS = CLICK_COLUMNS.map((c) => c.key);

/** #35 服务端可排序列（= 非 missing 列，与后端 CLICK_SORT_COLUMNS 一一对应；missing 列无值不可排序）。 */
export const CLICK_SORTABLE_KEYS: readonly ClickColumnKey[] = [
  ...DEFAULT_COLUMNS.filter((c) => !c.missing && !["ip", "state", "city", "deviceModel"].includes(c.key)).map(
    (c) => c.key,
  ),
  // subId1 与 cost 已进 DEFAULT_COLUMNS（上方派生），此处只补其余可选可排序列。
  "subId2",
  "subId3",
  "subId4",
  "subId5",
  "referrer",
  "workerMs",
];

export const COLUMNS_STORAGE_KEY = "clicklog.columns.v3";
const LEGACY_COLUMNS_KEY = "clicklog.columns.v2";

function normalizeColumnKeys(parsed: unknown): ClickColumnKey[] {
  if (!Array.isArray(parsed)) return [];
  const migrated = parsed.map((key) => (key === "subId" ? "clickId" : key));
  return [...new Set(migrated.filter((k): k is ClickColumnKey => ALL_COLUMN_KEYS.includes(k)))];
}

export function loadVisibleColumns(): ClickColumnKey[] {
  try {
    const raw = localStorage.getItem(COLUMNS_STORAGE_KEY);
    if (raw) {
      const valid = normalizeColumnKeys(JSON.parse(raw));
      return valid.length > 0 ? valid : DEFAULT_CLICK_COLUMNS;
    }
    // v2 → v3：保留用户已选列，追加默认新增的 Sub ID 1 与 Cost（不重置自定义顺序）。
    const legacy = localStorage.getItem(LEGACY_COLUMNS_KEY);
    if (legacy) {
      const valid = normalizeColumnKeys(JSON.parse(legacy));
      const base = valid.length > 0 ? valid : [...DEFAULT_CLICK_COLUMNS];
      for (const key of ["subId1", "cost"] as ClickColumnKey[]) {
        if (!base.includes(key)) base.push(key);
      }
      localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(base));
      return base;
    }
    return DEFAULT_CLICK_COLUMNS;
  } catch {
    return DEFAULT_CLICK_COLUMNS;
  }
}

export function saveVisibleColumns(cols: ClickColumnKey[]): void {
  try {
    localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(cols));
  } catch {
    /* 隐私模式/配额满：不阻断表格 */
  }
}

/** 导出与表头一致的 CSV：列集合由调用方传入（= 当前可见列）。
 * #1549 CSV 表头策略：始终使用 `column.label` 的规范英文源文案（与屏幕本地化标签解耦，服务端固定列导出同口径），
 * 因此导出调用方必须传入原始 CLICK_COLUMNS 而非本地化后的显示列；见 log-labels.test.ts。 */
export function clicksToCsv(rows: ClickRow[], columns: ClickColumn[]): string {
  const head = columns.map((c) => csvCell(c.label)).join(",");
  const body = rows.map((r) => columns.map((c) => csvCell(c.value(r))).join(","));
  // RFC 4180：记录分隔符统一 CRLF——单元格内可含转义换行，LF 分隔会让记录边界有歧义。
  return [head, ...body].join("\r\n");
}
