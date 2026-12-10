// warm-after-deploy.mjs —— #1187 部署后「预热 + 分段耗时打印」手动工具。
//
// 做什么：对每个 Campaign ID 打 1–2 次**真实点击**（GET {TRACKER_ORIGIN}/c/<campaignId>，不跟随跳转），
//         解析响应头 Server-Timing，打印 ph-* 分段（与 AE d14–d16 同一口径，见 src/lib/ae.ts）。
// 为什么：改版部署后配置缓存是版本化键，换版后的第一次点击是冷击（回源 D1 ≈ 数百 ms）。
//         先在发布后手动打热一次，再看真实用户 P50，能避免把「部署后第一次点击」误判成回归（#1187）。
//
// ⚠️ 这些是真实点击，不是 dry-run：
//   - 会写 AE 点击行（报表 / Click log / rollup 的分母都会 +1）；
//   - 会消耗 Flow 的 limit_clicks 名额（有限额的 Flow 会被提前打满）；
//   - 会推进唯一性窗口 / 访客绑定状态，改变之后真实用户的判重结果；
//   - 会占用容量计数（DO / D1 容量）等不可撤销的服务端状态。
//   → 只在「刚部署完、需要把冷缓存打热」时由人手动执行，或跑在有人明确批准的 CI job 里。
//   → **不要**把它接进 .github/workflows/deploy.yml 自动执行：每次发布都会产生真实点击，
//     属于业务决策，需用户单独同意（本 PR 只提供脚本，不接线）。
//
// 用法：
//   TRACKER_ORIGIN=https://p.isuyee.com node ops/scripts/dev/warm-after-deploy.mjs 12 34 56
//   TRACKER_ORIGIN=https://p.isuyee.com WARM_CLICKS=2 node ops/scripts/dev/warm-after-deploy.mjs 12
//   TRACKER_ORIGIN=https://p.isuyee.com WARM_CAMPAIGN_IDS=12,34 node ops/scripts/dev/warm-after-deploy.mjs
//   可选：WARM_TIMEOUT_MS=15000（默认 15000）、WARM_USER_AGENT=<UA 覆盖>（默认桌面 Chrome UA，
//        避免被 Bot 判定改走别的分支；WARM_CLICKS 只接受 1–2）。
//
// 输出：每个 Campaign 每击一行（状态 / 客户端 TTFB / Server-Timing worker / 三段耗时），
//       随后打印原始 Server-Timing 与逐 Campaign、整体汇总；末尾给出下一步看 AE 的 SQL 提示。
// 退出码：0 = 全部点击都拿到有效响应且带 Server-Timing；1 = 有 Campaign/点击失败；2 = 参数错误。

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
// 桌面 Chrome UA：让点击走与真人一致的 Bot 判定分支（可用 WARM_USER_AGENT 覆盖）。
const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function fail(message) {
  console.error(`[warm-after-deploy] ${message}`);
  console.error(
    "usage: TRACKER_ORIGIN=https://p.isuyee.com [WARM_CLICKS=1] node ops/scripts/dev/warm-after-deploy.mjs <campaignId> [campaignId...]",
  );
  process.exit(2);
}

function parseOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    return null;
  return url.origin;
}

function parseCampaignIds(values) {
  const ids = [];
  for (const raw of values) {
    for (const part of String(raw).split(",")) {
      const value = part.trim();
      if (!value) continue;
      // /c/:token 的 public Campaign 入口只接受正整数 ID（见 src/routes/click.ts）。
      if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) return null;
      if (!ids.includes(value)) ids.push(value);
    }
  }
  return ids.length ? ids : null;
}

