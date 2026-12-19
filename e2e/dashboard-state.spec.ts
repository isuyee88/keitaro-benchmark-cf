import { expect, test, type Page } from "@playwright/test";

import { seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page, "en-US");
});

const SINCE = "2026-11-11T01:15:00.000Z";
const UNTIL = "2026-11-12T02:45:00.000Z";
const IP = "2001:db8:1234:5678:9abc:def0:1234:5678";
const summary = {
  ok: true,
  clicks: 12,
  uniques: 10,
  conversions: 2,
  rejected: 0,
  cost: 1,
  revenue: 6,
  payout: 2,
  profit: 5,
  roi: 5,
  conversionRate: 1 / 6,
};

async function dashboardApi(
  page: Page,
  fail?: (url: URL) => boolean,
  options: {
    onRequest?: (url: URL) => void;
    delay?: (url: URL) => Promise<void>;
    panelRows?: (dim: string) => Array<Record<string, unknown>>;
    compareSummary?: Record<string, unknown>;
  } = {},
) {
  const requests: URL[] = [];
  const unexpected: string[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    // RUM is separate telemetry, not a Dashboard data section.
    if (path === "/api/rum") return route.fulfill({ status: 204 });
    options.onRequest?.(url);
    await options.delay?.(url);
    if (fail?.(url)) return route.fulfill({ status: 503, json: { ok: false, error: "fixture unavailable" } });
    if (path === "/api/admin/campaigns") {
      return route.fulfill({
        json: {
          ok: true,
          rows: [
            { id: "22", name: "Campaign A" },
            { id: "23", name: "Campaign B" },
          ],
          total: 2,
        },
      });
    }
    if (path === "/api/settings" || path === "/api/runtime/settings") {
      return route.fulfill({ json: { ok: true, settings: {}, items: [] } });
    }
    if (path === "/api/runtime/custom-metrics") return route.fulfill({ json: { ok: true, items: [] } });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { ok: true, currency: "USD" } });
    if (path === "/api/branding") return route.fulfill({ json: { ok: true, branding: {} } });
    if (path === "/api/admin/bootstrap")
      return route.fulfill({
        json: {
          ok: true,
          me: { ok: true, sub: "admin", role: "administrator" },
          currency: "USD",
          timezone: "Asia/Shanghai",
          customMetrics: [],
        },
      });
    if (path === "/api/admin/notifications") {
      return route.fulfill({
        json: { ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] },
      });
    }
    if (path === "/api/dashboard/bootstrap") {
      requests.push(url);
      const sinceIso = url.searchParams.get("since_iso") ?? SINCE;
      const untilIso = url.searchParams.get("until_iso") ?? UNTIL;
      const cmpSince = url.searchParams.get("compare_since_iso");
      const cid = url.searchParams.get("campaign_id") ?? "22";
      const dims = (url.searchParams.get("dims") ?? "")
        .split(",")
        .map((d) => d.trim())
        .filter(Boolean);
      const sectionUrl = (p: string, q: Record<string, string> = {}) => {
        const u = new URL(`https://local.test${p}`);
        u.searchParams.set("since_iso", sinceIso);
        if (untilIso) u.searchParams.set("until_iso", untilIso);
        if (cid) u.searchParams.set("campaign_id", cid);
        for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
        return u;
      };
      const failSummary = fail?.(sectionUrl("/api/stats/summary"));
      const failSeries = fail?.(sectionUrl("/api/report/over", { bucket: url.searchParams.get("bucket") ?? "hour" }));
      const failRecent = fail?.(sectionUrl("/api/admin/clicks"));
      const failCompareSummary = cmpSince
        ? fail?.(
            new URL(
              `https://local.test/api/stats/summary?since_iso=${encodeURIComponent(cmpSince)}&until_iso=${encodeURIComponent(sinceIso)}&campaign_id=${encodeURIComponent(cid)}`,
            ),
          )
        : false;
      const failCompareSeries = cmpSince
        ? fail?.(
            new URL(
              `https://local.test/api/report/over?bucket=${encodeURIComponent(url.searchParams.get("bucket") ?? "hour")}&since_iso=${encodeURIComponent(cmpSince)}&until_iso=${encodeURIComponent(sinceIso)}&campaign_id=${encodeURIComponent(cid)}`,
            ),
          )
        : false;
      const panels = Object.fromEntries(
        dims.map((dim) => [
          dim,
          fail?.(sectionUrl("/api/report/over", { dim }))
            ? { ok: false, error: "fixture unavailable" }
            : {
                ok: true,
                data: {
                  ok: true,
                  dim,
                  since: sinceIso,
                  rows: options.panelRows?.(dim) ?? [{ [dim]: dim === "country" ? "US" : "22", ...summary }],
                },
              },
        ]),
      );
      return route.fulfill({
        json: {
          ok: true,
          since: sinceIso,
          until: untilIso,
          campaignId: cid,
          bucket: url.searchParams.get("bucket") ?? "hour",
          ...(url.searchParams.get("include_summary") === "0"
            ? {}
            : {
                summary: failSummary ? { ok: false, error: "fixture unavailable" } : { ok: true, data: summary },
              }),
          series: failSeries
            ? { ok: false, error: "fixture unavailable" }
            : { ok: true, data: { ok: true, since: sinceIso, rows: [{ bucket: sinceIso, ...summary }] } },
          panels,
          ...(url.searchParams.get("include_recent") === "0"
            ? {}
            : {
                recent: failRecent
                  ? { ok: false, error: "fixture unavailable" }
                  : {
                      ok: true,
                      data: {
                        ok: true,
                        since: sinceIso,
                        limit: 10,
                        rows: [
                          {
                            clickId: "original-click-uuid",
                            ts: SINCE,
                            campaignId: cid,
                            offerId: "23",
                            os: "Windows",
                            browser: "Chrome",
                            requestContext: { ip: IP },
                          },
                        ],
                        has_more: false,
                        next_before: null,
                      },
                    },
              }),
          ...(url.searchParams.get("include_campaigns") === "1"
            ? {
                campaigns: {
                  ok: true,
                  data: {
                    rows: [
                      { id: "22", name: "Campaign A" },
                      { id: "23", name: "Campaign B" },
                    ],
                    truncated: false,
                  },
                },
              }
            : {}),
          ...(cmpSince
            ? {
                compareSummary: failCompareSummary
                  ? { ok: false, error: "fixture unavailable" }
                  : { ok: true, data: options.compareSummary ?? summary },
                compareSeries: failCompareSeries
                  ? { ok: false, error: "fixture unavailable" }
                  : { ok: true, data: { ok: true, since: cmpSince, rows: [{ bucket: cmpSince, ...summary }] } },
              }
            : {}),
        },
      });
    }
    if (["/api/stats/summary", "/api/report/over", "/api/admin/clicks"].includes(path)) {
      requests.push(url);
      if (path === "/api/stats/summary") return route.fulfill({ json: summary });
      if (path === "/api/admin/clicks") {
        return route.fulfill({
          json: {
            ok: true,
            rows: [
              {
                clickId: "original-click-uuid",
                ts: SINCE,
                campaignId: url.searchParams.get("campaign_id") ?? "22",
                offerId: "23",
                os: "Windows",
                browser: "Chrome",
                requestContext: { ip: IP },
              },
            ],
            has_more: false,
          },
        });
      }
      const dim = url.searchParams.get("dim");
      return route.fulfill({
        json: {
          ok: true,
          rows: dim
            ? [{ [dim]: dim === "country" ? "US" : "22", ...summary }]
            : [{ bucket: url.searchParams.get("since_iso") ?? SINCE, ...summary }],
        },
      });
    }
    unexpected.push(path);
    return route.fulfill({ status: 501, json: { ok: false, error: "Unexpected offline request" } });
  });
  return { requests, unexpected };
}

