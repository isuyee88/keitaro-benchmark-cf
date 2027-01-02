// entity-ui.ts —— 对象线（M6.3）列表/编辑器配置。
// 只描述“参考布局怎么排”，不改变后端字段契约；未采集能力显式标记 disabled/gap。
import type { EntityName } from "./entities";
import type { Dim } from "./report";

export type MetricKey =
  | "sales"
  | "leads"
  | "rejected"
  | "cpc"
  | "offers"
  | "clicks"
  | "uniques"
  | "conversions"
  | "cr"
  | "revenue"
  | "payout"
  | "cost"
  | "profit"
  | "roi"
  | "epc"
  | "ttbAvg"
  | "lpViews"
  | "lpClicks"
  | "lpCtr"
  | "avgDwellMs"
  | "avgScrollPct"
  | "scrollOffer1Rate"
  | "interactiveRate"
  // #491 Sources 补充运营列。
  | "bots"
  | "streamUniques"
  | "globalUniques"
  | "revenueSale"
  | "revenueLead"
  | "revenueRejected"
  | "revenueTrash"
  | "botShare"
  | "ttfbP75"
  | "lcpP75"
  | "clsP75"
  | "inpP75"
  | "fcpP75"
  | "rumSamples";

export interface ListColumn {
  key: string;
  label: string;
  kind?: "id" | "name" | "text" | "count";
  metric?: MetricKey;
  align?: "left" | "right";
  defaultVisible?: boolean;
  /** 表头 tooltip（覆盖默认的 label 提示）；用于说明列口径而非改列名。 */
  hint?: string;
}

export interface ToolbarFilter {
  key: "source" | "group" | "network" | "state" | "dns";
  label: string;
  enabled?: boolean;
  options?: string[];
}

export interface EntityUi {
  createLabel: string;
  createTitle: string;
  editTitle: string;
  help: string;
  searchPlaceholder: string;
  groups?: boolean;
  range?: boolean;
  defaultPageSize?: number;
  dim?: Dim;
  filters: ToolbarFilter[];
  columns: ListColumn[];
  tabs?: string[];
  /** 布局标签（E3 单一真相）：#1148 起全部对象实体均为整页编辑器——
   *  sources/networks/domains/groups 标 "page"（EntityEditor 尾部 PAGE_EDITOR_ENTITIES 分支），
   *  offers/flows 标 "fullpage"，landings 标 "landing"，campaigns 标 "campaign"。
   *  "modal" 仅作历史回退标签保留（EntityEditor 尾部 modal 分支守卫），当前无实体使用。 */
  editor: "modal" | "campaign" | "landing" | "fullpage" | "page";
  submitLabel: string;
}

const STATE_OPTIONS = ["active", "paused", "archived"];

const MICRO_CONVERSION_COLUMNS: ListColumn[] = [
  { key: "lpClicks", label: "LP clicks", metric: "lpClicks", align: "right" },
  { key: "lpCtr", label: "LP CTR", metric: "lpCtr", align: "right" },
  { key: "avgScrollPct", label: "Scroll depth", metric: "avgScrollPct", align: "right" },
  { key: "avgDwellMs", label: "Avg dwell", metric: "avgDwellMs", align: "right", defaultVisible: false },
  {
    key: "scrollOffer1Rate",
    label: "Offer #1 reach",
    metric: "scrollOffer1Rate",
    align: "right",
    defaultVisible: false,
  },
  { key: "interactiveRate", label: "Interactive", metric: "interactiveRate", align: "right", defaultVisible: false },
];

const CWV_COLUMNS: ListColumn[] = [
  { key: "ttfbP75", label: "TTFB P75 (ms)", metric: "ttfbP75", align: "right", defaultVisible: false },
  { key: "lcpP75", label: "LCP P75 (ms)", metric: "lcpP75", align: "right", defaultVisible: false },
  { key: "clsP75", label: "CLS P75", metric: "clsP75", align: "right", defaultVisible: false },
  { key: "inpP75", label: "INP P75 (ms)", metric: "inpP75", align: "right", defaultVisible: false },
  { key: "fcpP75", label: "FCP P75 (ms)", metric: "fcpP75", align: "right", defaultVisible: false },
];

