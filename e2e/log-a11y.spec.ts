import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// #1542 / F-LOG-05 / F-LOG-12：日志表头的真实 DOM 排序语义 + 首列实体列重排后不产生嵌套交互元素。

const CLICK = {
  clickId: "click-1",
  ts: "2026-01-01 00:30:00",
  campaignId: "campaign-a",
  offerId: "offer-a",
  flowId: "flow-a",
  landingId: null,
  sourceId: "source-a",
  subId: null,
  country: "JP",
  device: "mobile",
  os: "iOS",
  browser: "Safari",
  isBot: false,
  isUnique: false,
  cost: 0,
  requestContext: {
    ip: "203.0.113.10",
    asn: 0,
    city: "Tokyo",
    secFetchMode: "navigate",
    secFetchDest: "document",
    secFetchSite: "cross-site",
  },
  context: { userAgent: "fixture-agent" },
  subIds: ["sub-1"],
};

const CONVERSION = {
  id: 1,
  conversionId: "conversion-1",
  clickId: "click-1",
  campaignId: "campaign-a",
  offerId: "offer-a",
  flowId: "flow-a",
  landingId: null,
  sourceId: "source-a",
  status: "approved",
  conversionType: "sale",
  statusRaw: "sale",
  revenue: 0,
  payout: 0,
  cost: 0,
  currency: "USD",
  isUnique: false,
  attributed: true,
  createdAt: "2026-01-01T00:30:00+08:00",
  contextState: "captured",
  contextCapturedAt: "2025-12-31T16:20:00Z",
  requestContext: CLICK.requestContext,
  context: { userAgent: "fixture-agent" },
  clickDimensions: { country: "JP", device: "mobile", isBot: false },
  subIds: CLICK.subIds,
};

async function mockLogApis(page: Page) {
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (path === "/api/admin/auth/me")
      return route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } });
    if (path === "/api/admin/bootstrap")
      return route.fulfill({
        json: {
          ok: true,
          me: { ok: true, sub: "admin", role: "administrator" },
          currency: "USD",
          timezone: "UTC",
          customMetrics: [],
        },
      });
    if (path === "/api/admin/notifications")
      return route.fulfill({
        json: { ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] },
      });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { ok: true, currency: "USD" } });
    if (path === "/api/admin/exports" && method === "POST")
      return route.fulfill({ json: { ok: true, row: { id: "fixture-export" } } });
    if (path === "/api/admin/campaigns/campaign-a")
      return route.fulfill({ json: { ok: true, row: { id: "campaign-a", name: "Campaign A" } } });
    if (path === "/api/admin/clicks")
      return route.fulfill({ json: { ok: true, rows: [CLICK], has_more: false, next_before: null } });
    if (path === "/api/admin/conversions")
      return route.fulfill({
        json: {
          ok: true,
          rows: [CONVERSION],
          has_more: false,
          next_before: null,
          next_before_id: null,
          context_snapshot_iso: "2026-01-02T00:00:00Z",
        },
      });
    return route.fulfill({
      json: { ok: true, rows: [], items: [], total: 0, has_more: false, currency: "USD" },
    });
  });
}

type HeaderInfo = { key: string | null; scope: string | null; ariaSort: string | null };

function tableHeaderState(page: Page, tableId: string): Promise<HeaderInfo[]> {
  return page
    .getByTestId(tableId)
    .locator("thead th")
    .evaluateAll((cells) =>
      cells.map((cell) => ({
        key: cell.querySelector("[data-col-key]")?.getAttribute("data-col-key") ?? null,
        scope: cell.getAttribute("scope"),
        ariaSort: cell.getAttribute("aria-sort"),
      })),
    );
}

test("log table headers expose scope=col and live aria-sort on the real DOM", async ({ page }) => {
  await mockLogApis(page);
  await page.goto("/reports/clicks");
  const table = page.getByTestId("click-table");
  await expect(table.locator("thead th").first()).toBeVisible();
  await expect
    .poll(async () => (await tableHeaderState(page, "click-table")).every((h) => h.scope === "col"))
    .toBe(true);
  const headers = await tableHeaderState(page, "click-table");
  expect(headers.length).toBeGreaterThan(10);
  expect(headers.find((h) => h.key === "ts")?.ariaSort).toBe("none");
  // 不可排序列不写 aria-sort。
  expect(headers.find((h) => h.key === "ip")?.ariaSort).toBeNull();

  await page.getByRole("button", { name: "按 Date and time 排序" }).click();
  await expect
    .poll(async () => (await tableHeaderState(page, "click-table")).find((h) => h.key === "ts")?.ariaSort)
    .toBe("ascending");
  await page.getByRole("button", { name: "按 Date and time 排序" }).click();
  await expect
    .poll(async () => (await tableHeaderState(page, "click-table")).find((h) => h.key === "ts")?.ariaSort)
    .toBe("descending");

  await page.goto("/reports/conversions");
  const conversionTable = page.getByTestId("conversion-table");
  await expect(conversionTable.locator("thead th").first()).toBeVisible();
  await expect
    .poll(async () => (await tableHeaderState(page, "conversion-table")).every((h) => h.scope === "col"))
    .toBe(true);
  expect((await tableHeaderState(page, "conversion-table")).find((h) => h.key === "revenue")?.ariaSort).toBe("none");
  await page.getByRole("button", { name: "按 Revenue 排序" }).click();
  await expect
    .poll(async () => (await tableHeaderState(page, "conversion-table")).find((h) => h.key === "revenue")?.ariaSort)
    .toBe("ascending");
});

for (const kind of ["clicks", "conversions"] as const) {
  const tableId = kind === "clicks" ? "click-table" : "conversion-table";
  const orderKey = `reportgrid.${tableId}.order.v2`;

  test(`${kind}: entity column moved first has no nested interactive elements; row keyboard and link work`, async ({
    page,
  }) => {
    await page.addInitScript(
      ([key]) => {
        localStorage.setItem(key!, JSON.stringify(["campaignId"]));
      },
      [orderKey],
    );
    await mockLogApis(page);
    await page.goto(`/reports/${kind}`);
    const table = page.getByTestId(tableId);
    const firstRow = table.locator("tbody tr").first();
    const firstCell = firstRow.locator("td").first();
    await expect(firstCell.locator('a[data-entity-ref="campaigns"]')).toBeVisible();
    // 单一交互入口：实体链接本身；不再出现 detail <button> 包 <a>。
    await expect(firstCell.locator("button")).toHaveCount(0);
    await expect(table.locator("button a, button button, a button, td a button")).toHaveCount(0);

    const violations = (await new AxeBuilder({ page }).include(`[data-testid="${tableId}"]`).analyze()).violations;
    expect(violations.filter((v) => v.id === "nested-interactive")).toEqual([]);

    // 行点击仍可打开详情；关闭后焦点回到行。
    await firstRow.locator("td").last().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // 键盘：聚焦行 → Enter 打开详情；Esc 关闭后焦点回到行。
    await firstRow.focus();
    await expect(firstRow).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(firstRow).toBeFocused();

    // 实体链接保留自身导航语义（stopPropagation 不触发详情）。
    await firstCell.locator('a[data-entity-ref="campaigns"]').click();
    await expect(page).toHaveURL(/\/campaigns\/campaign-a$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}
