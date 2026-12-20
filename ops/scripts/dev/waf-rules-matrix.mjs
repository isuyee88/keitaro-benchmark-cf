// waf-rules-matrix.mjs —— #1745 Phase 1 (WAF-1) Cloudflare WAF Custom Rules 表达式生成与本地 0 误杀矩阵校验。
//
// 约束：
// - 全套餐通用 Wirefilter 语法（禁止仅 Business/Enterprise 支持的 `matches` 正则），单条表达式 <= 4096 字节；
// - Rule 1：扫描探针直接拦截（Block）；
// - Rule 2：点击/LP/CTA 路径机房 ASN 过滤（灰度 24h Log/Managed Challenge → Block），豁免 API/静态资源/审站爬虫；
// - Rule 3：明显爬虫/CLI UA 过滤（`contains(lower(http.user_agent), ...)`），豁免 `/api/*`（含联盟 postback）、`/__livecfg/*`、`/assets/*` 与审站爬虫。
import { basename } from "node:path";

export const WAF_EXEMPT_PATH_PREFIXES = ["/api/", "/__livecfg/", "/assets/"];

export const WAF_CLICK_LP_PATH_PREFIXES = ["/c/", "/click_api", "/lp/", "/cta/"];
export const WAF_CLICK_LP_EXACT_PATHS = ["/c", "/lp", "/cta"];

export const WAF_PROBE_SUBSTRINGS = [
  "/.env",
  "/.git",
  "/.aws",
  "/wp-login.php",
  "/wp-admin",
  "/xmlrpc.php",
  "/phpmyadmin",
  "/cgi-bin/",
  "/etc/passwd",
  "/boaform/",
  "/vendor/phpunit",
];

/** 高噪声托管/机房 ASN（仅用于点击/LP/CTA 路径，严禁作用于 /api/* 回传与审站爬虫）。 */
export const WAF_DATACENTER_ASNS = [
  14061, // DigitalOcean
  14618, // Amazon AWS
  16276, // OVH
  16509, // Amazon AWS
  20473, // Choopa / Vultr
  24940, // Hetzner
  31898, // Oracle Cloud
  45102, // Alibaba Cloud
  63949, // Akamai / Linode
  132203, // Tencent Cloud
];

/** 审站/广告平台抓取器与主流搜索引擎豁免子串（小写匹配）。 */
export const WAF_REVIEW_BOT_UA_TOKENS = [
  "adsbot-google",
  "mediapartners-google",
  "google-adwords",
  "googlebot",
  "facebookexternalhit",
  "facebot",
  "meta-externalagent",
  "tiktok",
  "bytespider",
  "bingbot",
  "applebot",
  "twitterbot",
  "linkedinbot",
];

/** 明显非浏览器自动化/扫描 UA（小写子串匹配，全套餐通用）。 */
export const WAF_SCRAPER_UA_TOKENS = [
  "python-requests",
  "python-urllib",
  "scrapy",
  "go-http-client",
  "curl/",
  "wget/",
  "libwww-perl",
  "masscan",
  "zgrab",
  "nuclei",
  "sqlmap",
  "nikto",
  "headlesschrome",
  "phantomjs",
  "selenium",
  "playwright",
  "puppeteer",
];

function orClause(parts) {
  return `(${parts.join(" or ")})`;
}

function exemptPathExpr() {
  return orClause(WAF_EXEMPT_PATH_PREFIXES.map((p) => `starts_with(http.request.uri.path, "${p}")`));
}

function clickLpPathExpr() {
  const prefixes = WAF_CLICK_LP_PATH_PREFIXES.map((p) => `starts_with(http.request.uri.path, "${p}")`);
  const exacts = WAF_CLICK_LP_EXACT_PATHS.map((p) => `http.request.uri.path eq "${p}"`);
  return orClause([...prefixes, ...exacts]);
}

function reviewBotUaExpr() {
  return orClause(WAF_REVIEW_BOT_UA_TOKENS.map((t) => `contains(lower(http.user_agent), "${t}")`));
}

