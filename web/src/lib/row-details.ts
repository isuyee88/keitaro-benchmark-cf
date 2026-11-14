// #287 行详情映射：把 Click/Conversion 行投影为详情弹层字段，纯函数、无 React 依赖。
// 三态契约（docs/evidence-gallery-implementation-2026-11-13.md V17）：
//   value       = 已采集且有值，展示原始值
//   empty       = 该数据源已采集但该字段为空 → "—"（无数据，不伪造）
//   pending     = 转化上下文尚未采集（contextState=pending）→ "Pending"（未采集）
//   unavailable = 该列在可用性目录之外（schema 未采集）→ "Not available"（不可用）
import { CLICK_COLUMNS } from "./clicks";
import type { ClickRow } from "./clicks";
import type { ConversionRow } from "./conversions";

export type DetailFieldState = "value" | "empty" | "pending" | "unavailable";

export const DETAIL_STATE_TEXT: Record<Exclude<DetailFieldState, "value">, string> = {
  empty: "—",
  pending: "Pending",
  unavailable: "Not available",
};

export interface DetailField {
  key: string;
  label: string;
  state: DetailFieldState;
  /** 仅 state=value 时为展示文本；其余三态由 DETAIL_STATE_TEXT 决定。 */
  value?: string;
}

export interface DetailSection {
  title: string;
  fields: DetailField[];
}

const DASH = "—";

/** 文本归一：null/undefined/空串/NaN 统一视为"无数据"（empty）。 */
const text = (value: unknown): string | null => {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return null;
};

const field = (key: string, label: string, raw: unknown, forced?: DetailFieldState): DetailField => {
  if (forced)
    return { key, label, state: forced, value: DETAIL_STATE_TEXT[forced as Exclude<DetailFieldState, "value">] };
  const value = text(raw);
  return value == null ? { key, label, state: "empty", value: DASH } : { key, label, state: "value", value };
};

/** CLICK_COLUMNS 中标记 missing 的列 = AE schema 未采集 → 详情中不可用。 */
const CLICK_UNAVAILABLE_KEYS = new Set(CLICK_COLUMNS.filter((c) => c.missing).map((c) => c.key));

const rc = (row: ClickRow, key: string): unknown => row.requestContext?.[key];
const cx = (row: ClickRow, key: string): unknown => row.context?.[key] ?? row.requestContext?.[key];
const subId = (row: ClickRow, index: number): unknown => {
  const values = row.subIds ?? (Array.isArray(row.context?.subIds) ? row.context.subIds : []);
  return values?.[index];
};

export function clickDetailSections(row: ClickRow): DetailSection[] {
  const boolText = (value: boolean): string => (value ? "Yes" : "No");
  return [
    {
      title: "General",
      fields: [
        field("eventType", "Event type", "Click"),
        field("clickId", "Click UUID", row.clickId),
        field("ts", "Date and time (UTC)", row.ts),
        field("campaignId", "Campaign ID", row.campaignId),
        field("offerId", "Offer ID", row.offerId),
        field("flowId", "Flow ID", row.flowId),
        field("landingId", "Landing page ID", row.landingId),
        field("sourceId", "Source ID", row.sourceId),
        field("referrer", "Referrer", row.referrer),
        field("cost", "Cost", typeof row.cost === "number" ? row.cost : null),
        field("isBot", "Bot", boolText(row.isBot)),
        field("isUnique", "Unique (campaign)", boolText(row.isUnique)),
      ],
    },
    {
      title: "Geo & device",
      fields: [
        field("ip", "IP", rc(row, "ip")),
        field("asn", "ASN", rc(row, "asn")),
        field("asOrganization", "AS organization", rc(row, "asOrganization")),
        field("city", "City", rc(row, "city")),
        field("region", "State/region", rc(row, "region")),
        field("country", "Country", row.country),
        field("device", "Device type", row.device),
        field("os", "OS", row.os),
        field("browser", "Browser", row.browser),
        field("deviceModel", "Device model", rc(row, "deviceModel")),
      ],
    },
    {
      title: "Sub IDs",
      // 十槽 Sub ID：数组内空位=已采集但为空（empty），不整体降级。
      fields: Array.from({ length: 10 }, (_, i) => field(`subId${i + 1}`, `Sub ID ${i + 1}`, subId(row, i))),
    },
    {
      title: "Request",
      fields: [
        field("userAgent", "User agent", cx(row, "userAgent")),
        field("xRequestedWith", "X-Requested-With", cx(row, "xRequestedWith")),
        field("searchEngine", "Search engine", cx(row, "searchEngine")),
        field("keyword", "Keyword", cx(row, "keyword")),
        field("acceptLanguage", "Language", rc(row, "acceptLanguage")),
        // 可用性目录之外的列（networkId/connection 等）固定不可用，不伪造值。
        ...[...CLICK_UNAVAILABLE_KEYS].map((key) =>
          field(key, key === "networkId" ? "Affiliate Network" : "Connection type", null, "unavailable"),
        ),
      ],
    },
  ];
}