function exactUrl(extra = "") {
  return `/?${new URLSearchParams({ campaign: "22", since: SINCE, until: UNTIL, compare: "custom", compareFactor: "3", keep: "bookmark" })}${extra}`;
}

test("Dashboard restores a shared exact scope and sends it to every data section", async ({ page }) => {
  const api = await dashboardApi(page);
  await page.goto(exactUrl());
  await expect(page.getByLabel("Campaigns", { exact: true })).toHaveValue("22");
  await expect(page.getByLabel("Compare Factor", { exact: true })).toHaveValue("3");
  await expect(page.getByTestId("recent-clicks")).toContainText("original-click-uuid");
  await expect.poll(() => api.requests.filter((u) => u.pathname === "/api/dashboard/bootstrap").length).toBe(1);
  const comparisonSince = new Date(Date.parse(SINCE) - (Date.parse(UNTIL) - Date.parse(SINCE)) * 3).toISOString();
  const req = api.requests.find((u) => u.pathname === "/api/dashboard/bootstrap")!;
  expect(req.searchParams.get("campaign_id")).toBe("22");
  expect(req.searchParams.get("since_iso")).toBe(SINCE);
  expect(req.searchParams.get("until_iso")).toBe(UNTIL);
  expect(req.searchParams.get("compare_since_iso")).toBe(comparisonSince);
  expect(req.searchParams.get("include_summary")).toBe("1");
  expect(req.searchParams.get("include_recent")).toBe("1");
  expect(req.searchParams.get("dims")?.split(",")).toEqual(
    expect.arrayContaining(["campaignId", "offerId", "sourceId"]),
  );
  expect(new URL(page.url()).searchParams.get("keep")).toBe("bookmark");
  expect(api.unexpected).toEqual([]);
});

