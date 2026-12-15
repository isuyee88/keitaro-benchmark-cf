#!/usr/bin/env node
/**
 * click-slow-report.mjs —— 生产点击慢路径一键取证工具（AE 只读 → 过滤 → 归因 → 报告 → 可选建 Issue）。
 *
 * 为什么存在：最近 N 条点击里「Worker 耗时 > 阈值」的排查此前要手写 AE SQL、手工算 P50/P95、
 * 手工按 config / ipdb / kernel 残余归因、再手拼 Markdown 与 Issue。本脚本固化为一条命令：
 *   1) 只读查询 Analytics Engine（默认 keitaro_click_events，最近 N 条，timestamp DESC）；
 *   2) 用 d7=workerMs（=Server-Timing worker;dur）筛 >threshold（默认 150ms，严格大于）；
 *   3) 分类：ipdb_wait / config_read / kernel_residual / other_residual，并算分段 residual；
 *   4) 输出 report.md + slow.json + rows.json 到 --out 目录（默认 tmp/click-slow-report-<ts>）；
 *   5) --with-config：附带生产 Worker vars + Flagship flags 快照，列出 runtime-tunables 缺键与生效 TTL；
 *   6) --issue：调用 module-deliver.mjs issue 自动创建 GitHub Issue（正文即报告）。
 *
 * 用法：
 *   node ops/scripts/dev/click-slow-report.mjs [--limit 500] [--threshold 150]
 *        [--with-config] [--issue] [--out <dir>] [--labels area/click-path,p2]
 *        [--title <issue 标题>] [--dataset keitaro_click_events] [--json]
 *
 * 凭据：CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID（--with-config / --issue 同需；token 不进日志）。
 * 只读：AE SQL 仅 SELECT；Worker settings / Flagship flags 均为 GET。
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { queryAeSql } from "./ae-query.mjs";

export const DEFAULT_DATASET = "keitaro_click_events";
export const DEFAULT_THRESHOLD_MS = 150;
export const TUNABLES_KEYS = [
  "configCacheTtlSeconds",
  "contentKvCacheTtlSeconds",
  "selectorEdgeTtlSeconds",
  "configSelectorMemoMs",
  "configSelectorSwrSeconds",
  "capacityHighWatermarkTtlSeconds",
  "ipdbGenerationTtlSeconds",
  "ipdbBucketCacheTtlSeconds",
  "flowClickCountTtlMs",
  "l0TtlMs",
];
export const TUNABLES_ENV = {
  configCacheTtlSeconds: "CLICK_CONFIG_CACHE_TTL",
  contentKvCacheTtlSeconds: "CLICK_CONFIG_KV_CACHE_TTL_SEC",
  selectorEdgeTtlSeconds: "CONFIG_SELECTOR_EDGE_TTL_SEC",
  configSelectorMemoMs: "CONFIG_SELECTOR_MEMO_MS",
  configSelectorSwrSeconds: "CONFIG_SELECTOR_SWR_SEC",
  capacityHighWatermarkTtlSeconds: "CAPACITY_HIGH_WATERMARK_TTL_SEC",
  ipdbGenerationTtlSeconds: "IPDB_GENERATION_TTL_SEC",
  ipdbBucketCacheTtlSeconds: "IPDB_BUCKET_CACHE_TTL_SEC",
  flowClickCountTtlMs: "FLOW_CLICK_COUNT_TTL_MS",
  l0TtlMs: null,
};
export const TUNABLES_DEFAULTS = {
  configCacheTtlSeconds: 300,
  contentKvCacheTtlSeconds: 3600,
  selectorEdgeTtlSeconds: 0,
  configSelectorMemoMs: 5000,
  configSelectorSwrSeconds: 30,
  capacityHighWatermarkTtlSeconds: 15,
  ipdbGenerationTtlSeconds: 86400,
  ipdbBucketCacheTtlSeconds: 86400,
  flowClickCountTtlMs: 5000,
  l0TtlMs: 15000,
};

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function parseJsonObject(text) {
  if (!text) return {};
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function percentile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

export function statsOf(values) {
  const clean = values.map(Number).filter((v) => Number.isFinite(v));
  if (!clean.length) return { n: 0, p50: null, p90: null, p95: null, max: null };
  return {
    n: clean.length,
    p50: percentile(clean, 0.5),
    p90: percentile(clean, 0.9),
    p95: percentile(clean, 0.95),
    max: Math.max(...clean),
  };
}

function countBy(items, pick) {
  const out = {};
  for (const item of items) {
    const key = pick(item);
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

function bucketCounts(values) {
  return {
    le50: values.filter((v) => v <= 50).length,
    le100: values.filter((v) => v > 50 && v <= 100).length,
    le150: values.filter((v) => v > 100 && v <= 150).length,
    le200: values.filter((v) => v > 150 && v <= 200).length,
    gt200: values.filter((v) => v > 200).length,
  };
}

/** 把 AE 原始行展开成分析友好的对象（解析 ctx/reqCtx，提取分段耗时与缓存来源）。 */
export function enrichRows(rows) {
  return rows.map((row) => {
    const req = parseJsonObject(row.reqCtx);
    const ctx = parseJsonObject(row.ctx);
    const perf = ctx.performance && typeof ctx.performance === "object" ? ctx.performance : {};
    const workerMs = Number(row.workerMs ?? 0);
    const configMs = Number(row.configMs ?? 0);
    const ipdbWaitMs = Number(perf.ipdb_wait_ms ?? 0);
    return {
      timestamp: String(row.timestamp ?? ""),
      campaign: String(row.campaign ?? ""),
      clickId: String(row.clickId ?? ""),
      workerMs,
      configMs,
      uniqueMs: Number(row.uniqueMs ?? 0),
      capacityMs: Number(row.capacityMs ?? 0),
      residualMs: workerMs - configMs - ipdbWaitMs,
      httpStatus: Number(row.httpStatus ?? 0),
      schema: Number(row.schema ?? 0),
      offerId: String(row.offerId ?? ""),
      flowId: String(row.flowId ?? ""),
      landingId: String(row.landingId ?? ""),
      country: String(row.country ?? ""),
      isBot: String(row.isBot ?? ""),
      colo: String(req.colo ?? ""),
      botScore: req.bot_score ?? null,
      ipScore: req.ip_score ?? null,
      workerVersion: String(ctx.workerVersion ?? ""),
      cfgSrc: String(ctx.cfgSrc ?? "(kernel)"),
      capSrc: ctx.capSrc ?? null,
      stateTier: ctx.stateTier ?? null,
      outboundAction: ctx.outboundAction ?? null,
      userAgent: String(ctx.userAgent ?? ""),
      ipdbWaitMs,
      ipdbWaitMode: perf.ipdb_wait_mode ?? null,
      configLoadedMs: perf.config_loaded_ms ?? null,
      isolateFirstClick: Boolean(perf.isolate_first_click),
    };
  });
}

