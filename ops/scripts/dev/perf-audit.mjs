#!/usr/bin/env node
/**
 * Performance Audit: Measure Core Web Vitals using Playwright
 *
 * Usage:
 *   node ops/scripts/dev/perf-audit.mjs [--url=<url>]
 */
import { chromium } from "playwright";

const url = process.argv.find((arg) => arg.startsWith("--url="))?.split("=")[1] || "http://localhost:4173/login";

const thresholds = {
  FCP: 1800, // First Contentful Paint <1.8s (good)
  LCP: 2500, // Largest Contentful Paint <2.5s (good)
  CLS: 0.1, // Cumulative Layout Shift <0.1 (good)
  TBT: 200, // Total Blocking Time <200ms (good)
};

console.log(`[perf-audit] Measuring ${url}`);
console.log(`[perf-audit] Thresholds:`, thresholds);

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const page = await context.newPage();

// Collect console errors
const consoleMessages = [];
const consoleErrors = [];
page.on("console", (msg) => {
  consoleMessages.push({ type: msg.type(), text: msg.text() });
  if (msg.type() === "error") {
    consoleErrors.push(msg.text());
  }
});

// Collect page errors
const pageErrors = [];
page.on("pageerror", (error) => {
  pageErrors.push({ message: error.message, stack: error.stack });
});

// Collect performance metrics
await page.goto(url, { waitUntil: "load" });
await page.waitForTimeout(2000); // Wait for paint entries to be recorded

// Check if React app mounted
const appMounted = await page.$("#root > *");
console.log(`[perf-audit] React app mounted: ${appMounted ? "Yes" : "No"}`);

if (!appMounted) {
  console.log(`[perf-audit] Console errors (${consoleErrors.length}):`, consoleErrors);
  console.log(`[perf-audit] Page errors (${pageErrors.length}):`);
  pageErrors.forEach((err, idx) => {
    console.log(`  Error ${idx + 1}:`, err.message);
    if (err.stack) console.log(`  Stack:`, err.stack.split("\n").slice(0, 5).join("\n    "));
  });
  const html = await page.content();
  console.log(`[perf-audit] Page HTML (first 500 chars):\n${html.substring(0, 500)}`);
}

const metrics = await page.evaluate(() => {
  const paintEntries = performance.getEntriesByType("paint");
  const fcpEntry = paintEntries.find((entry) => entry.name === "first-contentful-paint");
  const lcpEntry = performance.getEntriesByType("largest-contentful-paint").pop();

  const navigationTiming = performance.getEntriesByType("navigation")[0];

  return {
    FCP: fcpEntry ? fcpEntry.startTime : null,
    LCP: lcpEntry ? lcpEntry.startTime : null,
    domContentLoaded: navigationTiming ? navigationTiming.domContentLoadedEventEnd - navigationTiming.startTime : null,
    loadComplete: navigationTiming ? navigationTiming.loadEventEnd - navigationTiming.startTime : null,
    paintEntries: paintEntries.map((e) => ({ name: e.name, time: e.startTime })),
  };
});

console.log(`\n[perf-audit] Results:`);
console.log(
  `  FCP: ${metrics.FCP?.toFixed(0) || "N/A"}ms ${metrics.FCP && metrics.FCP < thresholds.FCP ? "✅" : "❌"}`,
);
console.log(
  `  LCP: ${metrics.LCP?.toFixed(0) || "N/A"}ms ${metrics.LCP && metrics.LCP < thresholds.LCP ? "✅" : "❌"}`,
);
console.log(`  DOM Content Loaded: ${metrics.domContentLoaded?.toFixed(0) || "N/A"}ms`);
console.log(`  Load Complete: ${metrics.loadComplete?.toFixed(0) || "N/A"}ms`);
console.log(`  Paint Entries:`, metrics.paintEntries);

await browser.close();

const passed = metrics.FCP && metrics.FCP < thresholds.FCP;
process.exit(passed ? 0 : 1);