test("Campaign and comparison edits survive refresh and browser back/forward", async ({ page }) => {
  const api = await dashboardApi(page);
  await page.goto(exactUrl("&tag=one&tag=two"));
  const campaigns = page.getByLabel("Campaigns", { exact: true });
  const factor = page.getByLabel("Compare Factor", { exact: true });
  await expect(campaigns).toHaveValue("22");
  await campaigns.selectOption("23");
  await expect(page).toHaveURL(/campaign=23/);
  await factor.selectOption("7");
  await expect(page).toHaveURL(/compareFactor=7/);
  await page.reload();
  await expect(campaigns).toHaveValue("23");
  await expect(factor).toHaveValue("7");
  await page.goBack();
  await expect(factor).toHaveValue("3");
  await expect(campaigns).toHaveValue("23");
  await page.goBack();
  await expect(campaigns).toHaveValue("22");
  await page.goForward();
  await expect(campaigns).toHaveValue("23");
  const params = new URL(page.url()).searchParams;
  expect(params.get("since")).toBe(SINCE);
  expect(params.get("until")).toBe(UNTIL);
  expect(params.get("keep")).toBe("bookmark");
  expect(params.getAll("tag")).toEqual(["one", "two"]);
  expect(api.unexpected).toEqual([]);
});

test("Bootstrap campaigns are cached for the next scope and not requested twice", async ({ page }) => {
  const api = await dashboardApi(page);
  await page.goto(exactUrl());
  const campaigns = page.getByLabel("Campaigns", { exact: true });
  await expect(campaigns.getByRole("option", { name: "Campaign B", exact: true })).toHaveCount(1);
  const first = api.requests.find((url) => url.pathname === "/api/dashboard/bootstrap")!;
  expect(first.searchParams.get("include_campaigns")).toBe("1");

  const before = api.requests.length;
  await campaigns.selectOption("23");
  await expect(campaigns).toHaveValue("23");
  // 即便第二次 bootstrap 因缓存命中而省略 campaigns，下拉仍须保留非当前 Campaign。
  await expect(campaigns.getByRole("option", { name: "Campaign A", exact: true })).toHaveCount(1);
  await expect
    .poll(() => api.requests.slice(before).filter((url) => url.pathname === "/api/dashboard/bootstrap").length)
    .toBe(1);
  const second = api.requests.slice(before).find((url) => url.pathname === "/api/dashboard/bootstrap")!;
  expect(second.searchParams.get("include_campaigns")).toBe("0");
  expect(api.unexpected).toEqual([]);
});