/** 慢样本主因分类（入参为 enrichRows 产出的对象或至少含 workerMs/configMs/ipdbWaitMs/campaign）。 */
export function classifySlowRow(row) {
  const workerMs = Number(row.workerMs ?? 0);
  if (workerMs <= 0) return "other_residual";
  if (Number(row.ipdbWaitMs ?? 0) >= workerMs * 0.5) return "ipdb_wait";
  if (Number(row.configMs ?? 0) >= workerMs * 0.5) return "config_read";
  if (String(row.campaign ?? "") === "59") return "kernel_residual";
  return "other_residual";
}

function campaignSummaries(enriched, thresholdMs) {
  const grouped = {};
  for (const row of enriched) (grouped[row.campaign] ??= []).push(row);
  return Object.entries(grouped)
    .map(([campaign, rows]) => {
      const worker = rows.map((r) => r.workerMs);
      return {
        campaign,
        n: rows.length,
        ...statsOf(worker),
        slow: worker.filter((w) => w > thresholdMs).length,
        cfgSrc: countBy(rows, (r) => r.cfgSrc),
        avgConfigMs: Math.round(rows.reduce((s, r) => s + r.configMs, 0) / rows.length),
        avgIpdbWaitMs: Math.round(rows.reduce((s, r) => s + r.ipdbWaitMs, 0) / rows.length),
        avgResidualMs: Math.round(rows.reduce((s, r) => s + r.residualMs, 0) / rows.length),
      };
    })
    .sort((a, b) => b.n - a.n);
}

