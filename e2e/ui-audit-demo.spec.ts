import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_PORT = process.env.AUDIT_PORT || "5173";
const BASE_URL = (process.env.PLAYWRIGHT_BASE_URL || `http://localhost:${DEFAULT_PORT}`).replace(/\/$/, "");
const RAW_MODULES = (process.env.AUDIT_MODULES || "dashboard,campaigns").trim();
const MODULES = RAW_MODULES.split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "ci-e2e-admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "ci-e2e-password-not-a-production-secret";
const ARTIFACT_ROOT = path.resolve("artifacts/ui-audit");

interface TelemetryRecord {
  module: string;
  baseUrl: string;
  dataMode: string;
  steps: Array<{ name: string; file: string; ok: boolean; note?: string }>;
  consoleErrors: string[];
  pageErrors: string[];
  failedApiRequests: Array<{ url: string; status: number }>;
}

const SHOT_OPTS = { animations: "disabled" as const, fullPage: false };

async function loginAndGetToken(page: Page): Promise<string> {
  const res = await page.request.post(`${BASE_URL}/api/admin/auth/login`, {
    data: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
    headers: { "content-type": "application/json", accept: "application/json" },
  });
  if (!res.ok()) {
    const body = await res.text().catch(() => "");
    throw new Error(`Admin login failed (${res.status()}): ${body.slice(0, 200)}`);
  }
  const json = (await res.json()) as { ok?: boolean; token?: string };
  if (!json.ok || !json.token) {
    throw new Error(`Admin login returned unexpected payload: ${JSON.stringify(json).slice(0, 200)}`);
  }
  return json.token;
}

async function prepareAuthenticatedPage(page: Page, token: string): Promise<TelemetryRecord> {
  const telemetry: TelemetryRecord = {
    module: "",
    baseUrl: BASE_URL,
    dataMode: process.env.DATA_MODE || "remote",
    steps: [],
    consoleErrors: [],
    pageErrors: [],
    failedApiRequests: [],
  };

  page.on("console", (msg) => {
    if (msg.type() === "error" && !/favicon/i.test(msg.text())) {
      telemetry.consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => {
    telemetry.pageErrors.push(err.message);
  });
  page.on("response", (res) => {
    if (res.url().includes("/api/") && res.status() >= 400) {
      telemetry.failedApiRequests.push({ url: res.url(), status: res.status() });
    }
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(
    ({ authToken }) => {
      window.localStorage.setItem("admin.token", authToken);
      window.localStorage.setItem("i18nextLng", "zh-CN");
    },
    { authToken: token },
  );

  return telemetry;
}

async function settlePage(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(500);
}

test.describe.configure({ mode: "serial" });

let sharedToken = "";

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    sharedToken = await loginAndGetToken(page);
  } finally {
    await ctx.close();
  }
});

for (const mod of MODULES) {
  test(`ui-audit: ${mod}`, async ({ page }) => {
    test.setTimeout(90_000);
    const outDir = path.join(ARTIFACT_ROOT, mod);
    fs.mkdirSync(outDir, { recursive: true });

    const telemetry = await prepareAuthenticatedPage(page, sharedToken);
    telemetry.module = mod;

    if (mod === "dashboard") {
      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 20_000 });
      await settlePage(page);

      // Step 1: Initial Dashboard state
      await page.screenshot({ path: path.join(outDir, "01_initial.png"), ...SHOT_OPTS });
      telemetry.steps.push({ name: "initial", file: "01_initial.png", ok: true });

      // Step 2: Open DateRange picker popover in DashboardToolbar
      const dateBtn = page.locator("header button[aria-expanded]").first();
      if (await dateBtn.count()) {
        await dateBtn.click();
        await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(outDir, "02_date_range_popover.png"), ...SHOT_OPTS });
        telemetry.steps.push({ name: "date_range_popover", file: "02_date_range_popover.png", ok: true });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(250);
      }

      // Step 3: Open Dashboard Preferences overlay (gear ActionIcon next to dashboard-refresh)
      const gearBtn = page.locator('[data-testid="dashboard-refresh"] + button').first();
      if (await gearBtn.count()) {
        await gearBtn.click();
        const dialog = page.getByRole("dialog").first();
        await expect(dialog).toBeVisible({ timeout: 10_000 });
        await page.waitForTimeout(350);
        await page.screenshot({ path: path.join(outDir, "03_preferences_overlay.png"), ...SHOT_OPTS });
        telemetry.steps.push({ name: "preferences_overlay", file: "03_preferences_overlay.png", ok: true });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(250);
      }
    } else if (mod === "campaigns" || mod === "offers") {
      await page.goto(`${BASE_URL}/${mod}`, { waitUntil: "domcontentloaded" });
      await expect(
        page.locator('[data-testid="entity-table"], [data-testid="campaigns-table"], h1.page-title').first(),
      ).toBeVisible({ timeout: 20_000 });
      await settlePage(page);

      // Step 1: Initial entity list state
      await page.screenshot({ path: path.join(outDir, "01_initial.png"), ...SHOT_OPTS });
      telemetry.steps.push({ name: "initial", file: "01_initial.png", ok: true });

      // Step 2: Open Column Picker popover/menu
      const colPicker = page.getByTestId("column-picker").first();
      if (await colPicker.count()) {
        await colPicker.click();
        await page.waitForTimeout(350);
        await page.screenshot({ path: path.join(outDir, "02_column_picker.png"), ...SHOT_OPTS });
        telemetry.steps.push({ name: "column_picker", file: "02_column_picker.png", ok: true });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(250);
      }

      // Step 3: Filter / Search interaction
      const searchBox = page.getByRole("textbox", { name: /Search|搜索/ }).first();
      if (await searchBox.count()) {
        await searchBox.fill("test");
        await settlePage(page);
        await page.screenshot({ path: path.join(outDir, "03_search_filter.png"), ...SHOT_OPTS });
        telemetry.steps.push({ name: "search_filter", file: "03_search_filter.png", ok: true });
      }
    } else if (mod === "reports") {
      await page.goto(`${BASE_URL}/reports/create`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title").first()).toBeVisible({ timeout: 20_000 });
      await settlePage(page);

      await page.screenshot({ path: path.join(outDir, "01_initial.png"), ...SHOT_OPTS });
      telemetry.steps.push({ name: "initial", file: "01_initial.png", ok: true });
    } else {
      await page.goto(`${BASE_URL}/${mod}`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1.page-title, main").first()).toBeVisible({ timeout: 20_000 });
      await settlePage(page);

      await page.screenshot({ path: path.join(outDir, "01_initial.png"), ...SHOT_OPTS });
      telemetry.steps.push({ name: "initial", file: "01_initial.png", ok: true });
    }

    fs.writeFileSync(path.join(outDir, "telemetry.json"), JSON.stringify(telemetry, null, 2));
    expect(telemetry.pageErrors, `pageErrors in ${mod}: ${telemetry.pageErrors.join(" | ")}`).toEqual([]);
  });
}
