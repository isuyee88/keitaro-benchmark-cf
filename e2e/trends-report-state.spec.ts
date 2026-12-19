import { expect, test, type Locator, type Page } from "@playwright/test";

import { mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page);
});

// #498/#141/C01（E 模块）：Trends 同屏口径（图例/表头/tooltip 各自断言）+ 成本精度
// （表格与 tooltip 4 位、CSV 保留原 2 位）+ 查询签名变化回首页 + 后退恢复。
// API fixture 以请求携带的 since_iso/until_iso 时窗判定行数（不是 UI 的 range 键）。

const DAY_MS = 86_400_000;
const COST_CASES = [
  { bucket: "2026-11-01 00:00:00", cost: 0 },
  { bucket: "2026-11-02 00:00:00", cost: 0.0042 },
  { bucket: "2026-11-03 00:00:00", cost: -0.0042 },
  { bucket: "2026-11-04 00:00:00", cost: 123.45 },
];

function row(bucket: string, cost: number) {
  return { bucket, clicks: 10, uniques: 5, conversions: 1, revenue: 2.5, cost, profit: 1, roi: 10, cr: 0.1 };
}

function rowsForSpan(spanDays: number) {
  if (spanDays > 8) {
    return Array.from({ length: 60 }, (_, i) =>
      row(`2026-11-${String(i + 1).padStart(2, "0")} 00:00:00`, i === 0 ? 0.0042 : 0),
    );
  }
  return COST_CASES.map((c) => row(c.bucket, c.cost));
}

async function mockTrends(page: Page) {
  await mockEntityApi(page);
  await mockBrandingApi(page);
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
  const requests: string[] = [];
  await page.route("**/api/report/over**", (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has("bucket")) return route.fulfill({ json: { ok: true, rows: [] } });
    requests.push(url.search);
    const since = Date.parse(url.searchParams.get("since_iso") ?? "");
    const until = Date.parse(url.searchParams.get("until_iso") ?? "");
    const spanDays = Number.isFinite(since) && Number.isFinite(until) && until > since ? (until - since) / DAY_MS : 30;
    return route.fulfill({
      json: {
        ok: true,
        bucket: url.searchParams.get("bucket"),
        since: url.searchParams.get("since_iso") ?? "",
        rows: rowsForSpan(spanDays),
      },
    });
  });
  return { requests };
}

/** 以横轴桶位计算位置，在图形网格内触发 tooltip。 */
async function hoverBucket(page: Page, index: number): Promise<Locator> {
  const chart = page.getByTestId("dashboard-chart");
  const curve = chart.locator(".tc-chart-line").first();
  await expect(curve).toBeVisible();
  await chart.scrollIntoViewIfNeeded();
  const position = await curve.evaluate((element, index) => {
    const path = element as SVGPathElement;
    const first = path.getPointAtLength(0);
    const last = path.getPointAtLength(path.getTotalLength());
    const matrix = path.getScreenCTM();
    if (!matrix) throw new Error("Chart curve has no screen coordinates");
    // 自定义日期窗口有 7 个日桶，前 4 个日桶含 fixture 数据。
    const screen = new DOMPoint(first.x + ((last.x - first.x) * index) / 6, first.y).matrixTransform(matrix);
    const plot = path.closest("svg")!.getBoundingClientRect();
    return { x: screen.x + 2, y: plot.top + plot.height / 2 };
  }, index);
  await page.mouse.move(position.x, position.y);
  const tooltip = chart.locator(".tc-chart-tooltip");
  await expect(tooltip).toBeVisible();
  return tooltip;
}

