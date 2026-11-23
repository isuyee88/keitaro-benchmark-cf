#!/usr/bin/env node
/**
 * Click 302 Redirect Performance Test
 *
 * Measures p50/p95/p99 latency of tracking link redirects
 * Target: p95 < 300ms
 */
import { chromium } from "playwright";

const CAMPAIGN_URL = process.argv[2] || "https://p.isuyee.com/go/test-campaign";
const ITERATIONS = parseInt(process.argv[3]) || 100;

console.log(`[302-perf] Testing ${CAMPAIGN_URL}`);
console.log(`[302-perf] Iterations: ${ITERATIONS}`);
console.log(`[302-perf] Target: p95 < 300ms\n`);

const latencies = [];
const browser = await chromium.launch({ headless: true });

for (let i = 0; i < ITERATIONS; i++) {
  const context = await browser.newContext();
  const page = await context.newPage();

  const start = Date.now();
  let redirectLatency = null;

  page.on("response", (response) => {
    if (response.status() === 302 && redirectLatency === null) {
      redirectLatency = Date.now() - start;
      latencies.push(redirectLatency);
    }
  });

  try {
    await page.goto(CAMPAIGN_URL, { waitUntil: "domcontentloaded", timeout: 5000 });
  } catch (err) {
    // Expected: redirect will cause navigation error
  }

  await context.close();

  if ((i + 1) % 10 === 0) {
    process.stdout.write(`\r[302-perf] Progress: ${i + 1}/${ITERATIONS}`);
  }
}

await browser.close();

console.log(`\n\n[302-perf] Results (${latencies.length} samples):`);

// Calculate percentiles
latencies.sort((a, b) => a - b);
const p50 = latencies[Math.floor(latencies.length * 0.5)];
const p95 = latencies[Math.floor(latencies.length * 0.95)];
const p99 = latencies[Math.floor(latencies.length * 0.99)];
const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length;

console.log(`  Average: ${avg.toFixed(0)}ms`);
console.log(`  p50: ${p50}ms ${p50 < 150 ? "✅" : "⚠️"} (target <150ms)`);
console.log(`  p95: ${p95}ms ${p95 < 300 ? "✅" : "❌"} (target <300ms)`);
console.log(`  p99: ${p99}ms`);
console.log(`  Min: ${latencies[0]}ms`);
console.log(`  Max: ${latencies[latencies.length - 1]}ms`);

// Save results
const report = {
  url: CAMPAIGN_URL,
  iterations: ITERATIONS,
  timestamp: new Date().toISOString(),
  latencies: { avg, p50, p95, p99, min: latencies[0], max: latencies[latencies.length - 1] },
  passed: p95 < 300,
  samples: latencies,
};

await import("fs").then((fs) =>
  fs.promises.writeFile(`tmp/302-perf-${Date.now()}.json`, JSON.stringify(report, null, 2)),
);

console.log(`\n[302-perf] ${report.passed ? "✅ PASSED" : "❌ FAILED"}`);
process.exit(report.passed ? 0 : 1);