export function analyzeClicks(rows, { thresholdMs = DEFAULT_THRESHOLD_MS } = {}) {
  const enriched = enrichRows(rows);
  const worker = enriched.map((r) => r.workerMs);
  const slowRows = enriched
    .filter((r) => r.workerMs > thresholdMs)
    .map((r) => ({ ...r, cls: classifySlowRow(r) }))
    .sort((a, b) => b.workerMs - a.workerMs);
  const firstClick = {
    true: statsOf(enriched.filter((r) => r.isolateFirstClick).map((r) => r.workerMs)),
    false: statsOf(enriched.filter((r) => !r.isolateFirstClick).map((r) => r.workerMs)),
  };
  const byClass = countBy(slowRows, (r) => r.cls);
  const classStats = Object.fromEntries(
    Object.keys(byClass).map((cls) => [cls, statsOf(slowRows.filter((r) => r.cls === cls).map((r) => r.workerMs))]),
  );
  return {
    generatedAt: new Date().toISOString(),
    thresholdMs,
    total: enriched.length,
    window: {
      from: enriched.length ? enriched[enriched.length - 1].timestamp : null,
      to: enriched.length ? enriched[0].timestamp : null,
    },
    all: {
      workerMs: statsOf(worker),
      buckets: bucketCounts(worker),
      cfgSrc: countBy(enriched, (r) => r.cfgSrc),
      campaigns: campaignSummaries(enriched, thresholdMs),
      firstClick,
    },
    slow: {
      count: slowRows.length,
      percent: enriched.length ? Number(((slowRows.length / enriched.length) * 100).toFixed(1)) : 0,
      workerMs: statsOf(slowRows.map((r) => r.workerMs)),
      cfgSrc: countBy(slowRows, (r) => r.cfgSrc),
      byClass,
      classStats,
      byCampaign: countBy(slowRows, (r) => r.campaign),
      rows: slowRows,
    },
  };
}

function findFlag(flags, key) {
  return Array.isArray(flags) ? flags.find((flag) => flag && flag.key === key) : undefined;
}

function flagValue(flag) {
  if (!flag || !flag.variations) return null;
  const name = flag.default_variation;
  const value = name && flag.variations[name] !== undefined ? flag.variations[name] : null;
  return value && typeof value === "object" ? value : null;
}

/** 根据 Flagship flags + Worker vars 计算每个 runtime-tunables 键的生效值与来源，并指出缺键。 */
export function summarizeTunables({ flags, workerVars }) {
  const runtime = findFlag(flags, "runtime-tunables");
  const kernel = findFlag(flags, "click-kernel-routing");
  const values = flagValue(runtime) ?? {};
  const missing = TUNABLES_KEYS.filter((key) => !(key in values));
  const tunables = TUNABLES_KEYS.map((key) => {
    const flagRaw = values[key];
    const flagVal = typeof flagRaw === "number" && Number.isFinite(flagRaw) ? flagRaw : undefined;
    const envKey = TUNABLES_ENV[key] ?? null;
    const envRaw = envKey ? workerVars?.[envKey] : undefined;
    const envNum = envRaw !== undefined && envRaw !== "" ? Number(envRaw) : Number.NaN;
    const envVal = Number.isFinite(envNum) ? envNum : undefined;
    return {
      key,
      flagValue: flagVal ?? null,
      envKey,
      envValue: envVal ?? null,
      effective: flagVal ?? envVal ?? TUNABLES_DEFAULTS[key] ?? null,
      source: flagVal !== undefined ? "flagship" : envVal !== undefined ? "env" : "default",
    };
  });
  return {
    capturedAt: new Date().toISOString(),
    runtimeTunables: {
      enabled: runtime?.enabled ?? null,
      updatedAt: runtime?.updated_at ?? null,
      value: values,
    },
    kernelRouting: {
      enabled: kernel?.enabled ?? null,
      updatedAt: kernel?.updated_at ?? null,
      value: flagValue(kernel),
    },
    missingTunables: missing,
    tunables,
  };
}

