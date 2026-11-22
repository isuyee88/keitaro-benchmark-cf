#!/usr/bin/env node
/**
 * Lighthouse CI: Run Lighthouse against local dev server and assert scores ≥90
 *
 * Usage:
 *   node ops/scripts/dev/lighthouse-ci.mjs [--url URL] [--no-assert]
 *
 * Exit codes:
 *   0 = All scores ≥90 (or --no-assert passed)
 *   1 = Any score <90, or runtime error
 */
import { chromium } from "playwright";
import { writeFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import { resolve } from "path";
import lighthouse from "lighthouse";

const BASE_URL = process.argv.find((a) => a.startsWith("--url="))?.split("=")[1] || "http://localhost:5173";
const NO_ASSERT = process.argv.includes("--no-assert");
const THRESHOLDS = {
  performance: 90,
  accessibility: 90,
  "best-practices": 90,
  seo: 90,
};

/** Wait for dev server to respond */
async function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        console.log(`[lighthouse-ci] Server ready at ${url}`);
        return true;
      }
    } catch (err) {
      // Retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Server not ready after ${timeoutMs}ms`);
}

/** Run Lighthouse via Playwright + lighthouse programmatic API */
async function runLighthouse(url) {
  console.log(`[lighthouse-ci] Running Lighthouse on ${url}...`);

  const outputPath = resolve("tmp", `lighthouse-report-${Date.now()}.json`);
  if (!existsSync("tmp")) mkdirSync("tmp", { recursive: true });

  // Launch Playwright browser with CDP
  const browser = await chromium.launch({
    args: ["--remote-debugging-port=9222", "--no-sandbox", "--disable-gpu"],
  });

  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: "networkidle" });

    // Run Lighthouse via CDP
    const { lhr } = await lighthouse(url, {
      port: 9222,
      output: "json",
      logLevel: "error",
      onlyCategories: ["performance", "accessibility", "best-practices", "seo"],
    });

    writeFileSync(outputPath, JSON.stringify(lhr, null, 2));
    console.log(`[lighthouse-ci] Report saved: ${outputPath}`);

    await browser.close();
    return { report: lhr, outputPath };
  } catch (err) {
    await browser.close();
    console.error(`[lighthouse-ci] Lighthouse execution failed:`, err.message);
    throw err;
  }
}

/** Extract scores from report */
function extractScores(report) {
  if (report.runtimeError) {
    throw new Error(`Lighthouse runtime error: ${report.runtimeError.code} - ${report.runtimeError.message}`);
  }

  const categories = report.categories || {};
  const scores = {};

  for (const [key, data] of Object.entries(categories)) {
    if (data.score !== null && data.score !== undefined) {
      scores[key] = Math.round(data.score * 100);
    }
  }

  return scores;
}

/** Check scores against thresholds */
function assertScores(scores) {
  const failures = [];

  for (const [category, threshold] of Object.entries(THRESHOLDS)) {
    const score = scores[category];
    if (score === undefined) {
      failures.push(`${category}: MISSING`);
    } else if (score < threshold) {
      failures.push(`${category}: ${score} < ${threshold}`);
    }
  }

  return failures;
}

async function main() {
  console.log("[lighthouse-ci] Starting Lighthouse CI");
  console.log(`  URL: ${BASE_URL}`);
  console.log(`  Thresholds: ${JSON.stringify(THRESHOLDS)}`);
  console.log(`  Assert: ${!NO_ASSERT}\n`);

  // Wait for server
  await waitForServer(BASE_URL);

  // Run Lighthouse
  const { report, outputPath } = await runLighthouse(BASE_URL);
  console.log(`\n[lighthouse-ci] Report saved: ${outputPath}`);

  // Extract scores
  const scores = extractScores(report);
  console.log("\n[lighthouse-ci] Scores:");
  for (const [category, score] of Object.entries(scores)) {
    const threshold = THRESHOLDS[category] || 0;
    const status = score >= threshold ? "✅" : "❌";
    console.log(`  ${status} ${category}: ${score}/100 (threshold: ${threshold})`);
  }

  // Assert if not disabled
  if (!NO_ASSERT) {
    const failures = assertScores(scores);
    if (failures.length > 0) {
      console.error("\n[lighthouse-ci] ❌ FAILED - Scores below threshold:");
      failures.forEach((f) => console.error(`  - ${f}`));
      process.exit(1);
    }
  }

  console.log("\n[lighthouse-ci] ✅ All scores meet thresholds");

  // Copy to root for compatibility
  const rootPath = resolve("lighthouse-report.json");
  writeFileSync(rootPath, JSON.stringify(report, null, 2));
  console.log(`[lighthouse-ci] Report also saved to: ${rootPath}`);
}

main().catch((err) => {
  console.error("[lighthouse-ci] ❌ Fatal error:", err.message);
  process.exit(1);
});
