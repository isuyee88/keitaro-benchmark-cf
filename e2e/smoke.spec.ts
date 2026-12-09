import { test, expect } from "@playwright/test";

import { mockEntityApi } from "./helpers";

// FE0/FE1 冒烟：壳渲染 + 同源健康探针 + SPA 深链 fallback + 控制台 error=0。
function mockStats(page: import("@playwright/test").Page) {
  return page.route("**/api/stats/summary**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        clicks: 0,
        uniques: 0,
        conversions: 0,
        rejected: 0,
        cost: 0,
        revenue: 0,
        payout: 0,
        profit: 0,
        roi: 0,
        conversionRate: 0,
      }),
    }),
  );
}
test("shell renders and /api/health succeeds", async ({ page }) => {
  // Dashboard 会请求报表接口；冒烟只验壳与健康，报表契约见 reports.spec.ts。
  await page.route("**/api/report/over**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) }),
  );
  await page.route("**/api/admin/clicks**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, since: "", limit: 10, rows: [], next_before: null }),
    }),
  );
  await page.route("**/api/dashboard/bootstrap**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        since: "",
        bucket: "hour",
        summary: {
          ok: true,
          data: {
            ok: true,
            clicks: 0,
            uniques: 0,
            conversions: 0,
            rejected: 0,
            cost: 0,
            revenue: 0,
            payout: 0,
            profit: 0,
            roi: 0,
            conversionRate: 0,
          },
        },
        series: { ok: true, data: { ok: true, rows: [] } },
        panels: {},
        recent: { ok: true, data: { ok: true, since: "", limit: 10, rows: [], next_before: null } },
        campaigns: { ok: true, data: { rows: [], truncated: false } },
      }),
    }),
  );
  await mockEntityApi(page);
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await page.route("**/api/health", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, status: "ok", environment: "test", db: "ok", version: "test" }),
    }),
  );
  await mockStats(page);
  const errors: string[] = [];
  const warnings: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
    if (msg.type() === "warning") warnings.push(msg.text());
  });

  await page.goto("/");
  await expect(page.getByRole("link", { name: "Traffic Console" }).first()).toBeVisible();
  await page.getByRole("button", { name: "账户", exact: true }).click();
  await expect(page.getByTestId("health-status")).toHaveText("ok");

  expect(errors).toEqual([]);
  expect(warnings).toEqual([]);
});

test("deep link falls back to SPA index.html", async ({ page }) => {
  await page.route("**/api/report/over**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) }),
  );
  await mockStats(page);
  const res = await page.goto("/reports/trends");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Trends" })).toBeVisible();
});
