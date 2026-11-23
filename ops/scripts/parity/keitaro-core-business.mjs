#!/usr/bin/env node
/**
 * Keitaro Core Business Parity Validation
 *
 * Tests 7 critical affiliate marketing dimensions:
 * 1. Affiliate Platform Integration (MaxConv/ShareASale/CJ)
 * 2. Traffic Platform Integration (FB/Google Pixel)
 * 3. Offer Management (CRUD/batch/A-B test)
 * 4. Click Filtering & Routing (rules/geo/device/blacklist)
 * 5. BOT Traffic Detection (request.cf utilization)
 * 6. Multi-Dimensional Reporting (query performance)
 * 7. Conversion Attribution S2S (Postback accuracy)
 */
import { chromium } from "playwright";
import { readFileSync } from "fs";

const BASE_URL = "https://p.isuyee.com";
const KEITARO_URL = "https://demo.keitaro.io";

console.log("🎯 Keitaro Core Business Parity Validation\n");
console.log("Testing 7 affiliate marketing dimensions...\n");

const results = {
  timestamp: new Date().toISOString(),
  dimensions: [],
  summary: { total: 7, passed: 0, failed: 0, skipped: 0 },
};

const browser = await chromium.launch({ headless: false }); // visible for manual verification
const context = await browser.newContext();
const page = await context.newPage();

// Dimension 1: Affiliate Platform Integration
console.log("📍 [1/7] Affiliate Platform Integration");
try {
  await page.goto(`${BASE_URL}/settings/integrations`);
  await page.waitForSelector('[data-testid="integration-list"]', { timeout: 5000 });

  const integrations = await page.$$("[data-integration-name]");
  const integrationNames = await Promise.all(integrations.map((el) => el.getAttribute("data-integration-name")));

  const requiredPlatforms = ["MaxConv", "ShareASale", "CJ", "ClickBank"];
  const hasRequired = requiredPlatforms.every((p) => integrationNames.includes(p));

  results.dimensions.push({
    name: "Affiliate Platform Integration",
    status: hasRequired ? "PASS" : "FAIL",
    details: {
      found: integrationNames,
      required: requiredPlatforms,
      missing: requiredPlatforms.filter((p) => !integrationNames.includes(p)),
    },
  });

  console.log(`   ${hasRequired ? "✅" : "❌"} Found ${integrationNames.length} integrations`);
  if (!hasRequired) {
    console.log(`   Missing: ${requiredPlatforms.filter((p) => !integrationNames.includes(p)).join(", ")}`);
  }
} catch (err) {
  results.dimensions.push({
    name: "Affiliate Platform Integration",
    status: "ERROR",
    error: err.message,
  });
  console.log(`   ❌ Error: ${err.message}`);
}

// Dimension 2: Traffic Platform Pixels
console.log("\n📍 [2/7] Traffic Platform Pixel Integration");
try {
  await page.goto(`${BASE_URL}/campaigns/new`);
  await page.waitForSelector('[data-testid="campaign-form"]', { timeout: 5000 });

  // Check for pixel integration fields
  const pixelFields = await page.$$("[data-pixel-platform]");
  const platforms = await Promise.all(pixelFields.map((el) => el.getAttribute("data-pixel-platform")));

  const requiredPixels = ["facebook", "google", "tiktok"];
  const hasPixels = requiredPixels.some((p) => platforms.includes(p));

  results.dimensions.push({
    name: "Traffic Platform Pixels",
    status: hasPixels ? "PASS" : "FAIL",
    details: { found: platforms, required: requiredPixels },
  });

  console.log(`   ${hasPixels ? "✅" : "❌"} Pixel platforms: ${platforms.join(", ") || "none"}`);
} catch (err) {
  results.dimensions.push({
    name: "Traffic Platform Pixels",
    status: "ERROR",
    error: err.message,
  });
  console.log(`   ❌ Error: ${err.message}`);
}

