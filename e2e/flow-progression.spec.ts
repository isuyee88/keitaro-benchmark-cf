import { test, expect, type Page, type Route } from "@playwright/test";
import { progressionReportFixture } from "../shared/testing/progression-report-fixture";
import type { ProgressionReportRequest, ProgressionState } from "../shared/progression-report-contract";
import { mockSettingsApi } from "./helpers";

// Explicit UI fixtures. These do not enable or verify real business capture.
async function fixtureApi(page: Page) {
  const control = {
    state: "not_enabled" as ProgressionState,
    status: 200,
    networkError: false,
    zero: false,
    held: [] as Array<{ route: Route; request: ProgressionReportRequest }>,
    hold: false,
    calls: [] as ProgressionReportRequest[],
  };
  const flows = [2, 3].map((id) => ({
    id: String(id),
    campaign_id: "1",
    name: `Fixture Flow ${id}`,
    state: "inactive",
    landing_offer_mode: "paired",
    schema_rows: [],
    schema_revision: "legacy",
  }));
  await mockSettingsApi(page);
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const url = new URL(route.request().url()),
      path = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/report/progression") {
      const request = {
        campaignId: url.searchParams.get("campaign_id")!,
        flowId: url.searchParams.get("flow_id")!,
        since: url.searchParams.get("since_iso")!,
        until: url.searchParams.get("until_iso")!,
      };
      control.calls.push(request);
      if (control.networkError) return route.abort("failed");
      if (control.status !== 200) return json({ ok: false, error: "Fixture read unavailable" }, control.status);
      if (control.hold) {
        control.held.push({ route, request });
        return;
      }
      return json(
        progressionReportFixture(
          request,
          control.state,
          control.zero ? { lpViews: 0, lpClicks: 0, offerVisits: 0 } : undefined,
        ),
      );
    }
    if (path.includes("settings")) return route.fallback();
    if (path === "/api/admin/auth/me")
      return json({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 });
    if (path.includes("monitoring-tasks")) return json({ ok: true, tasks: [] });
    if (path === "/api/admin/campaigns/1")
      return json({ ok: true, row: { id: "1", name: "Progression UI fixture", state: "inactive" } });
    if (path === "/api/admin/flows") return json({ ok: true, rows: flows, total: flows.length, limit: 200, offset: 0 });
    if (path.startsWith("/api/admin/flows/"))
      return json({ ok: true, row: flows.find((row) => path.endsWith("/" + row.id)) });
    return json({ ok: true, rows: [], total: 0, limit: 200, offset: 0, templates: {}, logo: null, favicon: null });
  });
  return control;
}
const toggle = (page: Page, id = 2) => page.getByTestId(`campaign-flow-progression-${id}`);
const summary = (page: Page) => page.getByTestId("flow-progression-summary");
test("#250 inner refresh advances the selected range end rather than rereading an old snapshot", async ({ page }) => {
  const control = await fixtureApi(page);
  await open(page);
  await expect(summary(page)).toHaveAttribute("data-state", "not_enabled");
  const first = control.calls[0];
  await summary(page).getByRole("button", { name: "刷新 LP/Offer 指标" }).click();
  await expect.poll(() => control.calls.length).toBe(2);
  expect(Date.parse(control.calls[1].until)).toBeGreaterThan(Date.parse(first.until));
});
async function open(page: Page) {
  await page.goto("/campaigns/1");
  await toggle(page).click();
}

test("#250 summary starts only after selecting one saved Flow, with explicit loading and disabled nulls", async ({
  page,
}) => {
  const control = await fixtureApi(page);
  control.hold = true;
  await page.goto("/campaigns/1");
  await expect(toggle(page)).toBeVisible();
  expect(control.calls).toHaveLength(0);
  await toggle(page).click();
  await expect(summary(page).getByRole("status")).toHaveText("正在读取 LP/Offer 指标…");
  await expect.poll(() => control.held.length).toBe(1);
  const held = control.held[0];
  await held.route.fulfill({ json: progressionReportFixture(held.request) });
  await expect(summary(page)).toContainText("此 Flow 尚未启用 LP/Offer 事件采集。历史入口点击无法推算这些指标。");
  for (const metric of ["lpViews", "lpClicks", "lpCtr", "offerVisits"])
    await expect(page.getByTestId(`flow-progression-${metric}`)).toHaveText("—");
  await expect(summary(page)).toContainText(held.request.since);
  await expect(summary(page)).toContainText(held.request.until);
  expect(control.calls).toHaveLength(1);
  await expect(page.getByTestId("campaign-flow-clicks-2")).toHaveText("—");
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(summary(page)).toBeVisible();
});

