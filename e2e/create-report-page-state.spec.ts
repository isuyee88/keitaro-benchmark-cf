import { expect, test, type Page } from "@playwright/test";

import { mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page);
});

// #141 C01/C04（E 模块）：Create Report 页码随查询签名收敛（后退/前进/刷新/直达），
// 筛选 Apply 只更新生效筛选、保留草稿分组/日期，随后一次 Create 提交草稿+筛选。

function groupRows(dim: string, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    values: [dim === "sourceId" ? `Source ${i + 1}` : "Campaign One"],
    clicks: 10 + i,
    bots: 1,
    uniques: 5 + i,
    conversions: 1,
    cost: 0.2,
    revenue: 8,
    payout: 2,
    profit: 7.8,
    cr: 0.04,
    epc: 0.16,
    roi: 39,
  }));
}

async function mockCreateReport(page: Page) {
  await mockEntityApi(page);
  await mockBrandingApi(page);
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
  const groupRequests: URL[] = [];
  await page.route("**/api/report/group**", (route) => {
    const url = new URL(route.request().url());
    groupRequests.push(url);
    const dims = url.searchParams.get("dims") ?? "";
    const isSource = dims.includes("sourceId");
    const isCampaign = dims.includes("campaignId");
    const count = isSource ? 26 : isCampaign ? 1 : 0;
    return route.fulfill({
      json: {
        ok: true,
        dims: dims.split(",").filter(Boolean),
        since: url.searchParams.get("since_iso") ?? "",
        metrics: true,
        rows: groupRows(isSource ? "sourceId" : "campaignId", count),
        has_more: false,
        labels: {},
      },
    });
  });
  return { groupRequests };
}