test("Rapid Campaign and comparison edits merge with the already committed URL", async ({ page }) => {
  const api = await dashboardApi(page);
  await page.goto(exactUrl("&tag=one&tag=two"));
  const campaigns = page.getByLabel("Campaigns", { exact: true });
  const factor = page.getByLabel("Compare Factor", { exact: true });
  await expect(campaigns.getByRole("option", { name: "Campaign B", exact: true })).toHaveCount(1);
  // Both changes run in one browser task, before the Router transition renders new handlers.
  const steps = await page.evaluate(() => {
    const campaigns = document.querySelector<HTMLSelectElement>('select[aria-label="Campaigns"]')!;
    const factor = document.querySelector<HTMLSelectElement>('select[aria-label="Compare Factor"]')!;
    campaigns.value = "23";
    campaigns.dispatchEvent(new Event("change", { bubbles: true }));
    const afterCampaign = location.search;
    factor.value = "7";
    factor.dispatchEvent(new Event("change", { bubbles: true }));
    return [afterCampaign, location.search].map((search) => ({
      campaign: new URLSearchParams(search).get("campaign"),
      factor: new URLSearchParams(search).get("compareFactor"),
    }));
  });
  expect(steps).toEqual([
    { campaign: "23", factor: "3" },
    { campaign: "23", factor: "7" },
  ]);
  await expect(campaigns).toHaveValue("23");
  await expect(factor).toHaveValue("7");
  await page.reload();
  await expect(campaigns).toHaveValue("23");
  await expect(factor).toHaveValue("7");
  await page.goBack();
  await expect(campaigns).toHaveValue("23");
  await expect(factor).toHaveValue("3");
  await page.goBack();
  await expect(campaigns).toHaveValue("22");
  const params = new URL(page.url()).searchParams;
  expect(params.get("since")).toBe(SINCE);
  expect(params.get("until")).toBe(UNTIL);
  expect(params.get("keep")).toBe("bookmark");
  expect(params.getAll("tag")).toEqual(["one", "two"]);
  expect(api.unexpected).toEqual([]);
});

test("Rapid Campaign then Refresh never requests the previous scope", async ({ page }) => {
  const api = await dashboardApi(page);
  for (const scope of [
    { url: exactUrl(), crossBucket: false },
    { url: "/?campaign=22&compare=prev", crossBucket: true },
  ]) {
    await page.clock.setFixedTime(new Date("2026-11-12T15:58:00.000Z"));
    await page.goto(scope.url);
    await expect(
      page.getByLabel("Campaigns", { exact: true }).getByRole("option", { name: "Campaign B", exact: true }),
    ).toHaveCount(1);
    await expect(page.getByTestId("recent-clicks")).toContainText("original-click-uuid");
    await expect(page.getByTestId("kpi-clicks")).toContainText("12");
    await expect(page.getByText("Comparison · Clicks", { exact: true })).toBeVisible();
    await expect(page.locator('[data-testid^="panel-"] [role="status"]')).toHaveCount(0);
    if (scope.crossBucket) await page.clock.setFixedTime(new Date("2026-11-12T16:07:00.000Z"));
    const before = api.requests.length;
    const committedCampaign = await page.evaluate(() => {
      const campaigns = document.querySelector<HTMLSelectElement>('select[aria-label="Campaigns"]')!;
      campaigns.value = "23";
      campaigns.dispatchEvent(new Event("change", { bubbles: true }));
      document.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click();
      return new URLSearchParams(location.search).get("campaign");
    });
    expect(committedCampaign).toBe("23");
    await expect(page.getByLabel("Campaigns", { exact: true })).toHaveValue("23");
    await expect
      .poll(
        () => api.requests.slice(before).filter((request) => request.searchParams.get("campaign_id") === "23").length,
      )
      // 当前架构下 Campaign/时间范围变更由合并的 /api/dashboard/bootstrap 承载；
      // 关键是所有后续请求都只带新 campaign，不再请求旧 scope（刷新动作本身由下方独立用例覆盖）。
      .toBeGreaterThanOrEqual(1);
    for (const request of api.requests.slice(before)) {
      expect(request.searchParams.get("campaign_id"), request.toString()).toBe("23");
    }
  }
  expect(api.unexpected).toEqual([]);
});