export function buildWafRules() {
  const rule1Expr = orClause(WAF_PROBE_SUBSTRINGS.map((s) => `contains(lower(http.request.uri.path), "${s}")`));
  const rule2Expr = `${clickLpPathExpr()} and not ${exemptPathExpr()} and not ${reviewBotUaExpr()} and ip.geoip.asnum in {${WAF_DATACENTER_ASNS.join(" ")}}`;
  const scraperClause = orClause(WAF_SCRAPER_UA_TOKENS.map((t) => `contains(lower(http.user_agent), "${t}")`));
  const rule3Expr = `not ${exemptPathExpr()} and not ${reviewBotUaExpr()} and ${scraperClause}`;

  return [
    {
      id: "waf-1-probe-block",
      description: "WAF-1 Rule 1: Block vulnerability scanner probes",
      action: "block",
      rolloutAction: "block",
      expression: rule1Expr,
    },
    {
      id: "waf-2-click-datacenter-asn",
      description: "WAF-1 Rule 2: Datacenter ASN filter on click/LP/CTA paths (24h shadow/challenge -> block)",
      action: "block",
      rolloutAction: "managed_challenge",
      expression: rule2Expr,
    },
    {
      id: "waf-3-obvious-scraper-ua",
      description: "WAF-1 Rule 3: Obvious scraper/CLI UA filter (exempt API/assets/review bots)",
      action: "block",
      rolloutAction: "managed_challenge",
      expression: rule3Expr,
    },
  ];
}

function isExemptPath(path) {
  return WAF_EXEMPT_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function isClickLpPath(path) {
  return (
    WAF_CLICK_LP_EXACT_PATHS.includes(path) || WAF_CLICK_LP_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))
  );
}

function isReviewBotUa(lowerUa) {
  return WAF_REVIEW_BOT_UA_TOKENS.some((token) => lowerUa.includes(token));
}

/** 本地等价求值器：严格镜像 buildWafRules() 的 3 条 Cloudflare Wirefilter 语义。 */
export function evaluateWafRequest({ path, userAgent = "", asn = 0 }) {
  const lowerPath = String(path || "/").toLowerCase();
  const lowerUa = String(userAgent || "").toLowerCase();
  const matched = [];

  if (WAF_PROBE_SUBSTRINGS.some((sub) => lowerPath.includes(sub))) {
    matched.push("waf-1-probe-block");
  }
  const exempt = isExemptPath(path);
  const reviewBot = isReviewBotUa(lowerUa);
  if (isClickLpPath(path) && !exempt && !reviewBot && WAF_DATACENTER_ASNS.includes(asn)) {
    matched.push("waf-2-click-datacenter-asn");
  }
  if (!exempt && !reviewBot && WAF_SCRAPER_UA_TOKENS.some((token) => lowerUa.includes(token))) {
    matched.push("waf-3-obvious-scraper-ua");
  }
  return {
    action: matched.length > 0 ? "match" : "allow",
    matched,
  };
}