test("#141/C01：后退/前进/刷新页码随查询签名收敛（26 行 Source 第 2 页 ↔ 1 行 Campaign 首屏）", async ({ page }) => {
  const { groupRequests } = await mockCreateReport(page);
  await page.goto("/reports/create?dims=campaignId");
  await expect(page.getByTestId("report-table")).toContainText("Campaign One");
  const pager = page.locator('[data-mantine-pager="offset"]');
  await expect(pager).toContainText("1 - 1 of 1");

  await page.getByLabel("Grouping 1").selectOption("sourceId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("dims")).toBe("sourceId");
  await expect(pager).toContainText("1 - 25 of 26");
  await pager.getByRole("button", { name: "2", exact: true }).click();
  await expect(pager).toContainText("26 - 26 of 26");

  // 后退：URL 恢复 dims=campaignId，页面回到 1 行首屏（旧缺陷显示 26 - 1 of 1 / No data）
  await page.goBack();
  await expect(pager).toContainText("1 - 1 of 1");
  await expect(page.getByTestId("report-table")).toContainText("Campaign One");

  // 前进：恢复 sourceId 26 行查询，页码回首页；同查询合法第 2 页仍可用
  await page.goForward();
  await expect(pager).toContainText("1 - 25 of 26");
  await expect(page.getByTestId("report-table")).toContainText("Source 1");
  await pager.getByRole("button", { name: "2", exact: true }).click();
  await expect(pager).toContainText("26 - 26 of 26");

  // 刷新后保持查询并回首页，等待真实新请求（不硬编码请求次数）
  await page.reload();
  await expect(pager).toContainText("1 - 25 of 26");
  await expect.poll(() => groupRequests.at(-1)?.searchParams.get("dims")).toBe("sourceId");
});

test("#141/C01：0 行 → 明确空态，不再出现伪范围", async ({ page }) => {
  await mockCreateReport(page);
  await page.goto("/reports/create?dims=country");
  await expect(page.getByTestId("report-table")).toContainText("No data");
  const pager = page.locator('[data-mantine-pager="offset"]');
  await expect(pager).not.toContainText("of");
});

test("#141/E12：等价筛选键序的 URL 历史后退保留页码（同查询不被重置）", async ({ page }) => {
  const { groupRequests } = await mockCreateReport(page);
  // 两个 URL 语义相同（仅 filter_* 参数顺序不同）：后退必须视为同一查询，保持第 2 页且不发新请求。
  const original = "/reports/create?dims=sourceId&filter_country=US&filter_browser=Safari";
  const reordered = "/reports/create?dims=sourceId&filter_browser=Safari&filter_country=US";
  await page.goto(original);
  const pager = page.locator('[data-mantine-pager="offset"]');
  await expect(pager).toContainText("1 - 25 of 26");

  await page.evaluate((url) => {
    history.pushState({ ...history.state, idx: (history.state?.idx ?? 0) + 1 }, "", url);
    window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  }, reordered);
  await pager.getByRole("button", { name: "2", exact: true }).click();
  await expect(pager).toContainText("26 - 26 of 26");

  const before = groupRequests.length;
  await page.goBack();
  await expect(pager).toContainText("26 - 26 of 26");
  expect(groupRequests).toHaveLength(before);
});

test("#141/C04：Apply 只更新筛选，保留分组/日期草稿；随后一次 Create 提交草稿+筛选", async ({ page }) => {
  const { groupRequests } = await mockCreateReport(page);
  await page.goto("/reports/create?dims=sourceId&range=7d");
  const pager = page.locator('[data-mantine-pager="offset"]');
  await expect(pager).toContainText("1 - 25 of 26");

  // 草稿：分组改 campaignId、日期改 Last 14 days（均不 Create/不提交）
  await page.getByLabel("Grouping 1").selectOption("campaignId");
  await page.getByRole("button", { name: "Calendar" }).click();
  await page.getByRole("dialog", { name: "Calendar" }).getByRole("button", { name: "Last 14 days" }).click();

  // Cancel：无新请求、URL 无 filter
  const beforeCancel = groupRequests.length;
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "Filters" });
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("browser");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("Safari");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(groupRequests).toHaveLength(beforeCancel);
  expect(new URL(page.url()).searchParams.get("filter_browser")).toBeNull();

  // Apply：只写 filter_browser，URL 保持 applied dims=sourceId 与日期键 range=7d（不提交草稿分组/日期）
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Filters" });
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("browser");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("Safari");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => groupRequests.at(-1)?.searchParams.get("filter_browser")).toBe("Safari");
  expect(groupRequests.at(-1)!.searchParams.get("dims")).toBe("sourceId");
  const url = new URL(page.url());
  expect(url.searchParams.get("dims")).toBe("sourceId");
  expect(url.searchParams.get("range")).toBe("7d");
  expect(url.searchParams.get("filter_browser")).toBe("Safari");

  // 草稿仍在：分组控件仍是 campaignId、日期仍是 Last 14 days（未提交）
  await expect(page.getByLabel("Grouping 1")).toHaveValue("campaignId");
  await expect(page.getByRole("button", { name: "Calendar" })).toContainText("Last 14 days");

  // 一次 Create 提交草稿分组+日期+筛选，且真实请求以新 dims 发出
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => groupRequests.at(-1)?.searchParams.get("dims")).toBe("campaignId");
  await expect.poll(() => groupRequests.at(-1)?.searchParams.get("filter_browser")).toBe("Safari");
  const applied = new URL(page.url());
  expect(applied.searchParams.get("dims")).toBe("campaignId");
  expect(applied.searchParams.get("range")).toBe("14d");
  expect(applied.searchParams.get("filter_browser")).toBe("Safari");
});

test("#492：首屏自动运行上次配置（重登/新会话后创建页直接出数）", async ({ page }) => {
  const { groupRequests } = await mockCreateReport(page);
  // 模拟上次 Create 的记忆（dims=campaignId, range=3d）。
  await page.addInitScript(() =>
    localStorage.setItem(
      "create-report.last-config.v1",
      JSON.stringify({ dims: ["campaignId"], filters: {}, range: "3d", since: null, until: null }),
    ),
  );
  await page.goto("/reports/create");
  // 自动运行：真实请求发出、表格出数、一次性提示可见；URL 保持空白（后退语义不变）。
  await expect.poll(() => groupRequests.at(-1)?.searchParams.get("dims")).toBe("campaignId");
  await expect(page.getByTestId("report-table")).toContainText("Campaign One");
  await expect(page.getByText("Restored your last report configuration.")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("dims")).toBeNull();
});
