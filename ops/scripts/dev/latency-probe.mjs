// latency-probe.mjs —— #379 点击热路径首跳响应头测速。
// node latency-probe.mjs <clickUrl> [n=20] [timeoutMs=20000] [expectedDestination] [p95BelowMs=200]
// Sequential GET, no redirect following. With expectedDestination, all attempts must
// return 302 to the given origin/path and client P95 must be below the threshold.
// Exit: 0 diagnostic or acceptance pass, 1 failed, 2 invalid arguments.

import {
  MIN_ACCEPTANCE_SAMPLES,
  STRICT_P95_MS,
  sampleTemperature,
  strictProbePasses,
} from "./latency-probe-evidence.mjs";

const rawUrl = process.argv[2];
const n = Number(process.argv[3] ?? 20);
const timeoutMs = Number(process.argv[4] ?? 20000);
const expectedArgument = process.argv[5];
const targetMs = Number(process.argv[6] ?? STRICT_P95_MS);
let url;
let expected;
try {
  url = new URL(rawUrl);
  if (expectedArgument !== undefined) expected = new URL(expectedArgument);
} catch {
  // The usage message deliberately omits the invalid input.
}
if (
  !url ||
  !["http:", "https:"].includes(url.protocol) ||
  url.username ||
  url.password ||
  (expectedArgument !== undefined &&
    (!expected ||
      !["http:", "https:"].includes(expected.protocol) ||
      expected.username ||
      expected.password ||
      expected.search ||
      expected.hash)) ||
  !Number.isSafeInteger(n) ||
  n < 1 ||
  !Number.isInteger(timeoutMs) ||
  timeoutMs < 1 ||
  timeoutMs > 2_147_483_647 ||
  !Number.isSafeInteger(targetMs) ||
  targetMs < 1 ||
  targetMs > STRICT_P95_MS ||
  process.argv.length > 7
) {
  console.error(
    "usage: node latency-probe.mjs <clickUrl> [n=20] [timeoutMs=20000] [expectedDestination] [p95BelowMs=200]",
  );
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

function destinationMatches(location) {
  if (!location?.trim()) return false;
  try {
    const target = new URL(location, url);
    return (
      !target.username && !target.password && target.origin === expected.origin && target.pathname === expected.pathname
    );
  } catch {
    return false;
  }
}

function configSource(timing) {
  const metrics = timing?.match(/(?:[^",]|"(?:[^"\\]|\\.)*")+/g) ?? [];
  for (const metric of metrics) {
    const match = /^\s*cfg-src:(memo|cache|kv|d1)\s*(?:;|$)/.exec(metric);
    if (match) return match[1];
  }
  return "unknown";
}

const redirects = new Set([301, 302, 303, 307, 308]);
const ttfbSamples = [];
const workerSamples = [];
const statusCounts = {};
const failures = { http_status: 0, timeout: 0, network_error: 0 };
const bySource = { memo: [], cache: [], kv: [], d1: [], unknown: [] };
const byTemperature = { hot: [], cold: [], unknown: [] };
const workerByTemperature = { hot: [], cold: [], unknown: [] };
let wrongDestination = 0;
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
  const location = headers.get("location");
  const valid = expected
    ? status === 302 && destinationMatches(location)
    : response.ok || (redirects.has(status) && location?.trim());
  if (valid) {
    ttfbSamples.push(ttfb);
    const timing = headers.get("server-timing");
    if (expected) bySource[configSource(timing)].push(ttfb);
    const temperature = sampleTemperature(timing);
    byTemperature[temperature].push(ttfb);
    const duration = workerDuration(timing);
    if (duration !== null) {
      workerSamples.push(duration);
      workerByTemperature[temperature].push(duration);
    }
  } else {
    if (expected && status === 302) wrongDestination++;
    else failures.http_status++;
  }
  // Release the response body without adding its download time to the sample.
  await response.body?.cancel().catch(() => {});
}

const client = summarize(ttfbSamples);
const passed = strictProbePasses(n, ttfbSamples.length, client.p95, targetMs);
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
      ...client,
      ...(expected
        ? {
            acceptance: {
              passed,
              p95_below_ms: targetMs,
              min_samples: MIN_ACCEPTANCE_SAMPLES,
              wrong_destination: wrongDestination,
            },
            by_config_source: Object.fromEntries(
              Object.entries(bySource).map(([source, samples]) => [
                source,
                { n: samples.length, ...summarize(samples) },
              ]),
            ),
          }
        : {}),
      by_temperature: {
        hot: { n: byTemperature.hot.length, ...summarize(byTemperature.hot) },
        cold: { n: byTemperature.cold.length, ...summarize(byTemperature.cold) },
        unknown: byTemperature.unknown.length,
      },
      worker_by_temperature: Object.fromEntries(
        Object.entries(workerByTemperature).map(([temperature, samples]) => [
          temperature,
          { n: samples.length, missing: byTemperature[temperature].length - samples.length, ...summarize(samples) },
        ]),
      ),
      cohort_evidence: {
        min_samples_per_cohort: MIN_ACCEPTANCE_SAMPLES,
        complete: [workerByTemperature.hot, workerByTemperature.cold].every(
          (samples) => samples.length >= MIN_ACCEPTANCE_SAMPLES,
        ),
      },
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
if (expected ? !passed : !ttfbSamples.length) process.exitCode = 1;
