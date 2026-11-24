// build-golden.mjs —— Task 6：从 AE 导出构建标注 golden set（影子精度/召回门禁的语料）。
// 纯 Node（无依赖）、确定性：按 clickId 排序后再抽样，绝不编造/复制样本。
//
// 用法：
//   node ops/scripts/dev/bot-lab/build-golden.mjs <ae-json...> <out-json>
//
// 输入为 AE 导出（含 data[]），每行 `context` / `requestContext` 为 JSON 字符串。
// 标注规则（确定性的，仅用 context.userAgent + requestContext.tlsClientCiphersSha1）：
//   - script_client   : UA 以 node/curl/python/go-http-client/wget/powershell 开头，或 UA 含 python-requests
//   - headless_browser: UA 含 Headless / HeadlessChrome
//   - spoofed         : Mozilla/ UA + 脚本 TLS SHA1（labelClass 记 script_client，附 spoofed:true）
//   - human           : Mozilla/ UA，非 headless/powershell/测试 UA，且 TLS SHA1 非脚本值
//   - 排除测试 UA（DashboardScopeAcceptance / LandingCompatibilityAcceptance）
import fs from "node:fs";
import path from "node:path";

const TOTAL_CEILING = 200;
const SCRIPT_TARGET = 100;
const HEADLESS_OR_SPOOFED_TARGET = 100;

// 脚本 TLS 栈注册表（km/tls-stack.ts 的 TLS_CIPHERS 同源值；fingerprint 是确定性标注依据）。
const SCRIPT_SHA1 = new Set([
  "kXrN3VEKDdzz2cPKTQaKzpxVTxQ=", // node
  "kTkJ+HAwBvIuoPFncb1wEDLcgfg=", // curl
]);

const SCRIPT_UA_PREFIX = /^(node|curl|python|go-http-client|wget|powershell)/i;
const TEST_UA = /DashboardScopeAcceptance|LandingCompatibilityAcceptance/;
// 声明式爬虫 UA（compatible; … bot/crawler/spider、MJ12bot）：不进入 golden set，既不标 human 也不标 script。
const DECLARED_CRAWLER_UA = /MJ12bot|compatible;[^)]*(bot|crawler|spider)/i;

