import { test, expect } from "@playwright/test";

// FE0/FE1 冒烟：壳渲染 + 同源健康探针 + SPA 深链 fallback + 控制台 error=0。
test("shell renders and /api/health succeeds", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "keitaro-benchmark-cf" })).toBeVisible();
  await expect(page.getByText("1.1.0")).toBeVisible(); // db schema_version from /api/health

  expect(errors).toEqual([]);
});

test("deep link falls back to SPA index.html", async ({ page }) => {
  const res = await page.goto("/reports/trends");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "keitaro-benchmark-cf" })).toBeVisible();
});