export const ENTITY_UI: Record<EntityName, EntityUi> = {
  campaigns: {
    createLabel: "Create",
    createTitle: "Create Campaign",
    editTitle: "Campaign",
    help: "How to work with campaigns?",
    searchPlaceholder: "Search...",
    groups: true,
    range: true,
    dim: "campaignId",
    filters: [
      { key: "source", label: "All sources", enabled: true },
      { key: "group", label: "All groups", enabled: true },
      { key: "state", label: "All states", enabled: true, options: ["active", "inactive"] },
    ],
    columns: [
      { key: "id", label: "ID", kind: "id" },
      { key: "name", label: "Name", kind: "name" },
      { key: "source", label: "Source" },
      { key: "flows", label: "Flows", kind: "count", align: "right", defaultVisible: false },
      { key: "clicks", label: "Clicks", metric: "clicks", align: "right" },
      ...MICRO_CONVERSION_COLUMNS,
      { key: "conversions", label: "Conv.", metric: "conversions", align: "right" },
      { key: "cr", label: "CR (sales)", metric: "cr", align: "right", defaultVisible: false },
      { key: "revenue", label: "Revenue (confirmed)", metric: "revenue", align: "right" },
      { key: "cost", label: "Cost", metric: "cost", align: "right" },
      { key: "profit", label: "Profit/Loss (confirmed)", metric: "profit", align: "right" },
      { key: "roi", label: "ROI (confirmed)", metric: "roi", align: "right" },
      { key: "group", label: "Group" },
      { key: "uniques", label: "UC (campaign)", metric: "uniques", align: "right", defaultVisible: false },
      { key: "epc", label: "EPC", metric: "epc", align: "right", defaultVisible: false },
      { key: "reportPayout", label: "Payout", metric: "payout", align: "right", defaultVisible: false },
      { key: "sales", label: "Sales", metric: "sales", align: "right", defaultVisible: false },
      { key: "leads", label: "Leads", metric: "leads", align: "right", defaultVisible: false },
      { key: "rejected", label: "Rejected", metric: "rejected", align: "right", defaultVisible: false },
      { key: "cpc", label: "CPC", metric: "cpc", align: "right", defaultVisible: false },
      ...CWV_COLUMNS,
    ],
    tabs: ["General", "Lists", "Tracking", "Parameters", "S2S postbacks", "Notes"],
    editor: "campaign",
    submitLabel: "Save",
  },
  offers: {
    createLabel: "Create",
    createTitle: "Create Offer",
    editTitle: "Offer",
    help: "How to work with offers?",
    searchPlaceholder: "Search...",
    groups: true,
    range: true,
    defaultPageSize: 250,
    dim: "offerId",
    filters: [
      { key: "group", label: "All groups", enabled: true },
      { key: "network", label: "All affiliate networks", enabled: true },
      { key: "state", label: "All states", enabled: true, options: STATE_OPTIONS },
    ],
    columns: [
      { key: "id", label: "ID", kind: "id" },
      { key: "name", label: "Name", kind: "name" },
      // #464：归属列（Group/Country/Aff. Network）对齐 Keitaro 默认呈现。
      { key: "group_name", label: "Group", kind: "text" },
      { key: "country", label: "Country", kind: "text" },
      { key: "network_id", label: "Aff. Network", kind: "text" },
      { key: "capacity", label: "Capacity", kind: "text", defaultVisible: false },
      { key: "clicks", label: "Clicks", metric: "clicks", align: "right" },
      { key: "cost", label: "Cost", metric: "cost", align: "right" },
      { key: "leads", label: "Leads", metric: "leads", align: "right", defaultVisible: false },
      { key: "sales", label: "Sales", metric: "sales", align: "right" },
      { key: "rejected", label: "Rejected", metric: "rejected", align: "right", defaultVisible: false },
      { key: "revenue", label: "Revenue", metric: "revenue", align: "right" },
      { key: "profit", label: "Profit/Loss", metric: "profit", align: "right" },
      { key: "cr", label: "CR", metric: "cr", align: "right", defaultVisible: false },
      { key: "uniques", label: "UC (campaign)", metric: "uniques", align: "right", defaultVisible: false },
      { key: "roi", label: "ROI", metric: "roi", align: "right" },
      { key: "epc", label: "EPC", metric: "epc", align: "right" },
      { key: "conversions", label: "Conv.", metric: "conversions", align: "right", defaultVisible: false },
      { key: "reportPayout", label: "Payout", metric: "payout", align: "right", defaultVisible: false },
      { key: "cpc", label: "CPC", metric: "cpc", align: "right", defaultVisible: false },
    ],
    tabs: ["Main", "Settings", "Values", "Notes"],
    editor: "fullpage",
    submitLabel: "Create",
  },
  landings: {
    createLabel: "Create",
    createTitle: "Create Landing Page",
    editTitle: "Landing Page",
    help: "How to work with landing pages?",
    searchPlaceholder: "Search...",
    groups: true,
    range: true,
    defaultPageSize: 250,
    dim: "landingId",
    filters: [
      { key: "group", label: "All groups", enabled: true },
      // 0029 对齐 epic（#144）：state 字段已存在（active/paused/archived），过滤器启用。
      { key: "state", label: "All states", enabled: true, options: ["active", "paused", "archived"] },
    ],
    columns: [
      { key: "id", label: "ID", kind: "id" },
      { key: "name", label: "Name", kind: "name" },
      // #144 P3：landing 关联 offer 计数（服务端派生，列表注入）。
      { key: "offer_count", label: "Offers", align: "right", defaultVisible: false },
      // #465：落地页专属指标——LP views 与 LP clicks 来自 progression AE（landing_view /
      // offer_visit + fromLanding），LP CTR = 100 * LP clicks / LP views（docs/progression-metrics.md）。
      ...MICRO_CONVERSION_COLUMNS,
      { key: "clicks", label: "Clicks", metric: "clicks", align: "right" },
      { key: "conversions", label: "Conv.", metric: "conversions", align: "right" },
      { key: "cr", label: "CR", metric: "cr", align: "right" },
      { key: "epc", label: "EPC (confirmed)", metric: "epc", align: "right" },
      { key: "revenue", label: "Revenue", metric: "revenue", align: "right" },
      { key: "cost", label: "Cost", metric: "cost", align: "right" },
      { key: "profit", label: "Profit/Loss", metric: "profit", align: "right" },
      { key: "roi", label: "ROI", metric: "roi", align: "right" },
      { key: "uniques", label: "UC (campaign)", metric: "uniques", align: "right", defaultVisible: false },
      { key: "reportPayout", label: "Payout", metric: "payout", align: "right", defaultVisible: false },
      { key: "sales", label: "Sales", metric: "sales", align: "right", defaultVisible: false },
      { key: "leads", label: "Leads", metric: "leads", align: "right", defaultVisible: false },
      { key: "rejected", label: "Rejected", metric: "rejected", align: "right", defaultVisible: false },
      { key: "cpc", label: "CPC", metric: "cpc", align: "right", defaultVisible: false },
      ...CWV_COLUMNS,
    ],
    editor: "landing",
    submitLabel: "Save",
  },
  sources: {
    createLabel: "Create",
    createTitle: "Create Source",
    editTitle: "Source",
    help: "How to work with traffic sources?",
    searchPlaceholder: "Search...",
    range: true,
    dim: "sourceId",
    filters: [{ key: "state", label: "All states", enabled: true, options: STATE_OPTIONS }],
    columns: [
      { key: "id", label: "ID", kind: "id" },
      { key: "name", label: "Name", kind: "name" },
      { key: "clicks", label: "Clicks", metric: "clicks", align: "right" },
      { key: "cost", label: "Cost", metric: "cost", align: "right" },
      { key: "leads", label: "Leads", metric: "leads", align: "right" },
      { key: "sales", label: "Sales", metric: "sales", align: "right" },
      { key: "rejected", label: "Rejected", metric: "rejected", align: "right" },
      { key: "revenue", label: "Revenue", metric: "revenue", align: "right" },
      { key: "profit", label: "Profit/Loss", metric: "profit", align: "right" },
      { key: "conversions", label: "Conv.", metric: "conversions", align: "right" },
      { key: "cr", label: "CR", metric: "cr", align: "right" },
      { key: "roi", label: "ROI (confirmed)", metric: "roi", align: "right" },
      { key: "epc", label: "EPC (confirmed)", metric: "epc", align: "right" },
      { key: "cpc", label: "CPC", metric: "cpc", align: "right" },
      { key: "uniques", label: "UC (campaign)", metric: "uniques", align: "right", defaultVisible: false },
      { key: "ttbAvg", label: "Worker avg (ms)", metric: "ttbAvg", align: "right", defaultVisible: false },
      { key: "reportPayout", label: "Payout", metric: "payout", align: "right", defaultVisible: false },
      // #491 Sources 补充运营列（CF 原生 Bot 可见性 / 三层 UC / per-status 收入），默认收起防横溢。
      { key: "bots", label: "Bots", metric: "bots", align: "right", defaultVisible: false },
      { key: "botShare", label: "Bot share", metric: "botShare", align: "right", defaultVisible: false },
      { key: "streamUniques", label: "UC (stream)", metric: "streamUniques", align: "right", defaultVisible: false },
      { key: "globalUniques", label: "UC (global)", metric: "globalUniques", align: "right", defaultVisible: false },
      { key: "revenueSale", label: "Revenue (sale)", metric: "revenueSale", align: "right", defaultVisible: false },
      { key: "revenueLead", label: "Revenue (lead)", metric: "revenueLead", align: "right", defaultVisible: false },
      {
        key: "revenueRejected",
        label: "Revenue (rejected)",
        metric: "revenueRejected",
        align: "right",
        defaultVisible: false,
      },
      { key: "revenueTrash", label: "Revenue (trash)", metric: "revenueTrash", align: "right", defaultVisible: false },
    ],
    editor: "page",
    submitLabel: "Create",
  },
  networks: {
    createLabel: "Create",
    createTitle: "Create Affiliate Network",
    editTitle: "Affiliate Network",
    help: "How to work with affiliate networks?",
    searchPlaceholder: "Search...",
    range: true,
    filters: [{ key: "state", label: "All states", enabled: true, options: STATE_OPTIONS }],
    columns: [
      { key: "id", label: "ID", kind: "id" },
      { key: "name", label: "Name", kind: "name" },
      { key: "clicks", label: "Clicks", metric: "clicks", align: "right" },
      { key: "cost", label: "Cost", metric: "cost", align: "right" },
      { key: "leads", label: "Leads", metric: "leads", align: "right" },
      { key: "sales", label: "Sales", metric: "sales", align: "right" },
      { key: "rejected", label: "Rejected", metric: "rejected", align: "right" },
      { key: "revenue", label: "Revenue", metric: "revenue", align: "right" },
      { key: "profit", label: "Profit/Loss", metric: "profit", align: "right" },
      { key: "conversions", label: "Conv.", metric: "conversions", align: "right" },
      { key: "cr", label: "CR", metric: "cr", align: "right" },
      { key: "roi", label: "ROI (confirmed)", metric: "roi", align: "right" },
      { key: "epc", label: "EPC (confirmed)", metric: "epc", align: "right" },
      { key: "cpc", label: "CPC", metric: "cpc", align: "right" },
      { key: "uniques", label: "UC (campaign)", metric: "uniques", align: "right", defaultVisible: false },
      { key: "reportPayout", label: "Payout", metric: "payout", align: "right", defaultVisible: false },
      { key: "offers", label: "Offers", metric: "offers", align: "right" },
    ],
    editor: "page",
    submitLabel: "Create",
  },
  domains: {
    createLabel: "Add",
    createTitle: "Add Domain",
    editTitle: "Domain",
    help: "How to work with domains?",
    searchPlaceholder: "Search domain",
    groups: true,
    filters: [
      { key: "group", label: "All groups", enabled: true },
      { key: "state", label: "All statuses", enabled: true, options: ["active", "paused"] },
      { key: "dns", label: "All DNS providers" },
    ],
    // #460：默认列收敛到 11 列以适配 1440 视口（Keitaro 默认 11）；
    // CF 健康/错误/SSL 等列保留为可选列，通过列配置展开，不丢平台优势。
    columns: [
      { key: "id", label: "ID", kind: "id" },
      { key: "hostname", label: "Domain", kind: "name" },
      { key: "group", label: "Group" },
      { key: "status", label: "Status" },
      { key: "check_status", label: "Health", kind: "text" },
      // #147/#303：Cloudflare 附挂状态（external ≠ attached），只读展示。
      { key: "cf_status", label: "Cloudflare", kind: "text", defaultVisible: false },
      { key: "features", label: "Features", defaultVisible: false },
      { key: "index", label: "Index page", defaultVisible: false },
      // #436：Registrar/DNS/SSL/代理/错误/下一次检查/Admin dashboard——对照 Keitaro /domains 可选列。
      { key: "campaigns_count", label: "Campaigns", align: "right" },
      { key: "registrar", label: "Registrar", kind: "text" },
      { key: "dns_provider", label: "DNS provider", kind: "text" },
      { key: "dns_nameservers", label: "DNS nameservers", kind: "text", defaultVisible: false },
      { key: "ssl_redirect", label: "SSL redirect", kind: "text", defaultVisible: false },
      { key: "is_ssl", label: "Is SSL", kind: "text", defaultVisible: false },
      { key: "cloudflare_proxy", label: "CF proxy", kind: "text", defaultVisible: false },
      { key: "error_status", label: "Error", kind: "text", defaultVisible: false },
      { key: "error_note", label: "Error details", kind: "text", defaultVisible: false },
      { key: "error_solution", label: "Solution", kind: "text", defaultVisible: false },
      { key: "next_check_at", label: "Next check", kind: "text", defaultVisible: false },
      { key: "admin_dashboard", label: "Admin dashboard", kind: "text", defaultVisible: false },
    ],
    editor: "page",
    submitLabel: "Add",
  },
  flows: {
    createLabel: "Create",
    createTitle: "Create Flow",
    editTitle: "Flow",
    help: "How to work with flows?",
    searchPlaceholder: "Search...",
    filters: [],
    columns: [
      { key: "id", label: "ID", kind: "id" },
      { key: "name", label: "Name", kind: "name" },
      // Flow 是共享对象：本列只是派生镜像（flows.campaign_id），真实归属看 campaign_flows 关联。
      // 「Campaigns」列才是权威计数，两者不一致时以 Campaigns 列为准。
      {
        key: "campaign_id",
        label: "Primary Campaign",
        hint: "Derived mirror recorded on the Flow itself. Real membership is the Campaigns column (campaign_flows associations).",
      },
      { key: "offer_id", label: "Offer" },
      { key: "landing_id", label: "Landing page" },
      {
        key: "campaign_count",
        label: "Campaigns",
        align: "right",
        hint: "Number of Campaigns currently associated with this Flow.",
      },
      { key: "is_default", label: "Default" },
    ],
    tabs: ["Main", "Schema", "Filters", "Monitoring", "Notes"],
    editor: "fullpage",
    submitLabel: "Apply",
  },
  // #22：Groups 列表沿用同一模板；名称唯一由服务端约束（409）。
  groups: {
    createLabel: "Create",
    createTitle: "Create Group",
    editTitle: "Group",
    help: "How to work with groups?",
    searchPlaceholder: "Search...",
    filters: [],
    columns: [
      { key: "id", label: "ID", kind: "id" },
      { key: "name", label: "Name", kind: "name" },
      { key: "notes", label: "Notes" },
    ],
    editor: "page",
    submitLabel: "Create",
  },
};

