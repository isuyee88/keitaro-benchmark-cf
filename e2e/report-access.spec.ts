import { expect, test } from "@playwright/test";

import { mockEntityApi, seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page);
});

const protectedPaths = [
  "/api/report?campaign=1",
  "/api/report/?campaign=1",
  "/api/report/over?dim=campaignId",
  "/api/report/over?bucket=hour",
  "/api/report/group?dims=campaignId&metrics=1&limit=1",
  "/api/report/networks",
  "/api/report/range?dim=country",
  "/api/stats/summary",
  "/api/dashboard/bootstrap?since_iso=2026-11-01T00:00:00Z",
  "/api/attribution?clickId=nonexistent-test-click",
  "/api/runtime/custom-metrics",
  "/api/runtime/geo-profiles",
];

test.skip(!process.env.PLAYWRIGHT_BASE_URL, "requires a deployed Worker with test secrets");
test("#230 real Worker rejects anonymous and malformed report reads before accessing data", async ({ request }) => {
  for (const path of protectedPaths) {
    for (const authorization of [undefined, "Bearer malformed.jwt.%%%"] as const) {
      const response = await request.get(path, { headers: authorization ? { authorization } : {} });
      expect(response.status(), path).toBe(401);
      expect(response.headers()["cache-control"]).toBe("no-store");
      expect(await response.json()).toEqual({ ok: false, status: 401, error: "unauthorized" });
    }
  }
});

test("#230 report page sends Bearer for both aggregates and custom formulas", async ({ page }) => {
  await mockEntityApi(page);
  // #881 Phase 3：`/api/admin/bootstrap` 会预取并写入 `["custom-metrics"]` 缓存（60s fresh），
  // 此时报表页不再单独请求 /api/runtime/custom-metrics。这里让 bootstrap 不携带 customMetrics，
  // 以覆盖独立的 /api/runtime/custom-metrics 请求确实携带 Bearer 的契约。
  await page.route("**/api/admin/bootstrap*", (route) =>
    route.fulfill({
      json: {
        ok: true,
        me: { ok: true, sub: "admin", role: "administrator" },
        currency: "USD",
        timezone: "Asia/Shanghai",
      },
    }),
  );
  const authorization: Record<string, string | undefined> = {};
  await page.route("**/api/report/group**", async (route) => {
    authorization.report = route.request().headers().authorization;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) });
  });
  await page.route("**/api/runtime/custom-metrics**", async (route) => {
    authorization.formulas = route.request().headers().authorization;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, items: [] }),
    });
  });
  await page.goto("/reports/create");
  await expect(page.getByRole("heading", { name: "Report", exact: true })).toBeVisible();
  await page.getByLabel("Grouping 1").selectOption("campaignId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => authorization).toEqual({ report: "Bearer e2e-token", formulas: "Bearer e2e-token" });
});

test("#230 report 401 clears the session and returns to login", async ({ page }) => {
  await mockEntityApi(page);
  await page.route("**/api/report/over**", (route) =>
    route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "unauthorized" }),
    }),
  );
  await page.goto("/trends");
  await expect(page).toHaveURL(/\/login\?next=%2Ftrends/);
  expect(await page.evaluate(() => localStorage.getItem("admin.token"))).toBeNull();
});
