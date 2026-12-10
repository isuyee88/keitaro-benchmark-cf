/** Versioned contract consumed by collection, API, filters and export adapters. */
// v4（#347 Phase 2）：d6 由 reserved 改为 globalUnique（global 层判重）；d7 仍 reserved。
// v3（#347）：d5 由 reserved 改为 streamUnique（stream 层判重）；d6/d7 仍 reserved（d6 留 global 层 Phase 2）。
// 旧读者不 SELECT double5/double6，无错读面；占据新槽位的版本递增按 AE 槽位纪律与 schema 演进文档同步，
// 防旧读者把新活跃位误读为 reserved 常量。
// #304（阶段1 影子期）不递增：仅在 b19 requestContext JSON 追加可选键 bot_reason[] / bot_score，
// 不改变任何 blob/double 槽位或语义（内容级 expand-only，旧读者忽略未知键即兼容）。
// v6（IP 信誉 B 阶段）：d9 = ip_score，d10 = blocked（正常点击 0）；b19 追加 ip_class/ip_proxy/ip_reason/ip_src。
// v7（输入/输出归一化与增量 double 槽位）：d11 = httpStatus，d12 = botScore，d13 = outboundActionCode；
//     b19 瘦身（移除冗余样板与 not_projected 噪音）；b20 扩至 6KB 并仅存 subId6-10 + 出站/追踪扩展字段。
// v8（#1187 真实用户分段耗时）：d14 = configMs，d15 = uniqueMs，d16 = capacityMs（口径与「0=未采集」见
//     src/lib/ae.ts ClickAnalyticsRow 注释）。只追加 double 槽位，不改写 d1–d13 / b1–b20。
export const CLICK_SCHEMA_VERSION = 8;
export const CLICK_BLOB_SOFT_LIMIT = 14 * 1024;
export const CLICK_BLOB_HARD_LIMIT = 16 * 1024;
export const CLICK_CONTEXT_MAX_BYTES = 6144;
export const CLICK_REQUEST_CONTEXT_MAX_BYTES = 4096;

export const OUTBOUND_ACTION_CODES: Record<string, number> = {
  redirect: 1,
  direct_redirect: 2,
  landing: 3,
  show_text: 4,
  show_html: 5,
  show_404: 6,
  do_nothing: 7,
  block_redirect: 8,
  blocked_404: 9,
};
export const OUTBOUND_ACTION_BY_CODE: Record<number, string> = Object.fromEntries(
  Object.entries(OUTBOUND_ACTION_CODES).map(([k, v]) => [v, k]),
);
export const CLICK_FIELDS = {
  subId1: { slot: 14, label: "Sub ID 1", filter: true },
  subId2: { slot: 15, label: "Sub ID 2", filter: true },
  subId3: { slot: 16, label: "Sub ID 3", filter: true },
  subId4: { slot: 17, label: "Sub ID 4", filter: true },
  subId5: { slot: 18, label: "Sub ID 5", filter: true },
  requestContext: { slot: 19, label: "Network context", filter: false },
  context: { slot: 20, label: "Client context", filter: false },
} as const;
export const CLICK_NETWORK_FILTERS = [
  "ip",
  "asn",
  "asOrganization",
  "colo",
  "region",
  "city",
  "timezone",
  "xRequestedWith",
] as const;
export const CLICK_CONTEXT_FILTERS = [
  "keyword",
  "searchEngine",
  "externalId",
  "adCampaignId",
  "creativeId",
  "outboundAction",
  "visitorCode",
] as const;
export const utf8Length = (value: string): number => new TextEncoder().encode(value).byteLength;
export function truncateUtf8(value: string, maximum: number): string {
  if (utf8Length(value) <= maximum) return value;
  let result = "";
  let bytes = 0;
  for (const char of value) {
    bytes += utf8Length(char);
    if (bytes > maximum) break;
    result += char;
  }
  return result;
}

export const CLICK_FIELD_LABELS: Record<string, string> = {
  ip: "IP address",
  asn: "ASN",
  asOrganization: "AS organization",
  colo: "Cloudflare node",
  region: "Region",
  city: "City",
  timezone: "IP timezone",
  xRequestedWith: "X-Requested-With",
  keyword: "Keyword",
  searchEngine: "Search engine",
  externalId: "External ID",
  adCampaignId: "Ad Campaign ID",
  creativeId: "Creative ID",
  outboundAction: "Outbound action",
  visitorCode: "Visitor code",
};