/** 解析 Server-Timing：支持 name;dur=1.2;desc="a,b" 的引号描述（逗号/分号可出现在 desc 里）。 */
function parseServerTiming(header) {
  const metrics = header?.match(/(?:[^",]|"(?:[^"\\]|\\.)*")+/g) ?? [];
  const entries = [];
  for (const metric of metrics) {
    const [name, ...parameters] = metric.match(/(?:[^";]|"(?:[^"\\]|\\.)*")+/g) ?? [];
    const label = name?.trim();
    if (!label) continue;
    const entry = { name: label, dur: null, desc: null };
    for (const parameter of parameters) {
      const dur = /^\s*dur\s*=\s*(?:"(\d+(?:\.\d+)?)"|(\d+(?:\.\d+)?))\s*$/.exec(parameter);
      if (dur) entry.dur = Number(dur[1] ?? dur[2]);
      const desc = /^\s*desc\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(parameter);
      if (desc) entry.desc = desc[1];
    }
    entries.push(entry);
  }
  return entries;
}

/**
 * 与 src/routes/click.ts 的 clickPhaseSegments / AE d14–d16 同口径：
 * 只用 ph-* 检查点的差值，两端标记缺一 → 0（未采集，不代表 0ms）。
 */
function phaseSegments(entries) {
  const byMark = new Map();
  for (const entry of entries)
    if (entry.name.startsWith("ph-") && entry.dur !== null) byMark.set(entry.name, entry.dur);
  const between = (from, to) => {
    const start = byMark.get(`ph-${from}`);
    const end = byMark.get(`ph-${to}`);
    return start === undefined || end === undefined ? 0 : Math.max(0, Math.round(end - start));
  };
  return {
    configMs: between("start", "config-loaded"),
    uniqueMs: between("pre-uniqueness", "post-uniqueness"),
    capacityMs: between("pre-capacity-offer", "post-capacity-offer"),
  };
}

/** 从 Server-Timing 里取 cfg-src / cap-src 这类「标记 span」（dur 恒为 0，值是名字后缀）。 */
function taggedSources(entries, prefix) {
  return entries
    .map((entry) => entry.name)
    .filter((name) => name.startsWith(`${prefix}:`))
    .map((name) => name.slice(prefix.length + 1));
}

function workerMs(entries) {
  return entries.find((entry) => entry.name === "worker" && entry.dur !== null)?.dur ?? null;
}

async function click(origin, campaignId, attempt, timeoutMs, userAgent) {
  const url = `${origin}/c/${campaignId}`;
  const signal = AbortSignal.timeout(timeoutMs);
  const startedAt = performance.now();
  let response;
  try {
    response = await fetch(url, {
      redirect: "manual",
      signal,
      headers: { "user-agent": userAgent, accept: "text/html,*/*" },
    });
  } catch (error) {
    return { url, attempt, ok: false, reason: signal.aborted ? "timeout" : `network_error: ${error?.name ?? "error"}` };
  }
  const ttfbMs = performance.now() - startedAt;
  const status = response.status;
  const location = response.headers.get("location");
  const entries = parseServerTiming(response.headers.get("server-timing"));
  // 必须释放响应体，否则 200/HTML 分支会挂住连接；也不跟随跳转（绝不请求下游 Offer）。
  await response.body?.cancel().catch(() => undefined);
  const valid = REDIRECTS.has(status) ? Boolean(location?.trim()) : status >= 200 && status < 300;
  const hasTiming = entries.length > 0;
  return {
    url,
    attempt,
    status,
    ttfbMs,
    ok: valid && hasTiming,
    reason: !valid ? `http_${status}` : hasTiming ? undefined : "missing_server_timing",
    location: Boolean(location?.trim()),
    entries,
    workerMs: workerMs(entries),
    segments: phaseSegments(entries),
    cfgSrc: taggedSources(entries, "cfg-src")[0] ?? "unknown",
    capSrc: taggedSources(entries, "cap-src")[0] ?? "unknown",
  };
}

async function main() {
  const origin = parseOrigin(process.env.TRACKER_ORIGIN ?? "");
  if (!origin) fail("需显式提供 TRACKER_ORIGIN（http(s) 起源，不带路径/查询/凭据），脚本不会猜生产域名");
  const campaignIds = parseCampaignIds(
    process.argv.slice(2).length ? process.argv.slice(2) : (process.env.WARM_CAMPAIGN_IDS ?? "").split(","),
  );
  if (!campaignIds) fail("Campaign ID 必须是逗号/空格分隔的正整数（/c/<campaignId> public 入口）");
  const clicks = Number(process.env.WARM_CLICKS ?? 1);
  if (!Number.isInteger(clicks) || clicks < 1 || clicks > 2)
    fail("WARM_CLICKS 只接受 1 或 2（再多会明显污染报表/限额）");
  const timeoutMs = Number(process.env.WARM_TIMEOUT_MS ?? 15_000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) fail("WARM_TIMEOUT_MS 非法");
  const userAgent = process.env.WARM_USER_AGENT?.trim() || DEFAULT_USER_AGENT;

  console.log(
    `[warm-after-deploy] origin=${origin} campaigns=${campaignIds.length} clicks/campaign=${clicks} timeout=${timeoutMs}ms`,
  );
  console.log("[warm-after-deploy] ⚠️ 真实点击：会写 AE、占 Flow 名额、推进唯一性/容量状态（见文件头风险说明）");

  const results = [];
  for (const campaignId of campaignIds) {
    for (let attempt = 1; attempt <= clicks; attempt++) {
      const result = await click(origin, campaignId, attempt, timeoutMs, userAgent);
      results.push({ campaignId, ...result });
      if (!result.ok) {
        const detail = result.reason ?? `status=${result.status}`;
        console.log(`[warm-after-deploy] campaign ${campaignId} click ${attempt}/${clicks} → ✗ ${detail}`);
        continue;
      }
      const worker = result.workerMs === null ? "n/a" : `${result.workerMs.toFixed(1)}ms`;
      console.log(
        `[warm-after-deploy] campaign ${campaignId} click ${attempt}/${clicks} → ${result.status}` +
          ` ttfb=${result.ttfbMs.toFixed(1)}ms worker=${worker}` +
          ` cfg=${result.cfgSrc} cap=${result.capSrc}` +
          ` segments(config=${result.segments.configMs}ms unique=${result.segments.uniqueMs}ms capacity=${result.segments.capacityMs}ms)`,
      );
      console.log(`[warm-after-deploy]   server-timing: ${JSON.stringify(result.entries)}`);
    }
  }

  const failed = results.filter((result) => !result.ok);
  console.log(
    `[warm-after-deploy] summary: campaigns=${campaignIds.length} clicks=${results.length} failed=${failed.length}`,
  );
  if (!failed.length) {
    console.log(
      "[warm-after-deploy] 下一步：用 AE double14–double16 按小时聚合（与本次打印同口径），" +
        "示例 SQL 见 PR #1187 正文；冷→热对比可隔 30s 再跑一次本脚本。",
    );
    return;
  }
  console.error("[warm-after-deploy] 失败明细：");
  for (const result of failed) {
    console.error(
      `  campaign ${result.campaignId} click ${result.attempt} → ${result.reason ?? `status=${result.status}`}`,
    );
  }
  process.exitCode = 1;
}

await main();