for (const state of ["pending", "partial", "unavailable"] as const) {
  test(`#250 ${state} fixture keeps four values unknown`, async ({ page }) => {
    const control = await fixtureApi(page);
    control.state = state;
    await open(page);
    await expect(summary(page)).toHaveAttribute("data-state", state);
    for (const metric of ["lpViews", "lpClicks", "lpCtr", "offerVisits"])
      await expect(page.getByTestId(`flow-progression-${metric}`)).toHaveText("—");
  });
}
test("#250 available sampled fixture preserves fractions and a repeat-CTA ratio above100%", async ({ page }) => {
  const control = await fixtureApi(page);
  control.state = "available";
  await open(page);
  await expect(page.getByTestId("flow-progression-lpViews")).toHaveText("1.25");
  await expect(page.getByTestId("flow-progression-lpClicks")).toHaveText("2.5");
  await expect(page.getByTestId("flow-progression-lpCtr")).toHaveText("200%");
  await expect(page.getByTestId("flow-progression-offerVisits")).toHaveText("3.25");
  await expect(summary(page)).toContainText("采样估计");
});
test("#250 covered empty fixture shows0 while zero denominator remainsnull", async ({ page }) => {
  const control = await fixtureApi(page);
  control.state = "available";
  control.zero = true;
  await open(page);
  await expect(page.getByTestId("flow-progression-lpViews")).toHaveText("0");
  await expect(page.getByTestId("flow-progression-lpClicks")).toHaveText("0");
  await expect(page.getByTestId("flow-progression-offerVisits")).toHaveText("0");
  await expect(page.getByTestId("flow-progression-lpCtr")).toHaveText("—");
  await expect(summary(page)).toContainText("没有 LP views，无法计算 CTR");
});
test("#250 network failure is explicit and never retried automatically", async ({ page }) => {
  const control = await fixtureApi(page);
  control.networkError = true;
  await open(page);
  await expect(summary(page).getByRole("alert")).toContainText("LP/Offer 指标读取失败");
  expect(control.calls).toHaveLength(1);
  await expect(page.getByTestId("flow-progression-lpViews")).toHaveText("—");
});
test("#250 unauthorized response preserves the existing login redirect", async ({ page }) => {
  const control = await fixtureApi(page);
  control.status = 401;
  await open(page);
  await expect(page).toHaveURL(/\/login\?next=/);
  expect(control.calls).toHaveLength(1);
});
test("#250 changed Flow and range isolate late responses without old placeholders or per-row queries", async ({
  page,
}) => {
  const control = await fixtureApi(page);
  control.hold = true;
  await open(page);
  await expect.poll(() => control.held.length).toBe(1);
  const first = control.held[0];
  await toggle(page, 3).click();
  await expect.poll(() => control.held.length).toBe(2);
  await expect(summary(page)).toHaveAttribute("data-flow-id", "3");
  await expect(page.getByTestId("flow-progression-lpViews")).toHaveText("—");
  await first.route.fulfill({ json: progressionReportFixture(first.request, "available") }).catch(() => {});
  await expect(summary(page).getByRole("status")).toBeVisible();
  const second = control.held[1];
  await second.route.fulfill({
    json: progressionReportFixture(second.request, "available", { lpViews: 4, lpClicks: 1, offerVisits: 1 }),
  });
  await expect(page.getByTestId("flow-progression-lpViews")).toHaveText("4");
  await page.getByLabel("Flows 时间范围").selectOption("7d");
  await expect.poll(() => control.held.length).toBe(3);
  await expect(page.getByTestId("flow-progression-lpViews")).toHaveText("—");
  expect(control.held[2].request.since).not.toBe(second.request.since);
  await control.held[2].route.fulfill({ json: progressionReportFixture(control.held[2].request) });
  await expect(summary(page)).toHaveAttribute("data-state", "not_enabled");
  await toggle(page, 3).click();
  await expect(summary(page)).toBeHidden();
  expect(control.calls).toHaveLength(3);
});
