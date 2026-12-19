import { expect, test, type Page } from "@playwright/test";

import { seedLocale } from "./helpers";

const INITIAL = "2026-11-12T15:58:00.000Z";
const AFTER_MIDNIGHT = "2026-11-12T16:07:00.000Z";

async function mockDashboardClock(page: Page) {
  await seedLocale(page);
  const requests: URL[] = [];
  const unexpected: string[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/admin/campaigns") {
      return route.fulfill({ json: { ok: true, rows: [{ id: "22", name: "Clock campaign" }], total: 1 } });
    }
    if (path === "/api/settings" || path === "/api/runtime/settings") {
      return route.fulfill({ json: { ok: true, settings: {}, items: [] } });
    }
    if (path === "/api/runtime/custom-metrics") return route.fulfill({ json: { ok: true, items: [] } });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { ok: true, currency: "USD" } });
    if (path === "/api/branding") return route.fulfill({ json: { ok: true, branding: {} } });
    if (path === "/api/rum") return route.fulfill({ status: 204, body: "" });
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
      const sinceIso = url.searchParams.get("since_iso") ?? "";
      const cmpSince = url.searchParams.get("compare_since_iso");
      const dims = (url.searchParams.get("dims") ?? "")
        .split(",")
        .map((d) => d.trim())
        .filter(Boolean);
      const zeroSummary = { ok: true, clicks: 0, uniques: 0, conversions: 0, cost: 0, revenue: 0, profit: 0, roi: 0 };
      return route.fulfill({
        json: {
          ok: true,
          since: sinceIso,
          bucket: url.searchParams.get("bucket") ?? "hour",
          summary: { ok: true, data: zeroSummary },
          series: { ok: true, data: { ok: true, since: sinceIso, rows: [] } },
          panels: Object.fromEntries(
            dims.map((dim) => [dim, { ok: true, data: { ok: true, dim, since: sinceIso, rows: [] } }]),
          ),
          recent: { ok: true, data: { ok: true, since: sinceIso, limit: 10, rows: [], has_more: false } },
          ...(url.searchParams.get("include_campaigns") === "1"
            ? { campaigns: { ok: true, data: { rows: [{ id: "22", name: "Clock campaign" }], truncated: false } } }
            : {}),
          ...(cmpSince
            ? {
                compareSummary: { ok: true, data: zeroSummary },
                compareSeries: { ok: true, data: { ok: true, since: cmpSince, rows: [] } },
              }
            : {}),
        },
      });
    }
    if (path === "/api/stats/summary") {
      requests.push(url);
      return route.fulfill({
        json: { ok: true, clicks: 0, uniques: 0, conversions: 0, cost: 0, revenue: 0, profit: 0, roi: 0 },
      });
    }
    if (path === "/api/report/over" || path === "/api/admin/clicks") {
      requests.push(url);
      return route.fulfill({ json: { ok: true, rows: [], has_more: false } });
    }
    unexpected.push(path);
    return route.fulfill({ status: 501, json: { ok: false, error: "Unexpected offline request" } });
  });
  return { requests, unexpected };
}

async function selectPreset(page: Page, label: string) {
  await page.getByRole("button", { name: /^Date Range/ }).click();
  await page
    .getByRole("dialog", { name: "Date Range", exact: true })
    .getByRole("button", { name: label, exact: true })
    .click();
}

async function expectUnifiedBounds(requests: URL[], since: string, until: string, after = 0) {
  const comparisonSince = new Date(Date.parse(since) - (Date.parse(until) - Date.parse(since))).toISOString();
  await expect
    .poll(
      () =>
        requests
          .slice(after)
          .filter((url) => url.pathname === "/api/dashboard/bootstrap" && url.searchParams.get("since_iso") === since)
          .length,
    )
    .toBe(1);
  for (const request of requests.slice(after)) {
    expect(request.searchParams.get("campaign_id"), request.pathname).toBe("22");
    expect(request.searchParams.get("since_iso"), request.pathname).toBe(since);
    expect(request.searchParams.get("until_iso"), request.pathname).toBe(until);
    expect(request.searchParams.get("compare_since_iso"), request.pathname).toBe(comparisonSince);
  }
}

for (const preset of [
  { label: "Today", since: "2026-11-12T16:00:00.000Z", until: "2026-11-12T16:05:00.000Z" },
  { label: "Yesterday", since: "2026-11-11T16:00:00.000Z", until: "2026-11-12T16:00:00.000Z" },
  { label: "Last 7 days", since: "2026-11-05T16:05:00.000Z", until: "2026-11-12T16:05:00.000Z" },
]) {
  test(`Dashboard selects ${preset.label} using the current clock after crossing a bucket and reporting midnight`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(INITIAL));
    const api = await mockDashboardClock(page);
    await page.goto("/?campaign=22&range=3d&compare=prev");
    await expect(page.getByTestId("recent-clicks")).toBeVisible();
    const before = api.requests.length;
    await page.clock.setFixedTime(new Date(AFTER_MIDNIGHT));
    await selectPreset(page, preset.label);
    await expectUnifiedBounds(api.requests, preset.since, preset.until, before);
    await expect(page.getByLabel("Compare Range", { exact: true })).toHaveValue("prev");
    expect(api.unexpected).toEqual([]);
  });
}

test("Dashboard reselects Today and restores a preset from browser history with a fresh shared clock", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(INITIAL));
  const api = await mockDashboardClock(page);
  await page.goto("/?campaign=22&compare=prev");
  await expect(page.getByTestId("recent-clicks")).toBeVisible();
  const before = api.requests.length;
  await page.clock.setFixedTime(new Date(AFTER_MIDNIGHT));
  await selectPreset(page, "Today");
  await expectUnifiedBounds(api.requests, "2026-11-12T16:00:00.000Z", "2026-11-12T16:05:00.000Z", before);

  const beforeSevenDays = api.requests.length;
  await selectPreset(page, "Last 7 days");
  await expect(page.getByRole("button", { name: /^Date Range/ })).toContainText("Last 7 days");
  await expectUnifiedBounds(api.requests, "2026-11-05T16:05:00.000Z", "2026-11-12T16:05:00.000Z", beforeSevenDays);
  await page.clock.setFixedTime(new Date("2026-11-12T16:12:00.000Z"));
  const beforeHistory = api.requests.length;
  await page.goBack();
  await expect(page.getByRole("button", { name: /^Date Range/ })).toContainText("Today");
  await expectUnifiedBounds(api.requests, "2026-11-12T16:00:00.000Z", "2026-11-12T16:10:00.000Z", beforeHistory);
  expect(api.unexpected).toEqual([]);
});