/** 转化行：上下文字段可用性取决于 contextState（captured 才有访客事实）。 */
function conversionContextState(row: ConversionRow): DetailFieldState {
  if (row.contextState === "pending") return "pending";
  if (row.contextState && row.contextState !== "captured") return "unavailable";
  return "value";
}

export function conversionDetailSections(row: ConversionRow): DetailSection[] {
  const ctx = conversionContextState(row);
  const dims = row.clickDimensions ?? {};
  // clickDimensions 值域为 ContextValue（string|number|boolean），原样透传给三态归一。
  const dim = (key: string): unknown => dims[key];
  // captured 时上下文来自原始点击；其余状态一律按三态标注，不回退展示转发行自身字段冒充点击事实。
  const clickField = (key: string, label: string, raw: unknown): DetailField =>
    ctx === "value" ? field(key, label, raw) : field(key, label, null, ctx);
  const currency = row.currency || "USD";
  const money = (value: number): string => `${value.toFixed(2)} ${currency}`;
  return [
    {
      title: "General",
      fields: [
        field("eventType", "Event type", "Conversion"),
        field("conversionId", "Event id", row.conversionId),
        field("createdAt", "Date and time (UTC)", row.createdAt),
        field("campaignId", "Campaign ID", row.campaignId),
        field("offerId", "Offer ID", row.offerId),
        field("flowId", "Flow ID", row.flowId),
        field("landingId", "Landing page ID", row.landingId),
        field("sourceId", "Source ID", row.sourceId),
        field("conversionType", "Conversion type", row.conversionType || row.status),
        field("statusRaw", "Status raw", row.statusRaw),
        field("revenue", "Revenue", money(row.revenue)),
        field("payout", "Payout", money(row.payout)),
        field("cost", "Cost", money(row.cost)),
        field("attributed", "Attributed", row.attributed ? "Yes" : "No"),
        field(
          "contextState",
          "Visitor context",
          row.contextState === "pending" ? "Pending" : (row.contextState ?? null),
        ),
        field(
          "contextCapturedAt",
          "Click captured at (UTC)",
          row.contextCapturedAt && ctx === "value" ? row.contextCapturedAt : null,
          row.contextCapturedAt ? undefined : ctx === "pending" ? "pending" : "empty",
        ),
      ],
    },
    {
      title: "Original click",
      fields: [
        field("clickId", "Click UUID", row.clickId),
        clickField("country", "Country", dim("country")),
        clickField("device", "Device type", dim("device")),
        clickField("os", "OS", dim("os")),
        clickField("browser", "Browser", dim("browser")),
        clickField("isBot", "Bot", typeof dims.isBot === "boolean" ? (dims.isBot ? "Yes" : "No") : null),
      ],
    },
    {
      title: "Geo & network",
      fields: [
        clickField("ip", "IP", row.requestContext?.ip),
        clickField("asn", "ASN", row.requestContext?.asn),
        clickField("asOrganization", "AS organization", row.requestContext?.asOrganization),
        clickField("city", "City", row.requestContext?.city),
        clickField("region", "State/region", row.requestContext?.region),
      ],
    },
    {
      title: "Sub IDs",
      fields: Array.from({ length: 10 }, (_, i) => {
        const raw = row.subIds?.[i];
        return ctx === "value"
          ? field(`subId${i + 1}`, `Sub ID ${i + 1}`, raw)
          : field(`subId${i + 1}`, `Sub ID ${i + 1}`, null, ctx);
      }),
    },
  ];
}
