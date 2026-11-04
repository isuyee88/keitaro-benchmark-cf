import { test, expect } from "@playwright/test";

// FE0/FE1 冒烟：壳渲染 + 同源健康探针 + SPA 深链 fallback + 控制台 error=0。
test("shell renders and /api/health succeeds", async ({ page }) => {
  // Dashboard 会请求报表接口；冒烟只验壳与健康，报表契约见 reports.spec.ts。
  await page.route("**/api/report/over**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) })
  );
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  await page.goto("/");
  await expect(page.getByRole("link", { name: /keitaro-benchmark-cf/ }).first()).toBeVisible();
  await expect(page.getByTestId("health-status")).toHaveText("ok");

  expect(errors).toEqual([]);
});

test("deep link falls back to SPA index.html", async ({ page }) => {
  await page.route("**/api/report/over**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) })
  );
  const res = await page.goto("/reports/trends");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Trends" })).toBeVisible();
});
