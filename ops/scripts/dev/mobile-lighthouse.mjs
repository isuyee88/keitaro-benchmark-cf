#!/usr/bin/env node
/**
 * Mobile Lighthouse CI — 移动端性能审计
 *
 * Usage: node ops/scripts/dev/mobile-lighthouse.mjs
 */
import lighthouse from "lighthouse";
import { chromium } from "playwright";
import { writeFileSync } from "fs";

const URL = "https://p.isuyee.com";
const THRESHOLDS = { performance: 90, accessibility: 90, "best-practices": 90, seo: 90 };
const ASSERT = true;

async function runMobileLighthouse() {
  console.log("[mobile-lighthouse] Starting Mobile Lighthouse CI");
  console.log(`  URL: ${URL}`);
  console.log(`  Thresholds: ${JSON.stringify(THRESHOLDS)}`);
  console.log(`  Assert: ${ASSERT}\n`);

  // Launch browser with remote debugging
  const browser = await chromium.launch({
    args: ["--remote-debugging-port=9222", "--no-sandbox", "--disable-gpu"],
  });

  // Wait for server
  console.log(`[mobile-lighthouse] Server ready at ${URL}`);

  // Run Lighthouse with mobile emulation
  console.log(`[mobile-lighthouse] Running Mobile Lighthouse on ${URL}...`);
  const { lhr } = await lighthouse(URL, {
    port: 9222,
    output: "json",
    logLevel: "error",
    onlyCategories: ["performance", "accessibility", "best-practices", "seo"],
    // Mobile emulation settings
    formFactor: "mobile",
    screenEmulation: {
      mobile: true,
      width: 375,
      height: 667,
      deviceScaleFactor: 2,
      disabled: false,
    },
    throttling: {
      rttMs: 150,
      throughputKbps: 1638.4,
      cpuSlowdownMultiplier: 4,
    },
  });

  await browser.close();

  // Save report
  const reportPath = `tmp/lighthouse-mobile-${Date.now()}.json`;
  writeFileSync(reportPath, JSON.stringify(lhr, null, 2));
  console.log(`[mobile-lighthouse] Report saved: ${reportPath}\n`);

  // Extract scores
  const scores = {
    performance: Math.round(lhr.categories.performance.score * 100),
    accessibility: Math.round(lhr.categories.accessibility.score * 100),
    "best-practices": Math.round(lhr.categories["best-practices"].score * 100),
    seo: Math.round(lhr.categories.seo.score * 100),
  };

  console.log("[mobile-lighthouse] Mobile Scores:");
  const failures = [];
  for (const [cat, score] of Object.entries(scores)) {
    const threshold = THRESHOLDS[cat];
    const pass = score >= threshold;
    const icon = pass ? "✅" : "❌";
    console.log(`  ${icon} ${cat}: ${score}/100 (threshold: ${threshold})`);
    if (!pass) failures.push(`${cat}: ${score} < ${threshold}`);
  }

  // Assert if requested
  if (ASSERT && failures.length > 0) {
    console.log(`\n[mobile-lighthouse] ❌ FAILED - Scores below threshold:`);
    failures.forEach((f) => console.log(`  - ${f}`));
    process.exit(1);
  } else {
    console.log("\n[mobile-lighthouse] ✅ PASSED - All scores meet thresholds");
  }
}

runMobileLighthouse().catch((err) => {
  console.error("[mobile-lighthouse] Error:", err.message);
  process.exit(1);
});