function markdownTableRow(cells) {
  return `| ${cells.map((c) => String(c ?? "-").replace(/\|/g, "\\|")).join(" | ")} |`;
}

export function buildMarkdownReport(analysis, { title, config = null, maxRows = 200 } = {}) {
  const lines = [];
  const push = (line = "") => lines.push(line);
  push(`# ${title ?? "点击慢路径报告"}`);
  push("");
  push(
    `> 采样：Analytics Engine 最近 ${analysis.total} 条点击（timestamp DESC）；` +
      `阈值 workerMs > ${analysis.thresholdMs}ms（严格大于）；` +
      `窗口 ${analysis.window.from ?? "?"} ~ ${analysis.window.to ?? "?"}（UTC）；生成时间 ${analysis.generatedAt}。`,
  );
  push(
    "> Worker 耗时口径：AE `double7`（bridgeTimeMs），与 `Server-Timing worker;dur` 同源；" +
      "`residual = workerMs − configMs − ipdbWaitMs`（其余选路/容量/出站等未归因段）。",
  );
  push("");
  push("## 结论摘要");
  push("");
  const all = analysis.all;
  push(`- 全量 workerMs：P50=${all.workerMs.p50}ms ｜ P95=${all.workerMs.p95}ms ｜ max=${all.workerMs.max}ms`);
  push(
    `- >${analysis.thresholdMs}ms：**${analysis.slow.count}/${analysis.total}（${analysis.slow.percent}%）**，` +
      `P50=${analysis.slow.workerMs.p50}ms ｜ P95=${analysis.slow.workerMs.p95}ms ｜ max=${analysis.slow.workerMs.max}ms`,
  );
  push(
    `- 冷 isolate（first_click=true）：n=${all.firstClick.true.n} P50=${all.firstClick.true.p50}ms；` +
      `warm：n=${all.firstClick.false.n} P50=${all.firstClick.false.p50}ms`,
  );
  push(`- 全量 cfgSrc：${JSON.stringify(all.cfgSrc)}；慢样本 cfgSrc：${JSON.stringify(analysis.slow.cfgSrc)}`);
  push("");
  push("### 慢样本主因分类");
  push("");
  push("| 类别 | 条数 | 占慢样本 | P50/P95/max |");
  push("|---|---:|---:|---|");
  const desc = {
    ipdb_wait: "ipdb_wait_ms ≥ 0.5×workerMs（bot_enforce 同步等待）",
    config_read: "configMs ≥ 0.5×workerMs（L1 miss → KV/D1）",
    kernel_residual: "campaign 59 kernel 路径，cfg/ipdb 低，残差未归因",
    other_residual: "其余（选路 / limit_clicks / 出站等未归因）",
  };
  for (const [cls, count] of Object.entries(analysis.slow.byClass).sort((a, b) => b[1] - a[1])) {
    const st = analysis.slow.classStats[cls];
    push(
      markdownTableRow([
        `${cls}（${desc[cls] ?? ""}）`,
        count,
        `${((count / Math.max(1, analysis.slow.count)) * 100).toFixed(1)}%`,
        `${st.p50}/${st.p95}/${st.max}`,
      ]),
    );
  }
  push("");
  push("### 按 campaign");
  push("");
  push("| campaign | n | P50 | P95 | max | >阈值 | cfgSrc |");
  push("|---|---:|---:|---:|---:|---:|---|");
  for (const c of all.campaigns) {
    push(markdownTableRow([c.campaign, c.n, c.p50, c.p95, c.max, c.slow, JSON.stringify(c.cfgSrc)]));
  }
  push("");
  if (config) {
    push("## 缓存配置复核（生产快照）");
    push("");
    push(`- 采集时间：${config.capturedAt}`);
    push(`- Flagship runtime-tunables：\`${JSON.stringify(config.runtimeTunables.value)}\``);
    push(`- Flagship click-kernel-routing：\`${JSON.stringify(config.kernelRouting.value)}\``);
    push(
      `- **runtime-tunables 缺键**：${config.missingTunables.length ? config.missingTunables.join("、") : "无（覆盖全部 schema 键）"}` +
        "（缺键只能走 env/默认，需重部署才能改）",
    );
    push("");
    push("| 键 | Flagship | env（生产） | 生效值 | 来源 |");
    push("|---|---:|---|---:|---|");
    for (const row of config.tunables) {
      push(
        markdownTableRow([
          row.key,
          row.flagValue ?? "-",
          row.envKey ? `${row.envKey}=${row.envValue ?? "-"}` : "（无）",
          row.effective ?? "-",
          row.source,
        ]),
      );
    }
    push("");
  }
  push(`## 慢样本逐条明细（${analysis.slow.rows.length} 条）`);
  push("");
  push("| ts | camp | worker | cls | cfgSrc | cfgMs | ipdbMs | resid | colo | offer/flow | bot/http | ver | first |");
  push("|---|---|---:|---|---|---:|---:|---:|---|---|---|---|---|");
  for (const r of analysis.slow.rows.slice(0, maxRows)) {
    push(
      markdownTableRow([
        r.timestamp,
        r.campaign,
        r.workerMs,
        r.cls,
        r.cfgSrc,
        r.configMs,
        r.ipdbWaitMs,
        r.residualMs,
        r.colo || "?",
        `${r.offerId || "-"}/${r.flowId || "-"}`,
        `${r.isBot}/${r.httpStatus}`,
        r.workerVersion ? r.workerVersion.slice(0, 8) : "?",
        r.isolateFirstClick,
      ]),
    );
  }
  if (analysis.slow.rows.length > maxRows) {
    push("");
    push(`...（其余 ${analysis.slow.rows.length - maxRows} 条见 slow.json）`);
  }
  push("");
  return `${lines.join("\n")}\n`;
}