test("Preferences use draft Apply/Cancel, persist all four sections, and restore defaults only on Apply", async ({
  page,
}) => {
  const api = await dashboardApi(page);
  await page.goto(exactUrl());
  const open = () => page.getByLabel("Dashboard Settings", { exact: true }).click();
  await open();
  const dialog = page.getByRole("dialog", { name: "Dashboard settings", exact: true });
  const metrics = dialog.getByRole("group", { name: "Metrics", exact: true });
  const entities = dialog.getByRole("group", { name: "Top Blocks / Entities", exact: true });
  const columns = dialog.getByRole("group", { name: "Top Blocks / Columns", exact: true });
  const recent = dialog.getByRole("group", { name: "Recent Clicks", exact: true });
  await expect(dialog).toBeVisible();
  await metrics.getByRole("checkbox", { name: "Clicks", exact: true }).uncheck();
  await entities.getByRole("checkbox", { name: "Country", exact: true }).check();
  await expect(page.getByTestId("kpi-clicks")).toBeVisible();
  await expect(page.getByTestId("panel-country")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByLabel("Dashboard Settings", { exact: true })).toBeFocused();
  await open();
  await expect(metrics.getByRole("checkbox", { name: "Clicks", exact: true })).toBeChecked();
  await metrics.getByRole("checkbox", { name: "Clicks", exact: true }).uncheck();
  for (const checkbox of await entities.getByRole("checkbox").all()) await checkbox.uncheck();
  await entities.getByRole("checkbox", { name: "Country", exact: true }).check();
  await columns.getByRole("checkbox", { name: "UC (campaign)", exact: true }).uncheck();
  await recent.getByRole("checkbox", { name: "Browser", exact: true }).uncheck();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("kpi-clicks")).toHaveCount(0);
  await expect(page.getByTestId("panel-country")).toContainText("US");
  // #492 后 country 已属于转化归因维度，conversions 列有真实值（不再显示 —）。
  await expect(page.getByTestId("panel-country").locator("tbody tr").first().locator("td").last()).toHaveText("2");
  await expect(page.getByTestId("panel-campaignId")).toHaveCount(0);
  await expect(
    page.getByTestId("panel-country").getByRole("columnheader", { name: "UC (campaign)", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByTestId("recent-clicks").getByRole("columnheader", { name: "Browser", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByTestId("recent-clicks")).toContainText(IP);
  const previousRequests = api.requests.length;
  await page.reload();
  await expect(page.getByTestId("panel-country")).toBeVisible();
  await expect(page.getByTestId("kpi-clicks")).toHaveCount(0);
  const reloadedBootstrap = api.requests.slice(previousRequests).find((u) => u.pathname === "/api/dashboard/bootstrap");
  expect(reloadedBootstrap?.searchParams.get("dims")).toBe("country");
  // 只隐藏了 Clicks KPI，仍有其余指标需要 summary；include_summary 仅在全部指标都取消时才是 0。
  expect(reloadedBootstrap?.searchParams.get("include_summary")).toBe("1");
  await open();
  await dialog.getByRole("button", { name: "Restore to default", exact: true }).click();
  await expect(metrics.getByRole("checkbox", { name: "Clicks", exact: true })).toBeChecked();
  await expect(page.getByTestId("kpi-clicks")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await open();
  await expect(metrics.getByRole("checkbox", { name: "Clicks", exact: true })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Restore to default", exact: true }).click();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByTestId("kpi-clicks")).toBeVisible();
  await expect(page.getByTestId("panel-country")).toHaveCount(0);
  await expect(
    page.getByTestId("recent-clicks").getByRole("columnheader", { name: "Browser", exact: true }),
  ).toBeVisible();
  expect(api.unexpected).toEqual([]);
});

test("Failed requests remain errors rather than empty tables or zero KPIs", async ({ page }) => {
  await dashboardApi(
    page,
    (u) =>
      u.pathname === "/api/stats/summary" ||
      u.pathname === "/api/admin/clicks" ||
      u.searchParams.get("dim") === "campaignId",
  );
  await page.goto(exactUrl());
  await expect(page.getByTestId("dashboard-summary-error").getByRole("alert")).toContainText("Unable to load metrics");
  await expect(page.getByTestId("kpi-clicks")).toHaveCount(0);
  await expect(page.getByTestId("panel-campaignId").getByRole("alert")).toContainText("Unable to load the report");
  await expect(page.getByTestId("dashboard-recent-error").getByRole("alert")).toContainText(
    "Unable to load the report",
  );
  await expect(page.getByTestId("dashboard-comparison-summary-error").getByRole("alert")).toContainText(
    "Unable to load metrics",
  );
  await expect(page.getByTestId("kpi-delta-clicks")).toHaveCount(0);
  // F-DASH-13：错误区不直出上游原文；每个失败区块都有独立 Retry 入口。
  await expect(page.getByText("fixture unavailable")).toHaveCount(0);
  for (const testId of [
    "dashboard-summary-error",
    "panel-campaignId",
    "dashboard-recent-error",
    "dashboard-comparison-summary-error",
  ]) {
    await expect(page.getByTestId(testId).getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  }
});

test("Comparison failure does not present an unavailable baseline as zero", async ({ page }) => {
  const api = await dashboardApi(
    page,
    (u) => u.pathname === "/api/stats/summary" && u.searchParams.get("until_iso") === SINCE,
  );
  await page.goto(exactUrl());
  await expect(page.getByTestId("kpi-clicks")).toContainText("12");
  await expect(page.getByTestId("dashboard-comparison-summary-error").getByRole("alert")).toContainText(
    "Unable to load metrics",
  );
  await expect(page.getByTestId("kpi-delta-clicks")).toHaveCount(0);
  expect(api.unexpected).toEqual([]);
});

test("Empty selections have honest empty states and avoid hidden panel requests", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "dashboard-prefs",
      JSON.stringify({ metrics: [], panels: [], panelColumns: [], recentColumns: [] }),
    ),
  );
  const api = await dashboardApi(page);
  await page.goto(exactUrl());
  await expect(page.getByText(/No metrics selected/i)).toBeVisible();
  await expect(page.getByText(/No top blocks selected/i)).toBeVisible();
  await expect(page.getByText(/No recent click columns selected/i)).toBeVisible();
  const emptyReq = api.requests.find((u) => u.pathname === "/api/dashboard/bootstrap");
  expect(emptyReq?.searchParams.get("dims")).toBe("");
  expect(emptyReq?.searchParams.get("include_summary")).toBe("0");
  expect(emptyReq?.searchParams.get("include_recent")).toBe("0");
  expect(api.requests.filter((u) => u.searchParams.has("dim"))).toEqual([]);
  expect(api.unexpected).toEqual([]);
});

test("Storage failure is visible and settings remain keyboard accessible at mobile width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "dashboard-prefs") throw new DOMException("Quota exceeded", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  const api = await dashboardApi(page);
  await page.goto(exactUrl());
  const trigger = page.getByLabel("Dashboard Settings", { exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Dashboard settings", exact: true });
  await expect(dialog).toBeVisible();
  const bounds = await dialog.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(391);
  await dialog
    .getByRole("group", { name: "Metrics", exact: true })
    .getByRole("checkbox", { name: "Clicks", exact: true })
    .uncheck();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(/sav|stor|persist/i);
  expect(api.unexpected).toEqual([]);
});

test("Hidden desktop tooltip does not overflow the mobile Dashboard and can reopen", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const api = await dashboardApi(page);
  await page.goto(exactUrl());
  await expect(page.getByTestId("recent-clicks")).toContainText("original-click-uuid");
  const chart = page.getByTestId("dashboard-chart");
  const gridLine = chart.locator(".tc-chart-grid-line").first();
  await gridLine.waitFor({ state: "attached" });
  const desktopPlot = await gridLine.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return { x: bounds.x, y: bounds.y, width: bounds.width };
  });
  const desktopHoverX = desktopPlot.x + desktopPlot.width * 0.8;
  expect(desktopHoverX).toBeGreaterThan(390);
  await page.mouse.move(desktopHoverX, desktopPlot.y + 10);
  const tooltip = chart.locator(".tc-chart-tooltip");
  await expect(tooltip).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(tooltip).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  const sidebar = page.getByLabel("Toggle sidebar", { exact: true });
  if ((await sidebar.getAttribute("aria-expanded")) === "true") await sidebar.click();
  await expect(sidebar).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => (await chart.locator("svg").boundingBox())?.width ?? Infinity).toBeLessThanOrEqual(390);
  const widths = await page.evaluate(
    () =>
      new Promise<{ scrollWidth: number; viewportWidth: number }[]>((resolve) => {
        const samples: { scrollWidth: number; viewportWidth: number }[] = [];
        const started = performance.now();
        const sample = () => {
          samples.push({ scrollWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth });
          if (performance.now() - started >= 300) resolve(samples);
          else requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }),
  );
  await testInfo.attach("mobile-width-samples", { body: JSON.stringify(widths), contentType: "application/json" });
  expect(
    widths.filter(({ scrollWidth, viewportWidth }) => scrollWidth > viewportWidth + 1),
    "A hidden desktop tooltip must not expand the mobile document",
  ).toEqual([]);

  await chart.scrollIntoViewIfNeeded();
  const curve = chart.locator(".tc-chart-line").first();
  const position = await curve.evaluate((element) => {
    const path = element as SVGPathElement;
    const first = path.getPointAtLength(0);
    const matrix = path.getScreenCTM();
    if (!matrix) throw new Error("Chart curve has no screen coordinates");
    const screen = new DOMPoint(first.x, first.y).matrixTransform(matrix);
    return { x: screen.x, y: screen.y };
  });
  await page.mouse.move(position.x, position.y);
  await expect(tooltip).toBeVisible();
  for (const label of ["Clicks", "Comparison · Clicks"]) {
    await expect(
      tooltip
        .locator(".tc-chart-tooltip-item")
        .filter({ has: page.getByText(label, { exact: true }) })
        .locator(".tc-chart-tooltip-item-value"),
    ).toHaveText("12");
  }
  expect(api.unexpected).toEqual([]);
});

test("Failed sections recover via their own Retry without losing healthy sections", async ({ page }) => {
  let failRecent = true;
  let failPanel = true;
  let failCompare = true;
  const api = await dashboardApi(
    page,
    (u) => {
      if (u.pathname === "/api/admin/clicks") return failRecent;
      if (u.searchParams.get("dim") === "campaignId") return failPanel;
      if (u.pathname === "/api/stats/summary" && u.searchParams.get("until_iso") === SINCE) return failCompare;
      return false;
    },
    // Baseline differs from current so a recovered comparison renders a visible delta.
    {
      compareSummary: {
        ...summary,
        clicks: 6,
        uniques: 5,
        conversions: 1,
        cost: 0.5,
        revenue: 3,
        payout: 1,
        profit: 2,
        roi: 2,
      },
    },
  );
  await page.goto(exactUrl());
  await expect(page.getByTestId("kpi-clicks")).toContainText("12");
  await expect(page.getByTestId("dashboard-recent-error").getByRole("alert")).toBeVisible();
  await expect(page.getByTestId("panel-campaignId").getByRole("alert")).toBeVisible();
  await expect(page.getByTestId("dashboard-comparison-summary-error").getByRole("alert")).toBeVisible();
  // Healthy sibling panels keep rendering their data while one panel fails.
  await expect(page.getByTestId("panel-offerId")).toContainText("22");

  failRecent = false;
  await page.getByTestId("dashboard-recent-error").getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByTestId("dashboard-recent-error")).toHaveCount(0);
  await expect(page.getByTestId("recent-clicks")).toContainText("original-click-uuid");
  // Retrying one section must not clear the still-failing ones.
  await expect(page.getByTestId("panel-campaignId").getByRole("alert")).toBeVisible();
  await expect(page.getByTestId("dashboard-comparison-summary-error").getByRole("alert")).toBeVisible();

  failPanel = false;
  await page.getByTestId("panel-campaignId").getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByTestId("panel-campaignId").getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("panel-campaignId")).toContainText("22");
  await expect(page.getByTestId("dashboard-comparison-summary-error").getByRole("alert")).toBeVisible();

  failCompare = false;
  await page
    .getByTestId("dashboard-comparison-summary-error")
    .getByRole("button", { name: "Retry", exact: true })
    .click();
  await expect(page.getByTestId("dashboard-comparison-summary-error")).toHaveCount(0);
  await expect(page.getByTestId("kpi-delta-clicks")).toContainText("100%");
  expect(api.unexpected).toEqual([]);
});