function parseJsonString(value) {
  if (typeof value !== "string") return value ?? {};
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 确定性标注；返回 null 表示该行不进入语料（测试 UA 或无法确定类别的行）。 */
function classify(ua, tlsClientCiphersSha1) {
  if (TEST_UA.test(ua)) return null;
  if (DECLARED_CRAWLER_UA.test(ua)) return null; // 声明式爬虫不进 golden set（不编造成 human/script）。
  const scriptTls = SCRIPT_SHA1.has(tlsClientCiphersSha1);
  if (/headless/i.test(ua)) {
    return { labelClass: "headless_browser", labelVerdict: "confirmed", spoofed: false };
  }
  if (SCRIPT_UA_PREFIX.test(ua) || ua.includes("python-requests")) {
    return { labelClass: "script_client", labelVerdict: "confirmed", spoofed: false };
  }
  if (ua.startsWith("Mozilla/")) {
    if (scriptTls) {
      return { labelClass: "script_client", labelVerdict: "confirmed", spoofed: true };
    }
    if (!/powershell/i.test(ua)) {
      return { labelClass: "human", labelVerdict: "unknown", spoofed: false };
    }
  }
  return null; // 分类规则外的行（例如非 Mozilla 且非脚本前缀的未知 UA），不编造。
}

function toSource(ua, rc) {
  const source = { ua };
  if (typeof rc.tlsClientCiphersSha1 === "string" && rc.tlsClientCiphersSha1) {
    source.tlsClientCiphersSha1 = rc.tlsClientCiphersSha1;
  }
  if (typeof rc.tls_lite === "string" && rc.tls_lite) source.tls_lite = rc.tls_lite;
  if (rc.httpProtocol) source.httpProtocol = rc.httpProtocol;
  if (rc.acceptLanguage) source.acceptLanguageHeader = rc.acceptLanguage;
  if (rc.clientAcceptEncoding) source.clientAcceptEncoding = rc.clientAcceptEncoding;
  if (typeof rc.clientQuicRtt === "number") source.clientQuicRtt = rc.clientQuicRtt;
  if (typeof rc.clientTcpRtt === "number") source.clientTcpRtt = rc.clientTcpRtt;
  if (rc.secChUa) source.secChUa = rc.secChUa;
  return source;
}

function usage() {
  console.error("用法: node build-golden.mjs <ae-json...> <out-json>");
  process.exit(1);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) usage();
  const outJson = args[args.length - 1];
  const aeFiles = args.slice(0, -1);

  const byId = new Map(); // clickId -> entry（跨文件去重，先到先得，避免同一点击重复计入语料）
  for (const file of aeFiles) {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const data = raw && Array.isArray(raw.data) ? raw.data : Array.isArray(raw) ? raw : [];
    for (const row of data) {
      if (!row || !row.clickId) continue;
      if (byId.has(row.clickId)) continue; // 去重（同一点击在多个导出中出现只保留一条）
      const ctx = parseJsonString(row.context);
      const rc = parseJsonString(row.requestContext);
      const ua = typeof ctx.userAgent === "string" ? ctx.userAgent : "";
      if (!ua) continue;
      const sha = typeof rc.tlsClientCiphersSha1 === "string" ? rc.tlsClientCiphersSha1 : "";
      const label = classify(ua, sha);
      if (!label) continue;
      const entry = {
        clickId: row.clickId,
        source: toSource(ua, rc),
        labelClass: label.labelClass,
        labelVerdict: label.labelVerdict,
        sourceFile: path.basename(file),
      };
      if (label.spoofed) entry.spoofed = true;
      byId.set(row.clickId, entry);
    }
  }

  const entries = [...byId.values()];
  const buckets = { human: [], script: [], headlessOrSpoofed: [] };
  const available = { human: 0, script: 0, headlessOrSpoofed: 0 };
  for (const e of entries) {
    if (e.labelClass === "human") {
      buckets.human.push(e);
      available.human++;
    } else if (e.labelClass === "script_client" && !e.spoofed) {
      buckets.script.push(e);
      available.script++;
    } else {
      buckets.headlessOrSpoofed.push(e); // headless_browser 或 spoofed
      available.headlessOrSpoofed++;
    }
  }
  // 抽样前先按 clickId 确定性排序。
  buckets.human.sort((a, b) => cmp(a.clickId, b.clickId));
  buckets.script.sort((a, b) => cmp(a.clickId, b.clickId));
  // headless-or-spoofed 桶内：spoofed（更稀缺、专测 ua:tls_mismatch）优先，再按 clickId。
  buckets.headlessOrSpoofed.sort((a, b) => {
    const as = a.spoofed ? 0 : 1;
    const bs = b.spoofed ? 0 : 1;
    if (as !== bs) return as - bs;
    return cmp(a.clickId, b.clickId);
  });

  // human 全量（R1：不足 100 不伪造，只记录 coverage 并保留「human confirmed = 0」门禁）。
  const human = buckets.human;
  let script = buckets.script.slice(0, SCRIPT_TARGET);
  let headlessOrSpoofed = buckets.headlessOrSpoofed.slice(0, HEADLESS_OR_SPOOFED_TARGET);

  // 200 为上限（ceiling）；超出先裁 headless-or-spoofed，再裁 script。
  let excess = human.length + script.length + headlessOrSpoofed.length - TOTAL_CEILING;
  if (excess > 0) {
    if (headlessOrSpoofed.length >= excess) {
      headlessOrSpoofed = headlessOrSpoofed.slice(0, headlessOrSpoofed.length - excess);
      excess = 0;
    } else {
      excess -= headlessOrSpoofed.length;
      headlessOrSpoofed = [];
      script = script.slice(0, Math.max(0, script.length - excess));
    }
  }

  const rows = [...human, ...script, ...headlessOrSpoofed].sort((a, b) => cmp(a.clickId, b.clickId));

  const countClass = (predicate) => rows.filter(predicate).length;
  const coverage = {
    total: rows.length,
    ceiling: TOTAL_CEILING,
    human: countClass((r) => r.labelClass === "human"),
    script_client: countClass((r) => r.labelClass === "script_client" && !r.spoofed),
    headless_browser: countClass((r) => r.labelClass === "headless_browser"),
    spoofed: countClass((r) => Boolean(r.spoofed)),
    humanAvailable: available.human,
    scriptAvailable: available.script,
    headlessOrSpoofedAvailable: available.headlessOrSpoofed,
    sources: aeFiles.map((f) => path.basename(f)),
  };

  const fixture = { version: 1, coverage, rows };
  fs.writeFileSync(outJson, JSON.stringify(fixture, null, 2) + "\n", "utf8");

  console.log(`[build-golden] ${aeFiles.map((f) => path.basename(f)).join(", ")} → ${outJson}`);
  console.log(`[build-golden] total=${coverage.total}/${TOTAL_CEILING}`);
  console.log(
    `[build-golden] human=${coverage.human} (available ${coverage.humanAvailable}) | ` +
      `script=${coverage.script_client} (${coverage.scriptAvailable}) | ` +
      `headless=${coverage.headless_browser} spoofed=${coverage.spoofed} (headlessOrSpoofed available ${coverage.headlessOrSpoofedAvailable})`,
  );
  console.log(`[build-golden] coverage=${JSON.stringify(coverage)}`);
}

main();
