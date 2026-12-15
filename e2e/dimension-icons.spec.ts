import { test, expect, type Page } from "@playwright/test";
import { mockEntityApi, seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page, "en-US");
});
import { parseCsv } from "../web/src/lib/csv";

const CLICK = {
  ts: "2026-11-03T10:00:00Z",
  clickId: "visual-click",
  campaignId: "campaign-1",
  offerId: "offer-1",
  flowId: null,
  landingId: null,
  sourceId: null,
  subId: null,
  country: "US",
  os: "iOS",
  browser: "Safari",
  device: "mobile",
  isBot: false,
  isUnique: true,
};
const METRICS = {
  clicks: 12,
  uniques: 8,
  conversions: 2,
  sales: 1,
  leads: 1,
  rejected: 0,
  cost: 1,
  revenue: 4,
  payout: 2,
  profit: 3,
  cr: 2 / 12,
  epc: 4 / 12,
  cpc: 1 / 12,
  roi: 3,
  bots: 0,
};

async function mockDimensions(page: Page, rows = [CLICK]) {
  await mockEntityApi(page);
  const requests: URL[] = [];
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const url = new URL(route.request().url());
    const path = url.pathname;
    let body: unknown;
    if (path === "/api/admin/clicks") {
      requests.push(url);
      body = { ok: true, rows, has_more: false, next_before: null, next_before_id: null };
    } else if (path === "/api/admin/auth/me") {
      body = { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 };
    } else if (path === "/api/runtime/currency") {
      body = { currency: "USD" };
    } else if (path === "/api/dashboard/bootstrap") {
      // 仪表盘已收敛为单次 bootstrap（#1148 perf）：旧版逐面板桩（/api/admin/clicks、/api/stats/summary）
      // 只在 bootstrap 返回 404/501 时作为 fallback 生效，未桩 bootstrap 会打到真实 Worker 并渲染错误态。
      const since = url.searchParams.get("since_iso") ?? "2026-11-01T00:00:00Z";
      const dims = (url.searchParams.get("dims") ?? "")
        .split(",")
        .map((dim) => dim.trim())
        .filter(Boolean);
      const panels = Object.fromEntries(
        dims.map((dim) => [dim, { ok: true, data: { ok: true, dim, since, rows: [] } }]),
      );
      body = {
        ok: true,
        since,
        bucket: url.searchParams.get("bucket") ?? "hour",
        summary: { ok: true, data: { ok: true, since, ...METRICS, conversionRate: METRICS.cr } },
        series: { ok: true, data: { ok: true, since, rows: [] } },
        panels,
        recent: { ok: true, data: { ok: true, since, limit: 10, rows, next_before: null } },
        campaigns: { ok: true, data: { rows: [], truncated: false } },
      };
    } else if (path === "/api/runtime/custom-metrics") {
      body = { ok: true, items: [] };
    } else if (path === "/api/stats/summary") {
      body = { ok: true, ...METRICS, conversionRate: METRICS.cr };
    } else if (path === "/api/report/over") {
      body = { ok: true, rows: [] };
    } else if (path === "/api/report/group") {
      const dims = (url.searchParams.get("dims") ?? "").split(",");
      const values: Record<string, string> = { country: "US", browser: "Safari", device: "mobile", os: "iOS" };
      body = { ok: true, dims, rows: [{ values: dims.map((dim) => values[dim]), ...METRICS }], has_more: false };
    } else if (path === "/api/admin/conversions") {
      body = {
        ok: true,
        next_before: null,
        rows: [
          {
            id: 1,
            conversionId: "visual-conversion",
            clickId: CLICK.clickId,
            campaignId: CLICK.campaignId,
            offerId: CLICK.offerId,
            flowId: null,
            landingId: null,
            sourceId: null,
            status: "approved",
            conversionType: "sale",
            statusRaw: "sale",
            revenue: 4,
            payout: 2,
            cost: 1,
            currency: "USD",
            isUnique: true,
            createdAt: CLICK.ts,
            attributed: true,
          },
        ],
      };
    } else if (path === "/api/admin/exports") {
      body = { ok: true, rows: [], row: { id: "export-1" } };
    } else {
      return route.fallback();
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  return requests;
}

test("click dimensions render local graphics in light and dark narrow tables without changing sorting", async ({
  page,
}, testInfo) => {
  const requests = await mockDimensions(page);
  await page.goto("/reports/clicks");
  const row = page.getByTestId("click-table").locator("tbody tr").first();
  for (const [dimension, text, icon] of [
    ["country", "US", "us"],
    ["os", "iOS", "apple"],
    ["browser", "Safari", "safari"],
    ["device", "mobile", "mobile"],
  ]) {
    const cell = row.locator(`[data-dimension='${dimension}']`).first();
    await expect(cell).toHaveText(text);
    await expect(cell.locator(`[data-dimension-icon='${icon}']`)).toBeVisible();
    await expect(cell.locator("[data-dimension-icon]")).toHaveAttribute("aria-hidden", "true");
  }
  const flag = row.locator("img[data-dimension-icon='us']");
  await expect(flag).toHaveAttribute("src", "/icons/flags/us.svg");
  await expect(flag).toHaveAttribute("alt", "");
  await expect.poll(() => flag.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await page.setViewportSize({ width: 480, height: 800 });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const icon of await row.locator("[data-dimension-icon]").all()) {
      await expect(icon).toBeVisible();
      const box = await icon.boundingBox();
      expect(box?.width).toBeGreaterThan(0);
      expect(box?.width).toBeLessThanOrEqual(32);
      expect(box?.height).toBeLessThanOrEqual(32);
    }
    await page.screenshot({ path: testInfo.outputPath(`click-dimensions-${theme}-narrow.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1600, height: 900 });
  await row.locator("[data-dimension='device']").scrollIntoViewIfNeeded();
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await page.screenshot({ path: testInfo.outputPath(`click-dimensions-${theme}-wide.png`), fullPage: true });
  }
  await page.getByRole("button", { name: "Sort by Country flag", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe("country");
});

test("optional graphical aliases retain text-only CSV values", async ({ page }) => {
  await mockDimensions(page);
  await page.addInitScript(() => {
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      void blob.text().then((text) => {
        (window as unknown as { dimensionCsv: string }).dimensionCsv = text;
      });
      return original(blob);
    };
  });
  await page.goto("/reports/clicks");
  await page.getByTestId("column-picker").click();
  const search = page.getByTestId("column-search");
  for (const name of ["Country", "Browser logo"]) {
    await search.fill(name);
    await page.getByRole("checkbox", { name, exact: true }).check();
  }
  await page.getByTestId("column-picker").click();
  const row = page.getByTestId("click-table").locator("tbody tr").first();
  await expect(row.locator("[data-dimension='country']")).toHaveCount(2);
  await expect(row.locator("[data-dimension='browser']")).toHaveCount(2);
  await Promise.all([page.waitForEvent("download"), page.getByTestId("export").click()]);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { dimensionCsv?: string }).dimensionCsv ?? ""))
    .toContain("Safari");
  const csv = await page.evaluate(() => (window as unknown as { dimensionCsv: string }).dimensionCsv);
  // #341 CSV 记录分隔符为 CRLF：裸 split("\n") 会在行尾残留 \r（最后一个列名命中时断言失败）。
  // 改用与产品同一套 RFC 4180 解析（parseCsv），引号内逗号也不会被切错。
  const parsed = parseCsv(csv);
  const [headers, values] = [parsed[0], parsed[1]];
  for (const [name, value] of [
    ["Country flag", "US"],
    ["Country", "US"],
    ["Browser", "Safari"],
    ["Browser logo", "Safari"],
    ["OS Logo", "iOS"],
    ["Device type", "mobile"],
  ]) {
    expect(values[headers.indexOf(name)]).toBe(value);
  }
  expect(csv).not.toMatch(/<svg|<img|\/icons\//);
});

test("unknown and unsafe country values stay text without requesting invented images", async ({ page }) => {
  await mockDimensions(page, [
    { ...CLICK, clickId: "unknown", country: "ZZ", browser: "Unlisted browser" },
    { ...CLICK, clickId: "unsafe", country: "../../unsafe.svg" },
    { ...CLICK, clickId: "missing", country: "", os: "", browser: "", device: "" },
  ]);
  await page.goto("/reports/clicks");
  const rows = page.getByTestId("click-table").locator("tbody tr");
  await expect(rows.nth(0).locator("[data-dimension='country']")).toHaveText("ZZ");
  await expect(rows.nth(1).locator("[data-dimension='country']")).toHaveText("../../unsafe.svg");
  await expect(rows.nth(2).locator("[data-dimension='country']")).toHaveText("—");
  await expect(rows.locator("[data-dimension='country'] img")).toHaveCount(0);
  await expect(rows.nth(0).locator("[data-dimension='browser']")).toHaveText("Unlisted browser");
});

test("failed flag resource preserves text and another country recovers on the same row in dark-hc", async ({
  page,
}) => {
  await mockDimensions(page);
  await page.addInitScript(() => localStorage.setItem("tc-theme", "dark-hc"));
  await page.route("**/icons/flags/us.svg", (route) => route.fulfill({ status: 404, body: "not found" }));
  const failedResource = page.waitForResponse((response) => new URL(response.url()).pathname === "/icons/flags/us.svg");
  await page.goto("/reports/clicks");
  expect((await failedResource).status()).toBe(404);
  const country = page.getByTestId("click-table").locator("tbody tr").first().locator("[data-dimension='country']");
  await expect(country).toHaveText("US");
  await expect(country.locator("img")).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark-hc");

  // Re-fetch the same click ID so React retains the component that saw the failed flag.
  await page.route("**/api/admin/clicks**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        rows: [{ ...CLICK, country: "JP" }],
        has_more: false,
        next_before: null,
        next_before_id: null,
      }),
    }),
  );
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(country).toHaveText("JP");
  const recoveredFlag = country.locator("img[data-dimension-icon='jp']");
  await expect(recoveredFlag).toBeVisible();
  await expect(recoveredFlag).toHaveAttribute("src", "/icons/flags/jp.svg");
  await expect
    .poll(() => recoveredFlag.evaluate((image) => (image as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
});

test("dashboard recent clicks and report grouping use the shared dimension graphics", async ({ page }) => {
  // 创建页双语后固定英文（Grouping 1 锚点）。
  await seedLocale(page);
  await mockDimensions(page);
  await page.goto("/");
  const recent = page.getByTestId("recent-clicks");
  await expect(recent.locator("[data-dimension='os']")).toHaveText("iOS");
  await expect(recent.locator("[data-dimension-icon='safari']")).toBeVisible();
  await page.goto("/reports/create");
  for (const [index, dim] of ["country", "browser", "device", "os"].entries()) {
    await page.getByLabel(`Grouping ${index + 1}`, { exact: true }).selectOption(dim);
  }
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const row = page.getByTestId("report-table").locator("tbody tr").first();
  for (const [dim, text] of [
    ["country", "US"],
    ["browser", "Safari"],
    ["device", "mobile"],
    ["os", "iOS"],
  ]) {
    await expect(row.locator(`[data-dimension='${dim}']`)).toHaveText(text);
    await expect(row.locator(`[data-dimension='${dim}'] [data-dimension-icon]`)).toBeVisible();
  }
});

test("conversion metadata that was never captured does not acquire invented graphics", async ({ page }) => {
  await mockDimensions(page);
  await page.goto("/reports/conversions");
  await page.getByTestId("column-picker").click();
  const search = page.getByTestId("column-search");
  for (const name of ["Country flag", "Browser logo", "OS Logo", "Device type"]) {
    await search.fill(name);
    await page.getByRole("checkbox", { name: new RegExp(`^${name}`) }).check();
  }
  const row = page.getByTestId("conversion-table").locator("tbody tr").first();
  await expect(row).toContainText("visual-conversion");
  await expect(row.locator("[data-dimension-icon]")).toHaveCount(0);
  const table = page.getByTestId("conversion-table");
  const dimensionKeys: Record<string, string> = {
    "Country flag": "country",
    "Browser logo": "browserLogo",
    "OS Logo": "os",
    "Device type": "device",
  };
  for (const name of Object.keys(dimensionKeys)) {
    const index = await table
      .locator(`th:has([data-col-key="${dimensionKeys[name]}"])`)
      .evaluate((cell) => (cell as HTMLTableCellElement).cellIndex);
    await expect(row.locator("td").nth(index)).toHaveText("—");
  }
  const clickIndex = await table
    .locator('th:has([data-col-key="clickId"])')
    .evaluate((cell) => (cell as HTMLTableCellElement).cellIndex);
  await expect(row.locator("td").nth(clickIndex)).toHaveText(CLICK.clickId);
});
