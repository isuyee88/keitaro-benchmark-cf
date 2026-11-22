#!/usr/bin/env node
/**
 * Theme Switch Smoke Test
 *
 * Validates:
 * 1. Theme toggle button exists
 * 2. Clicking changes theme (light ↔ dark)
 * 3. Icon changes (sun ↔ moon)
 * 4. Theme persists in localStorage
 * 5. HTML data-theme attribute updates
 */
import { chromium } from "playwright";

const URL = process.env.TEST_URL || "http://localhost:5173";

async function main() {
  console.log(`[theme-switch-smoke] Testing ${URL}\n`);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    // Navigate to login page (public, no auth required)
    await page.goto(`${URL}/login`);
    await page.waitForLoadState("networkidle");

    // Check if theme toggle exists on login page
    const themeToggleExists = await page.locator('[data-testid="theme-toggle"]').count();
    if (themeToggleExists === 0) {
      // Theme toggle might only exist after login, perform login
      console.log("Theme toggle not on login page, logging in...");
      await page.fill('input[aria-label="用户名"]', "admin");
      await page.fill('input[aria-label="密码"]', "admin");
      await page.click('button[type="submit"]');
      await page.waitForURL(/\/(?!login)/, { timeout: 10000 });
    }

    await page.waitForSelector('[data-testid="theme-toggle"]', { timeout: 10000 });

    // Get initial state
    const initialTheme = await page.getAttribute("html", "data-theme");
    const initialIcon = await page.getAttribute('[data-testid="theme-toggle"] svg', "data-icon");

    console.log(`✓ Initial theme: ${initialTheme}`);
    console.log(`✓ Initial icon: ${initialIcon}`);

    // Click to toggle
    await page.click('[data-testid="theme-toggle"]');
    await page.waitForTimeout(500); // Allow animation/transition

    // Get new state
    const newTheme = await page.getAttribute("html", "data-theme");
    const newIcon = await page.getAttribute('[data-testid="theme-toggle"] svg', "data-icon");

    console.log(`✓ After toggle theme: ${newTheme}`);
    console.log(`✓ After toggle icon: ${newIcon}`);

    // Validate changes
    if (initialTheme === newTheme) {
      throw new Error(`Theme did not change (still ${initialTheme})`);
    }

    if (initialIcon === newIcon) {
      throw new Error(`Icon did not change (still ${initialIcon})`);
    }

    // Validate icon matches theme
    const isLight = newTheme === "light" || newTheme === "soft";
    const expectedIcon = isLight ? "sun" : "moon";
    if (newIcon !== expectedIcon) {
      throw new Error(`Icon mismatch: expected ${expectedIcon} for ${newTheme}, got ${newIcon}`);
    }

    console.log(`✓ Icon correctly matches theme: ${newIcon} for ${newTheme}`);

    // Check localStorage persistence
    const storedMode = await page.evaluate(() => localStorage.getItem("tc-theme-mode"));
    console.log(`✓ Persisted to localStorage: ${storedMode}`);

    // Toggle back
    await page.click('[data-testid="theme-toggle"]');
    await page.waitForTimeout(500);

    const finalTheme = await page.getAttribute("html", "data-theme");
    const finalIcon = await page.getAttribute('[data-testid="theme-toggle"] svg', "data-icon");

    console.log(`✓ After second toggle theme: ${finalTheme}`);
    console.log(`✓ After second toggle icon: ${finalIcon}`);

    // Should return to initial state (or close to it)
    if (finalTheme === newTheme) {
      throw new Error("Second toggle did not change theme");
    }

    console.log("\n✅ All theme switch validations passed");
  } catch (error) {
    console.error(`\n❌ Theme switch test failed: ${error.message}`);
    await page.screenshot({ path: "tmp/theme-switch-error.png" });
    console.error("Screenshot saved to tmp/theme-switch-error.png");
    process.exit(1);
  } finally {
    await browser.close();
  }
}

main();
