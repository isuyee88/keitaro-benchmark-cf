import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi, seedLocale } from "./helpers";

async function prepare(page: Page) {
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockEntityApi(page);
  await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
}

for (const mode of ["mantine", "legacy"] as const) {
  for (const width of [390, 1440]) {
    test(`${mode} ${width}: list retry keeps the current filters, page and columns`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await prepare(page);
      await page.addInitScript((value) => localStorage.setItem("campaigns.ui", value), mode);
      let blocked = true;
      const requests: string[] = [];
      await page.route("**/api/admin/campaigns?**", (route) => {
        requests.push(route.request().url());
        if (blocked) return route.abort("failed");
        return route.fulfill({
          json: {
            ok: true,
            rows: [{ id: "550", name: "Recovery campaign", state: "active", created_at: "2026-11-28T00:00:00Z" }],
            total: 51,
          },
        });
      });
      await page.goto("/campaigns?q=Recovery&state=active&size=25&page=1&cols=id,name");
      const alert = page.getByTestId("query-error-list");
      await expect(alert).toBeVisible();
      await expect(alert).toContainText("列表加载失败");
      await expect(alert).not.toContainText("Failed to fetch");
      const before = page.url();
      const lastRequest = requests.at(-1);
      expect(new URL(lastRequest!).searchParams.get("offset")).toBe("25");
      blocked = false;
      await alert.getByRole("button", { name: "重试", exact: true }).click();
      await expect(page.getByRole("link", { name: "Recovery campaign", exact: true })).toBeVisible();
      await expect(alert).toHaveCount(0);
      expect(page.url()).toBe(before);
      expect(requests.at(-1)).toBe(lastRequest);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
}

test("metrics failure retries only metrics and keeps a successful list visible", async ({ page }) => {
  await prepare(page);
  let listReads = 0;
  let blocked = true;
  await page.route("**/api/admin/campaigns?**", (route) => {
    listReads += 1;
    return route.fulfill({
      json: { ok: true, rows: [{ id: "550", name: "Metrics recovery", state: "active" }], total: 1 },
    });
  });
  await page.route("**/api/report/over**", (route) =>
    blocked
      ? route.fulfill({ status: 503, json: { ok: false, error: "private upstream detail" } })
      : route.fulfill({ json: { ok: true, rows: [{ campaignId: "550", clicks: 7, uniques: 5, conversions: 1 }] } }),
  );
  await page.goto("/campaigns");
  await expect(page.getByRole("link", { name: "Metrics recovery", exact: true })).toBeVisible();
  const alert = page.getByTestId("query-error-metrics");
  await expect(alert).toContainText("统计加载失败");
  await expect(alert).not.toContainText("private upstream detail");
  const reads = listReads;
  blocked = false;
  await alert.getByRole("button", { name: "重试", exact: true }).click();
  await expect(alert).toHaveCount(0);
  expect(listReads).toBe(reads);
});

test("403 shows a safe localized reason, does not retry automatically, and offers manual recovery", async ({
  page,
}) => {
  await prepare(page);
  let reads = 0;
  await page.route("**/api/admin/campaigns?**", (route) => {
    reads += 1;
    return route.fulfill({ status: 403, json: { ok: false, error: "private permission detail" } });
  });
  await page.goto("/campaigns");
  const alert = page.getByTestId("query-error-list");
  await expect(alert).toContainText("没有权限");
  await expect(alert).not.toContainText("private permission detail");
  const firstReads = reads;
  await page.waitForTimeout(1200);
  expect(reads).toBe(firstReads);
  await page.getByTestId("language-switcher").click();
  await expect(alert).toContainText("You do not have permission");
  await expect(alert.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  const result = await new AxeBuilder({ page }).include('[data-testid="query-error-list"]').analyze();
  expect(result.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
});

for (const kind of ["clicks", "conversions"] as const) {
  test(`${kind} retry preserves the log observation and selected columns`, async ({ page }) => {
    await prepare(page);
    let blocked = true;
    const requests: string[] = [];
    await page.route(`**/api/admin/${kind}**`, (route) => {
      requests.push(route.request().url());
      return blocked
        ? route.fulfill({ status: 502, json: { ok: false, error: "private log detail" } })
        : route.fulfill({ json: { ok: true, rows: [], hasMore: false, next_before: null } });
    });
    await page.goto(`/reports/${kind}?size=25&cols=clickId,campaignId`);
    const alert = page.getByTestId("query-error-log");
    await expect(alert).toBeVisible();
    const before = page.url();
    const lastRequest = requests.at(-1);
    blocked = false;
    await alert.getByRole("button", { name: "重试", exact: true }).click();
    await expect(alert).toHaveCount(0);
    expect(page.url()).toBe(before);
    expect(requests.at(-1)).toBe(lastRequest);
  });
}

test("grouped report can recover without recreating its applied query", async ({ page }) => {
  // 创建页双语后固定英文（Grouping 1/Create 锚点）。
  await seedLocale(page);
  await prepare(page);
  let blocked = true;
  const requests: string[] = [];
  await page.route("**/api/report/group**", (route) => {
    requests.push(route.request().url());
    return blocked
      ? route.fulfill({ status: 503, json: { ok: false, error: "private report detail" } })
      : route.fulfill({
          json: { ok: true, dims: ["offerId"], rows: [{ values: ["recovered-offer"], clicks: 3 }], has_more: false },
        });
  });
  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const alert = page.getByTestId("query-error-report");
  await expect(alert).toBeVisible();
  const before = page.url();
  const lastRequest = requests.at(-1);
  blocked = false;
  await alert.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("cell", { name: "recovered-offer", exact: true })).toBeVisible();
  expect(page.url()).toBe(before);
  expect(requests.at(-1)).toBe(lastRequest);
});

test("401 returns to login without an automatic retry", async ({ page }) => {
  await prepare(page);
  const requests: string[] = [];
  await page.route("**/api/admin/campaigns?**", (route) => {
    requests.push(route.request().url());
    return route.fulfill({ status: 401, json: { ok: false, error: "expired" } });
  });
  await page.goto("/campaigns?q=Recovery");
  await expect(page).toHaveURL(/\/login\?next=/);
  expect(requests.length).toBeGreaterThan(0);
  // Dev StrictMode may cancel and remount the initial query. No request may follow the auth redirect.
  const readsAtLogin = requests.length;
  await page.waitForTimeout(1200);
  expect(requests.length).toBe(readsAtLogin);
  expect(await page.evaluate(() => localStorage.getItem("admin.token"))).toBeNull();
});

test("retry is disabled while a failed list request is in flight", async ({ page }) => {
  await prepare(page);
  let recovered = false;
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/admin/campaigns?**", async (route) => {
    if (!recovered) return route.fulfill({ status: 400, json: { ok: false, error: "private validation detail" } });
    await gate;
    return route.fulfill({ json: { ok: true, rows: [], total: 0 } });
  });
  await page.goto("/campaigns");
  const alert = page.getByTestId("query-error-list");
  await expect(alert).toContainText("检查筛选条件");
  recovered = true;
  await alert.getByRole("button", { name: "重试", exact: true }).click();
  await expect(alert.getByRole("button", { name: "正在重试…", exact: true })).toBeDisabled();
  release!();
  await expect(alert).toHaveCount(0);
});

test("Trends retries its current segment without resetting the report", async ({ page }) => {
  await prepare(page);
  let blocked = true;
  await page.route("**/api/report/over**", (route) =>
    blocked
      ? route.fulfill({ status: 502, json: { ok: false, error: "private trends detail" } })
      : route.fulfill({ json: { ok: true, rows: [{ bucket: "2026-11-28 00:00:00", clicks: 3 }] } }),
  );
  await page.goto("/trends");
  const alert = page.getByTestId("query-error-report");
  await expect(alert).toBeVisible();
  const before = page.url();
  blocked = false;
  await alert.getByRole("button", { name: "重试", exact: true }).click();
  await expect(alert).toHaveCount(0);
  expect(page.url()).toBe(before);
});

for (const mode of ["mantine", "legacy"] as const) {
  test(`${mode}: Flow counts ride the Campaign list (hidden = zero reads; unavailable ≠ 0; refresh restores)`, async ({
    page,
  }) => {
    await prepare(page);
    await page.addInitScript((value: string) => {
      localStorage.setItem("campaigns.ui", value);
      localStorage.setItem("i18nextLng", "en-US");
    }, mode);
    let flowsRequests = 0;
    await page.route("**/api/admin/flows?**", (route) => {
      flowsRequests += 1;
      return route.fulfill({ json: { ok: true, rows: [], total: 0 } });
    });
    let unavailable = true;
    await page.route("**/api/admin/campaigns?**", (route) => {
      const url = new URL(route.request().url());
      const include = url.searchParams.get("include_flow_counts") === "1";
      return route.fulfill({
        json: {
          ok: true,
          rows: [
            {
              id: "7",
              name: "Flow Count Campaign",
              state: "active",
              created_at: "2026-11-28T00:00:00Z",
              ...(include ? (unavailable ? { flow_count_status: "unavailable" } : { flow_count: 2 }) : {}),
            },
          ],
          total: 1,
          limit: 25,
          offset: 0,
        },
      });
    });
    await page.goto("/campaigns");
    await expect(page.getByTestId("object-list-campaigns")).toBeVisible();
    // 列隐藏：零全目录读取、列表请求不带投影参数；隐藏时错误也不出现。
    expect(flowsRequests).toBe(0);
    // 显示 Flows 列 → include_flow_counts=1 → 计数不可用（≠真实 0）→ 点击既有 Refresh 恢复数值。
    if (mode === "mantine") {
      await page.getByTestId("campaigns-columns").click();
      await page.getByRole("checkbox", { name: "Flows", exact: true }).check();
      await page.getByTestId("campaigns-columns").click();
      await expect(page.getByTestId("campaigns-count-unavailable-7")).toHaveText("Count temporarily unavailable");
    } else {
      await page.getByTestId("column-picker").click();
      await page.getByRole("checkbox", { name: "Flows", exact: true }).check();
      await page.getByTestId("column-picker").click();
      await expect(page.getByTestId("campaigns-count-unavailable-7")).toHaveText("Count temporarily unavailable");
    }
    expect(flowsRequests).toBe(0);
    unavailable = false;
    if (mode === "mantine") await page.getByTestId("campaigns-refresh").click();
    else await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(page.getByTestId("campaigns-count-unavailable-7")).toHaveCount(0);
    await expect(page.getByTestId("flows-7")).toHaveText("2");
    expect(flowsRequests).toBe(0);
  });
}
