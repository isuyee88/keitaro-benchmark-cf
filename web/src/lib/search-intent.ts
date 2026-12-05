// #881 AI 原生意图路由：将自然语言短语直接解析为报表/日志预设路由，减少多步菜单点击。
export interface IntentSuggestion {
  key: string;
  label: string;
  path: string;
}

const RANGE_MATCHERS: Array<{ re: RegExp; range: string; label: string }> = [
  { re: /\b(today|今天)\b/i, range: "today", label: "Today" },
  { re: /\b(yesterday|昨天)\b/i, range: "yesterday", label: "Yesterday" },
  { re: /\b(7d|7\s*days?|last\s*week|最近\s*7\s*天)\b/i, range: "7d", label: "Last 7 days" },
  { re: /\b(30d|30\s*days?|last\s*month|最近\s*30\s*天)\b/i, range: "30d", label: "Last 30 days" },
];

const COUNTRY_RE = /\b(US|GB|CA|DE|FR|AU|BR|IN|JP|SG|NL|ID|TH|VN)\b/;

export function parseSearchIntent(raw: string): IntentSuggestion[] {
  const q = raw.trim();
  if (q.length < 3) return [];

  const rangeHit = RANGE_MATCHERS.find((m) => m.re.test(q));
  const countryHit = COUNTRY_RE.exec(q.toUpperCase())?.[1];
  const isRejected = /\b(rejected|拒绝|拒单)\b/i.test(q);
  const isApproved = /\b(approved|通过|有效)\b/i.test(q);

  const hasModifier = Boolean(rangeHit || countryHit || isRejected || isApproved);
  if (!hasModifier) return [];

  const params = new URLSearchParams();
  if (rangeHit) params.set("range", rangeHit.range);
  const filterParts: string[] = [];
  if (countryHit) filterParts.push(`country:${countryHit}`);
  if (isRejected) filterParts.push("status:rejected");
  else if (isApproved) filterParts.push("status:approved");

  const wantsConversions = /\b(conv|conversion|conversions|转化|订单)\b/i.test(q) || isRejected || isApproved;
  const wantsTrends = /\b(trend|trends|趋势)\b/i.test(q);
  const wantsClicks = /\b(click|clicks|点击)\b/i.test(q) || (!wantsConversions && !wantsTrends);

  const out: IntentSuggestion[] = [];
  if (wantsClicks) {
    const p = new URLSearchParams(params);
    if (countryHit) p.set("filters", JSON.stringify([{ field: "country", operator: "EQUALS", values: [countryHit] }]));
    const qs = p.toString();
    out.push({
      key: "intent-clicks",
      label: `Intent: Clicks log (${[rangeHit?.label, countryHit].filter(Boolean).join(" · ")})`,
      path: qs ? `/reports/clicks?${qs}` : "/reports/clicks",
    });
  }
  if (wantsConversions) {
    const p = new URLSearchParams(params);
    const rules = [
      ...(isRejected ? [{ field: "status", operator: "EQUALS", values: ["rejected"] }] : []),
      ...(isApproved ? [{ field: "status", operator: "EQUALS", values: ["approved"] }] : []),
    ];
    if (rules.length) p.set("filters", JSON.stringify(rules));
    const qs = p.toString();
    out.push({
      key: "intent-conversions",
      label: `Intent: Conversions log (${[rangeHit?.label, isRejected ? "rejected" : isApproved ? "approved" : ""].filter(Boolean).join(" · ")})`,
      path: qs ? `/reports/conversions?${qs}` : "/reports/conversions",
    });
  }
  if (wantsTrends) {
    const qs = params.toString();
    out.push({
      key: "intent-trends",
      label: `Intent: Trends (${[rangeHit?.label, filterParts.join(", ")].filter(Boolean).join(" · ")})`,
      path: qs ? `/trends?${qs}` : "/trends",
    });
  }
  return out;
}
