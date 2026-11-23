#!/usr/bin/env node
import { chromium } from "playwright";

const url = "http://localhost:5173/login";

const browser = await chromium.launch();
const page = await browser.newPage();

console.log("Navigate to login...");
await page.goto(url);
await page.waitForLoadState("networkidle");

console.log("Screenshot zh-CN (default)...");
await page.screenshot({ path: "/tmp/i18n-zh-CN.png", fullPage: true });

console.log("Click language switcher...");
const switcher = page.locator('button[aria-label="Switch language"]');
await switcher.click();
await page.waitForTimeout(500); // wait for i18n re-render

console.log("Screenshot en-US...");
await page.screenshot({ path: "/tmp/i18n-en-US.png", fullPage: true });

console.log("Click switcher again to toggle back...");
await switcher.click();
await page.waitForTimeout(500);

console.log("Screenshot zh-CN again...");
await page.screenshot({ path: "/tmp/i18n-zh-CN-2.png", fullPage: true });

await browser.close();

console.log("\nScreenshots saved:");
console.log("  /tmp/i18n-zh-CN.png");
console.log("  /tmp/i18n-en-US.png");
console.log("  /tmp/i18n-zh-CN-2.png");
