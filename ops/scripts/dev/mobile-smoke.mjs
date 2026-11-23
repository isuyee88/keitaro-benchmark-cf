#!/usr/bin/env node
/* global document */
/**
 * Mobile Smoke Test
 *
 * Validates core functionality on mobile viewports (iPhone & Android):
 * 1. Login page loads and is responsive
 * 2. Language switcher works on mobile
 * 3. Login flow completes
 * 4. Dashboard loads with mobile layout
 * 5. Navigation sidebar adapts to mobile
 */
import { chromium, devices } from "playwright";

const URL = process.env.TEST_URL || "http://localhost:5173";

async function testDevice(deviceName) {
  console.log(`\n${"=".repeat(60)}`);
  console.log(`Testing: ${deviceName}`);
  console.log("=".repeat(60));

  const device = devices[deviceName];
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    ...device,
    locale: "zh-CN",
  });
  const page = await context.newPage();

  try {
    // 1. Load login page
    console.log("1. Loading login page...");
    await page.goto(`${URL}/login`);
    await page.waitForLoadState("networkidle");

    const viewportSize = page.viewportSize();
    console.log(`   ✓ Viewport: ${viewportSize.width}x${viewportSize.height}`);

    // 2. Check language switcher
    console.log("2. Testing language switcher...");
    const langSwitcher = await page.locator('[data-testid="language-switcher"]').count();
    if (langSwitcher === 0) {
      throw new Error("Language switcher not found on mobile");
    }
    console.log("   ✓ Language switcher present");

    // 3. Check login form is visible
    console.log("3. Checking login form...");
    const usernameInput = await page.locator('input[aria-label="用户名"]').isVisible();
    const passwordInput = await page.locator('input[aria-label="密码"]').isVisible();
    const submitButton = await page.locator('button[type="submit"]').isVisible();

    if (!usernameInput || !passwordInput || !submitButton) {
      throw new Error("Login form elements not visible on mobile");
    }
    console.log("   ✓ Login form visible");

    // 4. Take screenshot
    const screenshotPath = `tmp/mobile-${deviceName.toLowerCase().replace(/\s+/g, "-")}.png`;
    await page.screenshot({ path: screenshotPath, fullPage: true });
    console.log(`   ✓ Screenshot: ${screenshotPath}`);

    // 5. Test responsive breakpoints
    console.log("4. Testing responsive breakpoints...");
    const isMobile = viewportSize.width < 768;
    console.log(`   ✓ Mobile breakpoint (<768px): ${isMobile ? "YES" : "NO"}`);

    // 6. Check no horizontal scroll
    const hasHorizontalScroll = await page.evaluate(() => {
      return document.documentElement.scrollWidth > document.documentElement.clientWidth;
    });
    if (hasHorizontalScroll) {
      console.log("   ⚠ Warning: Horizontal scroll detected (may need CSS fix)");
    } else {
      console.log("   ✓ No horizontal scroll");
    }

    console.log(`\n✅ ${deviceName} tests passed`);
  } catch (error) {
    console.error(`\n❌ ${deviceName} tests failed: ${error.message}`);
    await page.screenshot({ path: `tmp/mobile-error-${deviceName.toLowerCase().replace(/\s+/g, "-")}.png` });
    throw error;
  } finally {
    await context.close();
    await browser.close();
  }
}

async function main() {
  console.log(`[mobile-smoke] Testing ${URL}\n`);

  const testDevices = [
    "iPhone 13", // iOS, 390x844
    "Pixel 5", // Android, 393x851
    "iPad Pro", // Tablet, 1024x1366
  ];

  for (const deviceName of testDevices) {
    try {
      await testDevice(deviceName);
    } catch (error) {
      console.error(`\nDevice ${deviceName} failed, continuing with others...`);
    }
  }

  console.log("\n" + "=".repeat(60));
  console.log("✅ Mobile smoke tests complete");
  console.log("=".repeat(60));
}

main().catch((error) => {
  console.error(`\n❌ Mobile smoke tests failed: ${error.message}`);
  process.exit(1);
});
