// #881/#934 AI 原生确定性意图路由：将自然语言短语解析为报表（CreateReport）/日志/趋势预设路由，
// 不依赖外部 LLM，毫秒级响应。
export interface IntentSuggestion {
  key: string;
  label: string;
  path: string;
}

const RANGE_MATCHERS: Array<{ re: RegExp; range: string; label: string }> = [
  { re: /\btoday\b|今天/i, range: "today", label: "Today" },
  { re: /\byesterday\b|昨天/i, range: "yesterday", label: "Yesterday" },
  { re: /\b(7d|7\s*days?|last\s*week)\b|最近\s*7\s*天/i, range: "7d", label: "Last 7 days" },
  { re: /\b(30d|30\s*days?|last\s*month)\b|最近\s*30\s*天/i, range: "30d", label: "Last 30 days" },
];

const COUNTRY_RE = /\b(US|GB|CA|DE|FR|AU|BR|IN|JP|SG|NL|ID|TH|VN)\b/;

const DIM_MATCHERS: Array<{ re: RegExp; dim: string; label: string }> = [
  { re: /\boffers?\b|产品|单子/i, dim: "offerId", label: "Offer" },
  { re: /\bcampaigns?\b|活动|计划/i, dim: "campaignId", label: "Campaign" },
  { re: /\bsources?\b|流量源|渠道/i, dim: "sourceId", label: "Source" },
  { re: /\b(landings?|lp)\b|落地页/i, dim: "landingId", label: "Landing" },
  { re: /\bflows?\b|分流/i, dim: "flowId", label: "Flow" },
  { re: /\b(countries|country)\b|国家/i, dim: "country", label: "Country" },
];

const SORT_MATCHERS: Array<{ re: RegExp; sort: string; order: "asc" | "desc"; label: string }> = [
  {
    re: /(roi.*(low|lowest|worst|负|最低|亏损)|(low|lowest|worst|最低)\s*roi|亏损|赔钱)/i,
    sort: "roi",
    order: "asc",
    label: "ROI ↑",
  },
  {
    re: /(roi.*(high|highest|best|top|最高)|(high|highest|best|top|高)\s*roi)/i,
    sort: "roi",
    order: "desc",
    label: "ROI ↓",
  },
  {
    re: /(profit.*(high|top|best|最高)|(high|top|best)\s*profit|利润最高|最赚钱)/i,
    sort: "profit",
    order: "desc",
    label: "Profit ↓",
  },
  {
    re: /(profit.*(low|worst|最低)|(low|worst)\s*profit|亏损最多)/i,
    sort: "profit",
    order: "asc",
    label: "Profit ↑",
  },
  {
    re: /((cost|spend|花费).*(high|top|最多|最高)|(high|top)\s*(cost|spend))/i,
    sort: "cost",
    order: "desc",
    label: "Cost ↓",
  },
  { re: /((revenue|收入).*(high|top|最高)|(high|top)\s*revenue)/i, sort: "revenue", order: "desc", label: "Revenue ↓" },
];

function buildIntentUrl(base: string, range: string | undefined, rules: Array<Record<string, unknown>>): string {
  const params = new URLSearchParams();
  if (range) params.set("range", range);
  if (rules.length > 0) params.set("filters", JSON.stringify(rules));
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

function detectStatus(q: string): "rejected" | "approved" | undefined {
  if (/\b(rejected|拒绝|拒单)\b/i.test(q)) return "rejected";
  if (/\b(approved|通过|有效)\b/i.test(q)) return "approved";
  return undefined;
}

function detectTargets(q: string, hasStatus: boolean, hasReportSignal: boolean) {
  const conversions = /\b(conv|conversion|conversions|转化|订单)\b/i.test(q) || hasStatus;
  const trends = /\b(trend|trends|趋势)\b/i.test(q);
  const report = hasReportSignal || /\b(report|报表|roi|profit|利润|花费|spend)\b/i.test(q);
  const clicks = /\b(click|clicks|点击)\b/i.test(q) || (!conversions && !trends && !report);
  return { clicks, conversions, trends, report };
}

function clicksIntent(
  range: string | undefined,
  rangeLabel: string | undefined,
  country: string | undefined,
): IntentSuggestion {
  const rules = country ? [{ field: "country", operator: "EQUALS", values: [country] }] : [];
  const tags = [rangeLabel, country].filter(Boolean).join(" · ");
  return {
    key: "intent-clicks",
    label: `Intent: Clicks log (${tags})`,
    path: buildIntentUrl("/reports/clicks", range, rules),
  };
}

function conversionsIntent(
  range: string | undefined,
  rangeLabel: string | undefined,
  status: "rejected" | "approved" | undefined,
): IntentSuggestion {
  const rules = status ? [{ field: "status", operator: "EQUALS", values: [status] }] : [];
  const tags = [rangeLabel, status].filter(Boolean).join(" · ");
  return {
    key: "intent-conversions",
    label: `Intent: Conversions log (${tags})`,
    path: buildIntentUrl("/reports/conversions", range, rules),
  };
}

function reportIntent(
  dimHit: { dim: string; label: string } | undefined,
  range: { range: string; label: string } | undefined,
  country: string | undefined,
  sortHit: { sort: string; order: "asc" | "desc"; label: string } | undefined,
): IntentSuggestion {
  const dim = dimHit?.dim ?? "campaignId";
  const params = new URLSearchParams();
  params.set("dims", dim);
  if (range) params.set("range", range.range);
  if (country) params.set("filter_country", `eq:${country}`);
  if (sortHit) {
    params.set("sort", sortHit.sort);
    params.set("order", sortHit.order);
  }
  const tags = [dimHit?.label ?? "Campaign", range?.label, country, sortHit?.label].filter(Boolean).join(" · ");
  return {
    key: "intent-report",
    label: `Intent: Report (${tags})`,
    path: `/reports/create?${params.toString()}`,
  };
}

function trendsIntent(
  range: { range: string; label: string } | undefined,
  country: string | undefined,
  status: string | undefined,
): IntentSuggestion {
  const tags = [range?.label, country, status].filter(Boolean).join(" · ");
  return {
    key: "intent-trends",
    label: `Intent: Trends (${tags})`,
    path: buildIntentUrl("/trends", range?.range, []),
  };
}

function extractSignals(q: string) {
  return {
    rangeHit: RANGE_MATCHERS.find((m) => m.re.test(q)),
    countryHit: COUNTRY_RE.exec(q.toUpperCase())?.[1],
    statusHit: detectStatus(q),
    dimHit: DIM_MATCHERS.find((m) => m.re.test(q)),
    sortHit: SORT_MATCHERS.find((m) => m.re.test(q)),
  };
}

export function parseSearchIntent(raw: string): IntentSuggestion[] {
  const q = raw.trim();
  if (q.length < 3) return [];

  const { rangeHit, countryHit, statusHit, dimHit, sortHit } = extractSignals(q);
  if (!rangeHit && !countryHit && !statusHit && !sortHit) return [];

  const targets = detectTargets(q, Boolean(statusHit), Boolean(dimHit || sortHit));
  const out: IntentSuggestion[] = [];
  if (targets.report) out.push(reportIntent(dimHit, rangeHit, countryHit, sortHit));
  if (targets.clicks) out.push(clicksIntent(rangeHit?.range, rangeHit?.label, countryHit));
  if (targets.conversions) out.push(conversionsIntent(rangeHit?.range, rangeHit?.label, statusHit));
  if (targets.trends) out.push(trendsIntent(rangeHit, countryHit, statusHit));
  return out;
}
