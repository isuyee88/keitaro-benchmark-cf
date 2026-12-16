import { expect, test } from "@playwright/test";

import { mockEntityApi, seedLocale } from "./helpers";

test("object list remount reads current URL and saved columns after SPA navigation", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await seedLocale(page, "en-US");
  await mockEntityApi(page);
  await page.route("**/api/report/over**", (route) => route.fulfill({ json: { ok: true, rows: [] } }));
  await page.goto("/offers?q=first");
  await expect(page.getByRole("textbox", { name: /Search|搜索/, exact: true })).toHaveValue("first");
  await page.getByTestId("column-picker").click();
  await page.getByTestId("offers-column-option-clicks").uncheck();
  await page.getByTestId("app-sidebar").locator('a[href="/campaigns"]').click();
  await expect(page).toHaveURL(/\/campaigns(?:\?|$)/);
  await expect(page.getByTestId("object-list-campaigns")).toBeVisible();
  await page.getByTestId("app-sidebar").locator('a[href="/offers"]').click();
  await expect(page).toHaveURL(/\/offers(?:\?|$)/);
  await expect.soft(page.getByRole("textbox", { name: /Search|搜索/, exact: true })).toHaveValue("");
  await page.getByTestId("column-picker").click();
  await expect(page.getByTestId("offers-column-option-clicks")).not.toBeChecked();
});

test("report refresh refetches applied filters even while draft grouping differs", async ({ page }) => {
  await seedLocale(page, "en-US");
  await mockEntityApi(page);
  await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
  const requests: URL[] = [];
  await page.route("**/api/report/group**", (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({
      json: {
        ok: true,
        rows: Array.from({ length: requests.length === 1 ? 60 : 10 }, (_, index) => ({
          values: [`audit-offer-${index}`],
          clicks: requests.length,
          uniques: 1,
        })),
        has_more: false,
      },
    });
  });
  await page.goto("/reports/create");
  const refresh = page.getByRole("button", { name: /Refresh|刷新/, exact: true });
  await expect(refresh).toBeDisabled();
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("cell", { name: "audit-offer-0", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => requests.length).toBe(1);
  await page.getByRole("button", { name: /Next page|下一页/, exact: true }).click();
  await page.getByRole("button", { name: /Next page|下一页/, exact: true }).click();
  await expect(page.getByTestId("page-range")).toHaveText("51 - 60 of 60");
  await refresh.click();
  await expect.poll(() => requests.length).toBe(2);
  await expect(page.getByTestId("page-range")).toHaveText("1 - 10 of 10");
  await expect(page.getByRole("cell", { name: "audit-offer-0", exact: true })).toBeVisible();
  await page.getByLabel("Grouping 1").selectOption("campaignId");
  await refresh.click();
  await expect.poll(() => requests.length).toBe(3);
  expect(requests[2].searchParams.get("dims")).toBe("offerId");
});

test("dashboard current and previous windows keep the same campaign across every request", async ({ page }) => {
  await seedLocale(page, "en-US");
  await mockEntityApi(page);
  await page.route("**/api/admin/campaigns?**", (route) =>
    route.fulfill({ json: { ok: true, rows: [{ id: "audit-campaign", name: "Audit campaign" }] } }),
  );
  const requests: URL[] = [];
  await page.route("**/api/dashboard/bootstrap**", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("campaign_id") === "audit-campaign") requests.push(url);
    const dims = (url.searchParams.get("dims") ?? "")
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean);
    const emptySummary = {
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
    };
    return route.fulfill({
      json: {
        ok: true,
        since: url.searchParams.get("since_iso") ?? "",
        bucket: url.searchParams.get("bucket") ?? "day",
        summary: { ok: true, data: emptySummary },
        series: { ok: true, data: { ok: true, rows: [] } },
        panels: Object.fromEntries(dims.map((dim) => [dim, { ok: true, data: { ok: true, dim, rows: [] } }])),
        recent: { ok: true, data: { ok: true, rows: [], has_more: false } },
        campaigns: { ok: true, data: { rows: [{ id: "audit-campaign", name: "Audit campaign" }], truncated: false } },
        ...(url.searchParams.has("compare_since_iso")
          ? {
              compareSummary: { ok: true, data: emptySummary },
              compareSeries: { ok: true, data: { ok: true, rows: [] } },
            }
          : {}),
      },
    });
  });
  await page.goto("/?since=2026-11-02&until=2026-11-05&compare=prev");
  await page.getByLabel("Campaigns", { exact: true }).selectOption("audit-campaign");
  await expect.poll(() => requests.length).toBe(1);
  const currentSince = "2026-11-01T16:00:00.000Z";
  const currentUntil = "2026-11-05T16:00:00.000Z";
  const previousSince = "2026-10-28T16:00:00.000Z";
  const req = requests[0];
  expect(req.searchParams.get("campaign_id")).toBe("audit-campaign");
  expect(req.searchParams.get("since_iso")).toBe(currentSince);
  expect(req.searchParams.get("until_iso")).toBe(currentUntil);
  expect(req.searchParams.get("compare_since_iso")).toBe(previousSince);
  expect(req.searchParams.get("include_summary")).toBe("1");
  expect(req.searchParams.get("include_recent")).toBe("1");
  expect(req.searchParams.get("dims")).toBeTruthy();
});

for (const mode of ["later page failure", "limit exceeded"] as const) {
  test(`entity export rejects ${mode} without a partial CSV`, async ({ page }) => {
    await seedLocale(page, "en-US");
    // #1549 follow-up：MantineEntityList 导出错误已双语化；本用例沿用英文锚点，固定 en-US。
    await seedLocale(page, "en-US");
    await mockEntityApi(page);
    await page.route("**/api/report/over**", (route) => route.fulfill({ json: { ok: true, rows: [] } }));
    await page.route("**/api/admin/offers?**", (route) => {
      const params = new URL(route.request().url()).searchParams;
      const offset = Number(params.get("offset"));
      const limit = Number(params.get("limit"));
      if (offset > 0) return route.fulfill({ status: 503, json: { ok: false, error: "catalog unavailable" } });
      return route.fulfill({
        json: {
          ok: true,
          total: mode === "limit exceeded" ? 5001 : 251,
          rows: Array.from({ length: limit }, (_, index) => ({ id: String(index), name: `Offer ${index}` })),
        },
      });
    });
    const downloads: string[] = [];
    page.on("download", (download) => downloads.push(download.suggestedFilename()));
    await page.goto("/offers");
    await expect(page.getByTestId("offers-export")).toBeEnabled();
    await page.getByTestId("offers-export").click();
    await expect(page.getByTestId("offers-export-error")).toContainText(
      mode === "limit exceeded" ? "5000" : "catalog unavailable",
    );
    await expect(page.getByTestId("offers-export-error")).toContainText("No file was downloaded");
    expect(downloads).toEqual([]);
  });
}

test("a capped grouped report labels partial totals and prevents export", async ({ page }) => {
  await seedLocale(page, "en-US");
  await mockEntityApi(page);
  await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
  await page.route("**/api/report/group**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const offset = Number(params.get("offset"));
    const limit = Number(params.get("limit"));
    return route.fulfill({
      json: {
        ok: true,
        rows: Array.from({ length: limit }, (_, index) => ({ values: [`group-${offset + index}`], clicks: 1 })),
        has_more: true,
      },
    });
  });
  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Result exceeds 20000 groups");
  await expect(page.getByTestId("report-table")).toContainText("Σ (partial)");
  await expect(page.getByTestId("page-range")).not.toContainText("of 20000");
  await expect(page.getByTestId("export")).toBeDisabled();
});