test("Refresh exposes in-flight loading state and ignores repeat clicks", async ({ page }) => {
  let gate: Promise<void> | null = null;
  let release: (() => void) | null = null;
  const attempts: string[] = [];
  const api = await dashboardApi(page, undefined, {
    onRequest: (url) => {
      if (url.pathname === "/api/dashboard/bootstrap") attempts.push(url.toString());
    },
    delay: async (url) => {
      if (gate && url.pathname === "/api/dashboard/bootstrap") await gate;
    },
  });
  await page.goto(exactUrl());
  await expect(page.getByTestId("recent-clicks")).toContainText("original-click-uuid");
  const refresh = page.getByTestId("dashboard-refresh");
  await expect(refresh).toBeEnabled();
  expect(attempts).toHaveLength(1);

  gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveAttribute("aria-busy", "true");
  await expect(refresh.locator(".animate-spin")).toHaveCount(1);
  // Existing data stays readable while the refresh is in flight.
  await expect(page.getByTestId("recent-clicks")).toContainText("original-click-uuid");
  // Programmatic clicks while disabled must not queue a duplicate request.
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-testid="dashboard-refresh"]')!.click());
  await expect.poll(() => attempts.length).toBe(2);
  release!();
  gate = null;
  await expect(refresh).toBeEnabled();
  await expect(refresh).not.toHaveAttribute("aria-busy", "true");
  await expect.poll(() => attempts.length).toBe(2);
  await expect(page.getByTestId("recent-clicks")).toContainText("original-click-uuid");
  expect(api.unexpected).toEqual([]);
});