/** 生产配置快照：Worker settings（plain_text vars）+ Flagship self 的 flag 列表（只读 GET）。 */
export async function fetchConfigSnapshot({ token, account, workerName, flagshipAppId, fetchImpl = globalThis.fetch }) {
  const headers = { authorization: `Bearer ${token}` };
  const settingsRes = await fetchImpl(
    `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${workerName}/settings`,
    { headers },
  );
  if (!settingsRes.ok) throw new Error(`Worker settings HTTP ${settingsRes.status}`);
  const settings = await settingsRes.json();
  const workerVars = Object.fromEntries(
    (settings.result?.bindings ?? [])
      .filter((binding) => binding.type === "plain_text")
      .map((binding) => [binding.name, binding.text]),
  );
  const flagsRes = await fetchImpl(
    `https://api.cloudflare.com/client/v4/accounts/${account}/flagship/apps/${flagshipAppId}/flags`,
    { headers },
  );
  if (!flagsRes.ok) throw new Error(`Flagship flags HTTP ${flagsRes.status}`);
  const flagsJson = await flagsRes.json();
  return { workerVars, flags: flagsJson.result ?? [] };
}

function readWranglerDefaults() {
  try {
    const text = readFileSync(resolve(import.meta.dirname, "../../../wrangler.jsonc"), "utf8");
    const name = /"name"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? "keitaro-benchmark-cf";
    const appId = /"app_id"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? "";
    return { workerName: name, flagshipAppId: appId };
  } catch {
    return { workerName: "keitaro-benchmark-cf", flagshipAppId: "" };
  }
}

function buildSql(dataset, limit) {
  return (
    "SELECT timestamp, index1 AS campaign, double7 AS workerMs, double8 AS schema, double11 AS httpStatus, " +
    "double14 AS configMs, double15 AS uniqueMs, double16 AS capacityMs, blob1 AS clickId, blob2 AS offerId, " +
    "blob3 AS flowId, blob4 AS landingId, blob6 AS country, blob10 AS isBot, blob19 AS reqCtx, blob20 AS ctx " +
    `FROM ${dataset} ORDER BY timestamp DESC LIMIT ${limit}`
  );
}

