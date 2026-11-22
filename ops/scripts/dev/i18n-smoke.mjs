#!/usr/bin/env node
/**
 * i18n smoke test: verify language switcher works on Login page
 * Tests: (1) default Chinese loaded, (2) switcher exists, (3) switch to English works
 */
import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL || "http://localhost:5173";

async function main() {
  console.log(`[i18n-smoke] Testing language switcher at ${BASE_URL}/login`);

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    // Navigate to login page
    await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle", timeout: 30000 });

    // Test 1: Default Chinese loaded
    console.log("[i18n-smoke] Test 1: Check default Chinese");
    const title = await page.locator("h1").textContent();
    if (!title?.includes("管理员登录")) {
      throw new Error(`Expected "管理员登录", got: ${title}`);
    }
    console.log("  ✓ Default Chinese title loaded");

    // Test 2: Language switcher exists
    console.log("[i18n-smoke] Test 2: Check language switcher exists");
    const switcher = page.locator('[data-testid="language-switcher"]');
    await switcher.waitFor({ state: "visible", timeout: 5000 });
    console.log("  ✓ Language switcher visible");

    // Take screenshot before switch
    await page.screenshot({ path: "tmp/i18n-before-switch.png", fullPage: true });
    console.log("  Screenshot saved: tmp/i18n-before-switch.png");

    // Test 3: Switch to English
    console.log("[i18n-smoke] Test 3: Switch to English");
    await switcher.click();
    await page.waitForTimeout(500); // Wait for i18n update

    const titleEN = await page.locator("h1").textContent();
    if (!titleEN?.includes("Admin Login")) {
      throw new Error(`Expected "Admin Login", got: ${titleEN}`);
    }
    console.log("  ✓ English title loaded after switch");

    // Take screenshot after switch
    await page.screenshot({ path: "tmp/i18n-after-switch.png", fullPage: true });
    console.log("  Screenshot saved: tmp/i18n-after-switch.png");

    console.log("[i18n-smoke] ✅ All tests passed");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("[i18n-smoke] ❌ Test failed:", err.message);
  process.exit(1);
});
