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

export function parseSearchIntent(raw: string): IntentSuggestion[] {
  const q = raw.trim();
  if (q.length < 3) return [];

  const rangeHit = RANGE_MATCHERS.find((m) => m.re.test(q));
  const countryHit = COUNTRY_RE.exec(q.toUpperCase())?.[1];
  const statusHit = detectStatus(q);
  if (!rangeHit && !countryHit && !statusHit) return [];

  const wantsConversions = /\b(conv|conversion|conversions|转化|订单)\b/i.test(q) || Boolean(statusHit);
  const wantsTrends = /\b(trend|trends|趋势)\b/i.test(q);
  const wantsClicks = /\b(click|clicks|点击)\b/i.test(q) || (!wantsConversions && !wantsTrends);

  const out: IntentSuggestion[] = [];
  if (wantsClicks) {
    const rules = countryHit ? [{ field: "country", operator: "EQUALS", values: [countryHit] }] : [];
    const tags = [rangeHit?.label, countryHit].filter(Boolean).join(" · ");
    out.push({
      key: "intent-clicks",
      label: `Intent: Clicks log (${tags})`,
      path: buildIntentUrl("/reports/clicks", rangeHit?.range, rules),
    });
  }
  if (wantsConversions) {
    const rules = statusHit ? [{ field: "status", operator: "EQUALS", values: [statusHit] }] : [];
    const tags = [rangeHit?.label, statusHit].filter(Boolean).join(" · ");
    out.push({
      key: "intent-conversions",
      label: `Intent: Conversions log (${tags})`,
      path: buildIntentUrl("/reports/conversions", rangeHit?.range, rules),
    });
  }
  if (wantsTrends) {
    const tags = [rangeHit?.label, countryHit, statusHit].filter(Boolean).join(" · ");
    out.push({
      key: "intent-trends",
      label: `Intent: Trends (${tags})`,
      path: buildIntentUrl("/trends", rangeHit?.range, []),
    });
  }
  return out;
}
