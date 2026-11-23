// latency-probe.mjs —— #379 点击热路径首跳响应头测速。
// 用法：node latency-probe.mjs <clickUrl> [n=20] [timeoutMs=20000]
// 连续发送 n 次 GET，不跟随重定向。仅对成功首跳统计 TTFB 和 worker;dur（ms）。
// 退出码：0 至少一次成功，1 无成功样本，2 参数无效。

const rawUrl = process.argv[2];
const n = Number(process.argv[3] ?? 20);
const timeoutMs = Number(process.argv[4] ?? 20000);
let url;
try {
  url = new URL(rawUrl);
} catch {
  // The usage message deliberately omits the invalid input.
}
if (
  !url ||
  !["http:", "https:"].includes(url.protocol) ||
  url.username ||
  url.password ||
  !Number.isSafeInteger(n) ||
  n < 1 ||
  !Number.isInteger(timeoutMs) ||
  timeoutMs < 1 ||
  timeoutMs > 2_147_483_647
) {
  console.error("usage: node latency-probe.mjs <clickUrl> [n=20] [timeoutMs=20000]");
  process.exit(2);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.ceil((p / 100) * sorted.length) - 1];
}

function summarize(samples) {
  const sorted = samples.sort((a, b) => a - b);
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
  return {
    median_p50: percentile(sorted, 50),
    p90: percentile(sorted, 90),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    min: sorted[0] ?? null,
    max: sorted.at(-1) ?? null,
    mean: sorted.length ? Math.round(mean * 100) / 100 : null,
  };
}

function workerDuration(header) {
  // A quoted description can contain commas and semicolons.
  const metrics = header?.match(/(?:[^",]|"(?:[^"\\]|\\.)*")+/g) ?? [];
  for (const metric of metrics) {
    const [name, ...parameters] = metric.match(/(?:[^";]|"(?:[^"\\]|\\.)*")+/g) ?? [];
    if (name?.trim() !== "worker") continue;
    for (const parameter of parameters) {
      const match = /^\s*dur\s*=\s*(?:"(\d+(?:\.\d+)?)"|(\d+(?:\.\d+)?))\s*$/.exec(parameter);
      if (!match) continue;
      const duration = Number(match[1] ?? match[2]);
      if (Number.isFinite(duration)) return duration;
    }
  }
  return null;
}

const redirects = new Set([301, 302, 303, 307, 308]);
const ttfbSamples = [];
const workerSamples = [];
const statusCounts = {};
const failures = { http_status: 0, timeout: 0, network_error: 0 };
for (let i = 0; i < n; i++) {
  const signal = AbortSignal.timeout(timeoutMs);
  const start = performance.now();
  let response;
  try {
    response = await fetch(url, { redirect: "manual", signal });
  } catch {
    failures[signal.aborted ? "timeout" : "network_error"]++;
    continue;
  }
  const ttfb = performance.now() - start;
  const { status, headers } = response;
  statusCounts[status] = (statusCounts[status] ?? 0) + 1;
  if (response.ok || (redirects.has(status) && headers.get("location")?.trim())) {
    ttfbSamples.push(ttfb);
    const duration = workerDuration(headers.get("server-timing"));
    if (duration !== null) workerSamples.push(duration);
  } else {
    failures.http_status++;
  }
  // Release the response body without adding its download time to the sample.
  await response.body?.cancel().catch(() => {});
}

console.log(
  JSON.stringify(
    {
      url: url.origin,
      n,
      successful: ttfbSamples.length,
      failed: n - ttfbSamples.length,
      status_counts: statusCounts,
      failures,
      metric: "first_hop_ttfb_ms",
      ...summarize(ttfbSamples),
      worker_ms: {
        n: workerSamples.length,
        missing: ttfbSamples.length - workerSamples.length,
        ...summarize(workerSamples),
      },
    },
    null,
    2,
  ),
);
if (!ttfbSamples.length) process.exitCode = 1;