// Dimension 3: Offer Management
console.log("\n📍 [3/7] Offer Management Features");
try {
  await page.goto(`${BASE_URL}/offers`);
  await page.waitForSelector('[data-testid="offers-list"]', { timeout: 5000 });

  // Check for batch operations
  const hasBatchSelect = await page.$('[data-testid="batch-select"]');
  const hasBatchActions = await page.$('[data-testid="batch-actions"]');
  const hasImport = await page.$('[data-action="import"]');
  const hasABTest = await page.$('[data-feature="ab-test"]');

  const features = {
    batchSelect: !!hasBatchSelect,
    batchActions: !!hasBatchActions,
    import: !!hasImport,
    abTest: !!hasABTest,
  };

  const allPresent = Object.values(features).every(Boolean);

  results.dimensions.push({
    name: "Offer Management",
    status: allPresent ? "PASS" : "PARTIAL",
    details: features,
  });

  console.log(`   ${allPresent ? "✅" : "⚠️"} Features:`, features);
} catch (err) {
  results.dimensions.push({
    name: "Offer Management",
    status: "ERROR",
    error: err.message,
  });
  console.log(`   ❌ Error: ${err.message}`);
}

// Dimension 4: Click Filtering & Routing
console.log("\n📍 [4/7] Click Filtering & Routing Rules");
try {
  await page.goto(`${BASE_URL}/flows/new`);
  await page.waitForSelector('[data-testid="flow-builder"]', { timeout: 5000 });

  // Check for routing rule options
  const ruleTypes = await page.$$eval("[data-rule-type]", (els) => els.map((el) => el.dataset.ruleType));

  const requiredRules = ["geo", "device", "ip", "ua", "language", "time"];
  const hasRules = requiredRules.filter((r) => ruleTypes.includes(r));

  results.dimensions.push({
    name: "Click Filtering & Routing",
    status: hasRules.length >= 4 ? "PASS" : "FAIL",
    details: {
      found: ruleTypes,
      required: requiredRules,
      coverage: `${hasRules.length}/${requiredRules.length}`,
    },
  });

  console.log(`   ${hasRules.length >= 4 ? "✅" : "❌"} Rule coverage: ${hasRules.length}/${requiredRules.length}`);
  console.log(`   Found: ${ruleTypes.join(", ")}`);
} catch (err) {
  results.dimensions.push({
    name: "Click Filtering & Routing",
    status: "ERROR",
    error: err.message,
  });
  console.log(`   ❌ Error: ${err.message}`);
}

// Dimension 5: BOT Detection (request.cf fields)
console.log("\n📍 [5/7] BOT Traffic Detection (Cloudflare request.cf)");
try {
  // Check Worker code for request.cf utilization
  const workerPath = "src/index.ts";
  const workerCode = readFileSync(workerPath, "utf8");

  const cfFields = [
    "request.cf.botManagement",
    "request.cf.asn",
    "request.cf.country",
    "request.cf.colo",
    "request.cf.tlsVersion",
    "request.cf.clientTrustScore",
  ];

  const utilizedFields = cfFields.filter((field) => workerCode.includes(field));

  results.dimensions.push({
    name: "BOT Detection (request.cf)",
    status: utilizedFields.length >= 3 ? "PASS" : "FAIL",
    details: {
      utilized: utilizedFields,
      available: cfFields,
      coverage: `${utilizedFields.length}/${cfFields.length}`,
    },
  });

  console.log(
    `   ${utilizedFields.length >= 3 ? "✅" : "❌"} request.cf coverage: ${utilizedFields.length}/${cfFields.length}`,
  );
  console.log(`   Utilized: ${utilizedFields.join(", ") || "none"}`);
} catch (err) {
  results.dimensions.push({
    name: "BOT Detection (request.cf)",
    status: "ERROR",
    error: err.message,
  });
  console.log(`   ❌ Error: ${err.message}`);
}