test("#498：Trends 图例/表头/tooltip 同一 all 口径；Cost 表格 4 位、CSV 保留 2 位", async ({ page }) => {
  await mockTrends(page);
  await page.goto("/reports/trends?range=custom&since=2026-11-01T00:00:00.000Z&until=2026-11-08T00:00:00.000Z");
  const pager = page.locator('[data-mantine-pager="offset"]');
  await expect(pager).toContainText("1 - 4 of 4");

  // 图例口径：Trends 为 all（无任何 (confirmed) 后缀），Revenue/Profit-Loss (all)/ROI (all) 可见
  await expect(page.getByText("(confirmed)")).toHaveCount(0);
  const legend = page.getByTestId("dashboard-chart").locator(".tc-chart-legend");
  await expect(legend.getByText("Profit/Loss (all)", { exact: true })).toBeVisible();
  await expect(legend.getByText("ROI (all)", { exact: true })).toBeVisible();
  await expect(legend.getByText("Revenue", { exact: true })).toBeVisible();

  // 表头口径：Profit/Loss (all) 等出现在趋势表头
  const table = page.getByTestId("trends-table");
  await expect(table.locator("thead")).toContainText("Profit/Loss (all)");
  await expect(table.locator("thead")).toContainText("Cost");

  // 表格 4 位：0 / 0.0042 / -0.0042 / 123.45 逐行断言（避免命中列选择器等隐藏副本）
  const rows = table.locator("tbody tr");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("$0.0000");
  await expect(rows.nth(1)).toContainText("$0.0042");
  await expect(rows.nth(2)).toContainText("$-0.0042");
  await expect(rows.nth(3)).toContainText("$123.4500");

  // 四个实际 tooltip 与表格同 4 位
  const expectedTooltip = ["$0.0000", "$0.0042", "$-0.0042", "$123.4500"];
  for (let i = 0; i < 4; i++) {
    const tooltip = await hoverBucket(page, i);
    const cost = tooltip.locator(".tc-chart-tooltip-item").filter({ hasText: "Cost" });
    await expect(cost).toContainText(expectedTooltip[i]);
    // tooltip 口径同样无 confirmed 后缀（Revenue 项存在且名称不带 confirmed）
    await expect(tooltip).not.toContainText("(confirmed)");
  }

  // CSV 保留原 2 位（A07 保留导出）：按表头定位 Cost 列，逐值解析
  const [download] = await Promise.all([page.waitForEvent("download"), pager.getByTestId("export").click()]);
  const stream = await download.createReadStream();
  let csv = "";
  for await (const chunk of stream) csv += chunk.toString();
  const lines = csv.split(/\r?\n/).filter(Boolean);
  const header = lines[0].split(",");
  const costIndex = header.indexOf("Cost");
  expect(costIndex).toBeGreaterThan(-1);
  const costCells = lines.slice(1).map((line) => line.split(",")[costIndex]);
  // #720/#1537：CSV 导出保留原始数值精度（4 位/2 位格式只用于同屏显示）；负值按 CSV 公式注入防护加前导单引号。
  expect(costCells).toEqual(["0", "0.0042", "'-0.0042", "123.45"]);
  // #1537 F-DASH-04：Profit/ROI 等曾渲染 JSX 的列导出为可读文本，绝不出现 [object Object]。
  expect(header).toContain("Profit/Loss (all)");
  expect(header).toContain("ROI (all)");
  expect(csv).not.toContain("[object Object]");
});

test("#141/C01 Trends：日期变更回首页，后退恢复原查询首页，等价 URL 规范化不丢页", async ({ page }) => {
  await mockTrends(page);
  await page.goto("/reports/trends");

  const pager = page.locator('[data-mantine-pager="offset"]');
  await expect(pager).toContainText("1 - 25 of 60");
  await pager.getByRole("button", { name: "2", exact: true }).click();
  await expect(pager).toContainText("26 - 50 of 60");

  // 日期改为 Last 7 days（新查询签名 → 回首页；请求窗口变 7 天 → 4 行）
  await page.getByRole("button", { name: /^(?:Date range|Time Range|Time range|时间范围)/ }).click();
  await page
    .getByRole("dialog", { name: /^(?:Date range|Time Range|Time range|时间范围)/ })
    .getByRole("button", { name: "Last 7 days" })
    .click();
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("7d");
  await expect(pager).toContainText("1 - 4 of 4");

  // 后退：URL 回 30d 默认 → 60 行且从首页开始（不再沿用旧页偏移、不复活旧第 2 页）
  await page.goBack();
  await expect(pager).toContainText("1 - 25 of 60");

  // 等价 URL 正控：重新加载同 URL 等价跳转（此处后退后仅做规范化 replace，签名不变）→ 第 2 页保持。
  // （页面整页 goto 会重挂载组件，属全新会话，不作为等价 URL 场景。）
  await pager.getByRole("button", { name: "2", exact: true }).click();
  await expect(pager).toContainText("26 - 50 of 60");
});

test("#141/E13；等价筛选键序 URL 规范化（Trends）不重置已翻页码、不发新请求", async ({ page }) => {
  const { requests } = await mockTrends(page);
  const canonical = "/reports/trends?since=2026-07-01&until=2026-10-31&filter_country=US&filter_browser=Safari";
  await page.goto(canonical);
  const pager = page.locator('[data-mantine-pager="offset"]');
  await expect(pager).toContainText("1 - 25 of 60");
  await pager.getByRole("button", { name: "2", exact: true }).click();
  await expect(pager).toContainText("26 - 50 of 60");

  // router 收到相同过滤值但不同键序（browser→country），随后 canonical 规范化回原序
  const settled = new URL(page.url());
  const incoming = new URL(settled.href);
  incoming.searchParams.delete("filter_country");
  incoming.searchParams.delete("filter_browser");
  incoming.searchParams.append("filter_browser", "Safari");
  incoming.searchParams.append("filter_country", "US");
  const beforeRequests = requests.length;
  await page.evaluate((url) => {
    history.pushState({ ...history.state, idx: (history.state?.idx ?? 0) + 1 }, "", url);
    window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  }, incoming.href);
  // canonical 规范化后 URL 回到 country&browser 原序
  await expect
    .poll(() => new URL(page.url()).searchParams.toString(), { timeout: 4000 })
    .toContain("filter_country=US&filter_browser=Safari");
  // 等价查询：请求数不变，页码保持第 2 页（旧缺陷掉回 1 - 25 of 60）
  expect(requests).toHaveLength(beforeRequests);
  await expect(pager).toContainText("26 - 50 of 60");
});