function buildIssueTitle(analysis, thresholdMs) {
  return `点击慢路径报告：${analysis.slow.count}/${analysis.total} 条 >${thresholdMs}ms（${analysis.window.from ?? "?"} ~ ${analysis.window.to ?? "?"}）`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const limit = Number(args.limit ?? 500);
  const thresholdMs = Number(args.threshold ?? DEFAULT_THRESHOLD_MS);
  const dataset = String(args.dataset ?? DEFAULT_DATASET);
  if (!/^[A-Za-z0-9_]+$/.test(dataset)) {
    console.error(`dataset 非法：${dataset}`);
    process.exit(2);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) {
    console.error(`--limit 需为 1..10000 的整数，got ${args.limit}`);
    process.exit(2);
  }
  if (!Number.isFinite(thresholdMs) || thresholdMs < 0) {
    console.error(`--threshold 需为非负数字，got ${args.threshold}`);
    process.exit(2);
  }

  const rows = await queryAeSql(buildSql(dataset, limit));
  const analysis = analyzeClicks(rows, { thresholdMs });

  let config = null;
  if (args["with-config"]) {
    try {
      const { token, account } = {
        token: process.env.CLOUDFLARE_API_TOKEN,
        account: process.env.CLOUDFLARE_ACCOUNT_ID,
      };
      if (!token || !account) throw new Error("缺少 CLOUDFLARE_API_TOKEN 或 CLOUDFLARE_ACCOUNT_ID");
      const defaults = readWranglerDefaults();
      const raw = await fetchConfigSnapshot({
        token,
        account,
        workerName: String(args.worker ?? defaults.workerName),
        flagshipAppId: String(args["flagship-app"] ?? defaults.flagshipAppId),
      });
      config = summarizeTunables(raw);
    } catch (error) {
      console.error(
        `[click-slow-report] 配置快照失败（继续输出点击报告）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = resolve(String(args.out ?? join("tmp", `click-slow-report-${ts}`)));
  mkdirSync(outDir, { recursive: true });
  const reportPath = join(outDir, "report.md");
  writeFileSync(reportPath, buildMarkdownReport(analysis, { config }), "utf8");
  writeFileSync(join(outDir, "slow.json"), JSON.stringify(analysis.slow.rows, null, 2), "utf8");
  writeFileSync(join(outDir, "rows.json"), JSON.stringify(rows), "utf8");
  if (config) writeFileSync(join(outDir, "config.json"), JSON.stringify(config, null, 2), "utf8");

  if (args.json) {
    console.log(JSON.stringify(analysis, null, 2));
  } else {
    console.log(
      `[click-slow-report] n=${analysis.total} slow(>${thresholdMs}ms)=${analysis.slow.count} ` +
        `(${analysis.slow.percent}%) P50=${analysis.all.workerMs.p50}ms P95=${analysis.all.workerMs.p95}ms max=${analysis.all.workerMs.max}ms`,
    );
    console.log(`[click-slow-report] classes=${JSON.stringify(analysis.slow.byClass)}`);
    console.log(`[click-slow-report] report=${reportPath}`);
    console.log(`[click-slow-report] slow=${join(outDir, "slow.json")} rows=${join(outDir, "rows.json")}`);
    if (config) console.log(`[click-slow-report] missingTunables=${JSON.stringify(config.missingTunables)}`);
  }

  if (args.issue) {
    const labels = String(args.labels ?? "area/click-path,p2");
    const deliver = resolve(import.meta.dirname, "module-deliver.mjs");
    const issueArgs = [
      deliver,
      "issue",
      "--title",
      String(args.title ?? buildIssueTitle(analysis, thresholdMs)),
      "--body",
      reportPath,
      "--labels",
      labels,
    ];
    const r = spawnSync(process.execPath, issueArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (r.status !== 0) {
      console.error(`[click-slow-report] 创建 Issue 失败：${`${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-500)}`);
      process.exit(1);
    }
    console.log(`[click-slow-report] issue: ${(r.stdout ?? "").trim()}`);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