test("Panel headings stay stable and partial totals are labelled when rows exceed the visible limit", async ({
  page,
}) => {
  const api = await dashboardApi(page, undefined, {
    panelRows: (dim) =>
      Array.from({ length: 10 }, (_, i) => ({
        [dim]: dim === "country" ? "US" : `v${i}`,
        clicks: i + 1,
        uniques: (i + 1) * 2,
        conversions: 0,
      })),
  });
  await page.goto(exactUrl());
  const panel = page.getByTestId("panel-campaignId");
  // F-DASH-24：加载完成后 h2 仍存在，section 用 aria-labelledby 获得稳定可访问名。
  await expect(panel.getByRole("heading", { level: 2, name: "Campaign", exact: true })).toBeVisible();
  await expect(panel).toHaveAttribute("aria-labelledby", "panel-heading-campaignId");
  await expect(page.getByRole("region", { name: "Campaign", exact: true })).toBeVisible();
  // F-DASH-16：表格只展示前 8 行 + 合计行（9 行），首列明确标注部分合计。
  await expect(panel.locator("tbody tr")).toHaveCount(9);
  const totals = panel.getByTestId("report-totals");
  await expect(totals).toContainText("Σ (partial)");
  await expect(totals.locator("td").nth(1)).toHaveText("36");
  await expect(totals.locator("td").nth(2)).toHaveText("72");
  expect(api.unexpected).toEqual([]);
});