export const WAF_MATRIX_CASES = [
  // --- 正常人类流量：必须 0 误杀 ---
  {
    name: "iOS Safari real user click",
    req: {
      path: "/c/59",
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      asn: 7922,
    },
    expectAction: "allow",
  },
  {
    name: "Android Chrome LP + CTA",
    req: {
      path: "/lp/promo-1",
      userAgent:
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      asn: 15169,
    },
    expectAction: "allow",
  },
  {
    name: "Desktop Edge telemetry /t/e",
    req: {
      path: "/t/e",
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      asn: 4134,
    },
    expectAction: "allow",
  },
  // --- 联盟 S2S 回传 & 管理/健康 API：即使来自机房 ASN + curl/Go/Python 也必须 0 误杀 ---
  {
    name: "Affiliate S2S postback via curl from AWS",
    req: { path: "/api/postback", userAgent: "curl/8.5.0", asn: 16509 },
    expectAction: "allow",
  },
  {
    name: "Affiliate S2S postback via Go-http-client from DigitalOcean",
    req: { path: "/api/postback", userAgent: "Go-http-client/1.1", asn: 14061 },
    expectAction: "allow",
  },
  {
    name: "Health probe via python-requests from Hetzner",
    req: { path: "/api/health", userAgent: "python-requests/2.32.3", asn: 24940 },
    expectAction: "allow",
  },
  {
    name: "LiveCfg internal endpoint via curl",
    req: { path: "/__livecfg/v1/campaign/59", userAgent: "curl/8.5.0", asn: 16509 },
    expectAction: "allow",
  },
  {
    name: "Static asset via wget",
    req: { path: "/assets/index-abc123.js", userAgent: "Wget/1.21.4", asn: 16509 },
    expectAction: "allow",
  },
  // --- 广告审站爬虫：即使落入机房 ASN 也必须 0 误杀 ---
  {
    name: "AdsBot-Google reviewing /c/59 from AWS/cloud",
    req: {
      path: "/c/59",
      userAgent: "Mozilla/5.0 (compatible; AdsBot-Google; +http://www.google.com/adsbot.html)",
      asn: 16509,
    },
    expectAction: "allow",
  },
  {
    name: "Meta facebookexternalhit reviewing /lp/offer",
    req: {
      path: "/lp/offer",
      userAgent: "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      asn: 16509,
    },
    expectAction: "allow",
  },
  {
    name: "TikTok review bot on /c/61",
    req: { path: "/c/61", userAgent: "Mozilla/5.0 (Linux; Android 13) TikTok/32.0.0", asn: 132203 },
    expectAction: "allow",
  },
  // --- Rule 1：扫描探针必须拦截 ---
  {
    name: "Probe /.env",
    req: { path: "/.env", userAgent: "Mozilla/5.0", asn: 7922 },
    expectAction: "match",
    expectRule: "waf-1-probe-block",
  },
  {
    name: "Probe /wp-login.php",
    req: { path: "/wp-login.php", userAgent: "Mozilla/5.0", asn: 7922 },
    expectAction: "match",
    expectRule: "waf-1-probe-block",
  },
  {
    name: "Probe /.git/config",
    req: { path: "/.git/config", userAgent: "Mozilla/5.0", asn: 7922 },
    expectAction: "match",
    expectRule: "waf-1-probe-block",
  },
  // --- Rule 2：点击/LP 机房 ASN 过滤 ---
  {
    name: "Datacenter click from Hetzner on /c/59",
    req: { path: "/c/59", userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0", asn: 24940 },
    expectAction: "match",
    expectRule: "waf-2-click-datacenter-asn",
  },
  {
    name: "Datacenter CTA from DigitalOcean on /cta/tok",
    req: { path: "/cta/tok", userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0", asn: 14061 },
    expectAction: "match",
    expectRule: "waf-2-click-datacenter-asn",
  },
  // --- Rule 3：明显爬虫/自动化 UA ---
  {
    name: "python-requests scraping /c/59",
    req: { path: "/c/59", userAgent: "python-requests/2.31.0", asn: 7922 },
    expectAction: "match",
    expectRule: "waf-3-obvious-scraper-ua",
  },
  {
    name: "HeadlessChrome hitting /lp/promo",
    req: {
      path: "/lp/promo",
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/130.0.0.0 Safari/537.36",
      asn: 7922,
    },
    expectAction: "match",
    expectRule: "waf-3-obvious-scraper-ua",
  },
  {
    name: "Nuclei scanner hitting /",
    req: { path: "/", userAgent: "Nuclei - Open-source project (github.com/projectdiscovery/nuclei)", asn: 7922 },
    expectAction: "match",
    expectRule: "waf-3-obvious-scraper-ua",
  },
];

export function runWafMatrixValidation() {
  const rules = buildWafRules();
  const failures = [];

  for (const rule of rules) {
    if (rule.expression.length > 4096) {
      failures.push(`Rule ${rule.id} exceeds Cloudflare 4096-byte expression limit (${rule.expression.length})`);
    }
    if (/\bmatches\b/.test(rule.expression)) {
      failures.push(`Rule ${rule.id} uses paid-only Wirefilter operator 'matches'`);
    }
  }

  for (const tc of WAF_MATRIX_CASES) {
    const actual = evaluateWafRequest(tc.req);
    if (actual.action !== tc.expectAction) {
      failures.push(`[${tc.name}] expected ${tc.expectAction}, got ${actual.action} (${actual.matched.join(",")})`);
      continue;
    }
    if (tc.expectRule && !actual.matched.includes(tc.expectRule)) {
      failures.push(`[${tc.name}] expected rule ${tc.expectRule}, got [${actual.matched.join(",")}]`);
    }
  }

  return {
    ok: failures.length === 0,
    rulesCount: rules.length,
    casesCount: WAF_MATRIX_CASES.length,
    failures,
    rules,
  };
}

if (process.argv[1] && basename(process.argv[1]) === "waf-rules-matrix.mjs") {
  const summary = runWafMatrixValidation();
  if (process.argv.includes("--print-rules")) {
    for (const r of summary.rules) {
      console.log(`# ${r.id} (rollout=${r.rolloutAction}, target=${r.action}, len=${r.expression.length})`);
      console.log(r.expression);
      console.log("");
    }
  }
  console.log(
    `[waf-1] rules=${summary.rulesCount} cases=${summary.casesCount} failures=${summary.failures.length} -> ${summary.ok ? "PASS" : "FAIL"}`,
  );
  if (!summary.ok) {
    for (const f of summary.failures) console.error(`  - ${f}`);
    process.exit(1);
  }
}