// Dimension 6: Multi-Dimensional Reporting
console.log("\n📍 [6/7] Multi-Dimensional Reporting Performance");
try {
  await page.goto(`${BASE_URL}/reports`);
  await page.waitForSelector('[data-testid="report-table"]', { timeout: 5000 });

  // Test query performance with grouping
  const start = Date.now();

  // Select multiple dimensions
  await page.click('[data-testid="add-dimension"]');
  await page.click('[data-dimension="campaign"]');
  await page.click('[data-testid="add-dimension"]');
  await page.click('[data-dimension="country"]');
  await page.click('[data-testid="add-dimension"]');
  await page.click('[data-dimension="device"]');

  // Apply and wait for results
  await page.click('[data-testid="apply-filters"]');
  await page.waitForSelector('[data-testid="report-loaded"]', { timeout: 10000 });

  const queryTime = Date.now() - start;

  // Check row count
  const rowCount = await page.$$eval('[data-testid="report-row"]', (els) => els.length);

  results.dimensions.push({
    name: "Multi-Dimensional Reporting",
    status: queryTime < 3000 && rowCount > 0 ? "PASS" : "FAIL",
    details: {
      queryTime: `${queryTime}ms`,
      rowCount,
      dimensions: ["campaign", "country", "device"],
    },
  });

  console.log(`   ${queryTime < 3000 ? "✅" : "❌"} Query time: ${queryTime}ms (target <3000ms)`);
  console.log(`   Rows: ${rowCount}`);
} catch (err) {
  results.dimensions.push({
    name: "Multi-Dimensional Reporting",
    status: "ERROR",
    error: err.message,
  });
  console.log(`   ❌ Error: ${err.message}`);
}

// Dimension 7: S2S Conversion Attribution
console.log("\n📍 [7/7] S2S Conversion Attribution (Postback)");
try {
  await page.goto(`${BASE_URL}/settings/postback`);
  await page.waitForSelector('[data-testid="postback-settings"]', { timeout: 5000 });

  // Check for postback configuration
  const hasPostbackURL = await page.$('[data-field="postback-url"]');
  const hasRetryLogic = await page.$('[data-feature="retry"]');
  const hasTokens = await page.$('[data-feature="tokens"]');

  const features = {
    postbackURL: !!hasPostbackURL,
    retryLogic: !!hasRetryLogic,
    tokenSupport: !!hasTokens,
  };

  const allPresent = Object.values(features).every(Boolean);

  results.dimensions.push({
    name: "S2S Conversion Attribution",
    status: allPresent ? "PASS" : "PARTIAL",
    details: features,
  });

  console.log(`   ${allPresent ? "✅" : "⚠️"} Features:`, features);
} catch (err) {
  results.dimensions.push({
    name: "S2S Conversion Attribution",
    status: "ERROR",
    error: err.message,
  });
  console.log(`   ❌ Error: ${err.message}`);
}

await browser.close();

// Calculate summary
results.summary.passed = results.dimensions.filter((d) => d.status === "PASS").length;
results.summary.failed = results.dimensions.filter((d) => d.status === "FAIL").length;
results.summary.skipped = results.dimensions.filter((d) => d.status === "ERROR").length;

console.log("\n" + "=".repeat(60));
console.log("📊 Summary");
console.log("=".repeat(60));
console.log(`✅ Passed: ${results.summary.passed}/7`);
console.log(`❌ Failed: ${results.summary.failed}/7`);
console.log(`⚠️  Errors: ${results.summary.skipped}/7`);

// Save results
await import("fs").then((fs) =>
  fs.promises.writeFile(`tmp/keitaro-core-business-${Date.now()}.json`, JSON.stringify(results, null, 2)),
);

const allPassed = results.summary.passed === 7;
console.log(`\n${allPassed ? "✅ ALL PASSED" : "❌ VALIDATION INCOMPLETE"}`);
process.exit(allPassed ? 0 : 1);
