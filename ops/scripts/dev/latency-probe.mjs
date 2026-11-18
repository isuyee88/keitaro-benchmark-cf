// latency-probe.mjs —— #379 点击热路径 p50/p95 测速（部署后自动测速用；不改热路径）。
// 用法：node latency-probe.mjs <clickUrl> [n=20] [timeoutMs=20000]
//   连续 n 次 GET clickUrl，记录总耗时（ms），输出 p50/p95/p99/min/max/mean。
// 依赖：一个可用 Campaign 点击链接（如 p.isuyee.com/c/<id>）。
export {};
const url = process.argv[2];
const n = Number(process.argv[3] ?? 20);
const timeoutMs = Number(process.argv[4] ?? 20000);
if (!url) {
  console.error("usage: node latency-probe.mjs <clickUrl> [n=20]");
  process.exit(2);
}
function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}
const samples = [];
for (let i = 0; i < n; i++) {
  const start = performance.now();
  try {
    await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    samples.push(performance.now() - start);
  } catch (e) {
    samples.push(performance.now() - start);
    // 记录含错误的耗时；据此判定网络抖动（属于测速本身应暴露的信号）。
  }
}
samples.sort((a, b) => a - b);
const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
console.log(
  JSON.stringify(
    {
      url,
      n: samples.length,
      median_p50: percentile(samples, 50),
      p90: percentile(samples, 90),
      p95: percentile(samples, 95),
      p99: percentile(samples, 99),
      min: samples[0],
      max: samples[samples.length - 1],
      mean: Math.round(mean * 100) / 100,
    },
    null,
    2,
  ),
);