/** Preserve the reference layout; additional supported metrics remain selectable. */
export function defaultVisibleColumns(name: EntityName): string[] {
  return ENTITY_UI[name].columns.filter((c) => c.defaultVisible !== false).map((c) => c.key);
}

/** 仅存在于 landing progression 查询的 LP 指标列（其余指标由 dimension/network stats 提供）。 */
export const LP_METRIC_KEYS: ReadonlySet<MetricKey> = new Set<MetricKey>(["lpViews", "lpClicks", "lpCtr"]);

export interface EntityMetricSourceState {
  /** 查询是否已成功返回（成功前导出不保证指标真实）。 */
  isSuccess: boolean;
}

/**
 * #1539 导出可信度：返回仍阻塞 CSV 导出的指标源（null = 可立即导出）。
 * 任何可见指标列都要求 stats 查询已成功；而 LP 列还要求 landing progression 查询已成功，
 * 否则 CSV 会静默写出 “—”。组件据此 await 对应查询，失败则中止导出且不下载文件。
 */
export function entityExportMetricGap(input: {
  /** 当前可见列里是否存在任意 metric 列。 */
  metricColumnsVisible: boolean;
  /** 当前可见列里是否存在 LP-only 指标列（/landings）。 */
  lpMetricColumnsVisible?: boolean;
  stats: EntityMetricSourceState;
  landingProgression?: EntityMetricSourceState;
}): "stats" | "landing-progression" | null {
  if (input.metricColumnsVisible && !input.stats.isSuccess) return "stats";
  if (input.lpMetricColumnsVisible && input.landingProgression && !input.landingProgression.isSuccess)
    return "landing-progression";
  return null;
}