test("F-DASH-19：快捷筛选远程 Campaign 失败时显式报错并可重试，保留已选值", async ({ page }) => {
  await mockTrends(page);
  let failCampaigns = true;
  await page.route("**/api/admin/campaigns**", (route) => {
    const url = new URL(route.request().url());
    const itemMatch = /\/api\/admin\/campaigns\/([^/]+)$/.exec(url.pathname);
    if (failCampaigns) return route.fulfill({ status: 503, json: { ok: false, error: "campaign catalog down" } });
    if (itemMatch) {
      const id = decodeURIComponent(itemMatch[1]);
      return route.fulfill({ json: { ok: true, row: { id, name: "Campaign A" } } });
    }
    return route.fulfill({ json: { ok: true, rows: [{ id: "22", name: "Campaign A" }], total: 1 } });
  });

  await page.goto("/reports/trends?filter_campaignId=22");
  const quickError = page.getByTestId("trends-quick-campaign-error");
  await expect(quickError.getByRole("alert")).toBeVisible();
  await expect(quickError).toContainText("Unable to load the list");
  // 上游原始错误文本不直出；已选 Campaign 不因远程解析失败而丢失（回退显示 ID）。
  await expect(page.getByText("campaign catalog down")).toHaveCount(0);
  await expect(page.getByTestId("trends-quick-campaign")).toHaveValue("22");

  failCampaigns = false;
  await quickError.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(quickError).toHaveCount(0);
  await expect(page.getByTestId("trends-quick-campaign")).toHaveValue("Campaign A");
  expect(new URL(page.url()).searchParams.get("filter_campaignId")).toBe("22");
});

test("F-DASH-22：键盘调列宽先冻结全部列实际宽度，其他列不再跳到 120px", async ({ page }) => {
  await mockTrends(page);
  await page.goto("/reports/trends?range=7d");
  const table = page.getByTestId("trends-table");
  await expect(table.locator("tbody tr").first()).toBeVisible();
  const measure = () =>
    table.evaluate((el) => Array.from(el.querySelectorAll("thead th")).map((th) => th.getBoundingClientRect().width));
  const before = await measure();
  expect(before.length).toBeGreaterThan(3);
  // 连续列宽不应都已经是 120（否则无法证明冻结了真实宽度）。
  expect(before.slice(1).some((width) => Math.abs(width - 120) > 8)).toBe(true);

  const handle = table.getByTestId("col-resize-day");
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Math.round((await measure())[0])).toBe(Math.round(before[0]) + 16);
  const after = await measure();
  for (let i = 1; i < before.length; i += 1) {
    expect(Math.abs(Math.round(after[i]) - Math.round(before[i])), `column ${i} width`).toBeLessThanOrEqual(1);
  }
  // aria-valuenow/valuetext 与实际渲染宽度一致（误差 ≤1px）。
  await expect(handle).toHaveAttribute("aria-valuenow", String(Math.round(after[0])));
  await expect(handle).toHaveAttribute("aria-valuetext", `${Math.round(after[0])}px`);
});

// #1545 残余：Trends 快捷筛选 Select 走共享 StackedSelect（Portal + --z-dropdown token；Esc 只关下拉）。
test("#1545 Trends 快捷筛选 Select：portal + --z-dropdown token，Esc 只关下拉", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockTrends(page);
  await page.goto("/reports/trends?range=7d");
  await expect(page.getByTestId("trends-table")).toBeVisible();
  const trigger = page.getByTestId("trends-quick-country");
  await trigger.click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await expect(listbox.getByRole("option", { name: "US", exact: true })).toBeVisible();
  // Portal：选项列表在 #root 之外，避免被工具栏/overflow 容器裁剪。
  await expect.poll(() => listbox.evaluate((el) => !document.getElementById("root")?.contains(el))).toBe(true);
  // 语义 token：页面级 dropdown 使用 --z-dropdown（200）。
  const zIndex = await listbox.evaluate((el) => {
    let node: HTMLElement | null = el as HTMLElement;
    while (node) {
      const value = Number(getComputedStyle(node).zIndex);
      if (Number.isFinite(value) && value > 0) return value;
      node = node.parentElement;
    }
    return 0;
  });
  expect(zIndex).toBe(200);
  // Esc 只收起下拉：Trends 页面与表格保持原样。
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(page.getByTestId("trends-table")).toBeVisible();
  await expect(page).toHaveURL(/\/reports\/trends\?range=7d/);
});
