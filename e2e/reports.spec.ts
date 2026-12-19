import { test, expect, type Page } from "@playwright/test";

import { mockBrandingApi, mockEntityApi, mockSettingsApi, seedLocale } from "./helpers";

// M6.2 报表线 UI：参考 Keitaro 的 Dashboard / Trends / Create report 布局与指标口径。
// 用路由拦截喂固定 fixture，断言确定性渲染与空/错三态；后端加权口径由单测覆盖。

const FIXTURES: Record<string, Array<Record<string, unknown>>> = {
  campaignId: [
    { campaignId: "camp-a", clicks: 120, uniques: 80, conversions: 4, cost: 0.3, revenue: 10, profit: 9.7, roi: 32.33 },
    {
      campaignId: "camp-b",
      clicks: 40,
      uniques: 30,
      conversions: 1,
      cost: 0.123,
      revenue: 2.5,
      profit: 2.377,
      roi: 19.33,
    },
  ],
  landingId: [{ landingId: "lp-a", clicks: 90, uniques: 60, conversions: 3 }],
  offerId: [
    { offerId: "offer-x", clicks: 50, uniques: 20, conversions: 2, revenue: 8 },
    { offerId: "offer-y", clicks: 10, uniques: 8, conversions: 0 },
  ],
  sourceId: [{ sourceId: "src-a", clicks: 70, uniques: 50, conversions: 3 }],
  country: [
    { country: "US", clicks: 70, uniques: 40 },
    { country: "JP", clicks: 30, uniques: 20 },
  ],
};

const TIME_SERIES = [
  {
    bucket: "2026-11-01 00:00:00",
    clicks: 60,
    uniques: 40,
    conversions: 1,
    revenue: 2,
    payout: 0.75,
    cost: 0.1,
    profit: 1.9,
    roi: 19,
  },
  {
    bucket: "2026-11-02 00:00:00",
    clicks: 100,
    uniques: 70,
    conversions: 4,
    revenue: 10.5,
    cost: 0.323,
    profit: 10.177,
    roi: 31.5,
  },
];

const GROUPED = [
  {
    values: ["offer-x"],
    clicks: 50,
    bots: 7,
    uniques: 20,
    conversions: 2,
    cost: 0.2,
    revenue: 8,
    payout: 2,
    profit: 7.8,
    cr: 0.04,
    epc: 0.16,
    roi: 39,
  },
  {
    values: ["offer-y"],
    clicks: 10,
    bots: 2,
    uniques: 8,
    conversions: 0,
    cost: 0,
    revenue: 0,
    payout: 0,
    profit: 0,
    cr: 0,
    epc: 0,
    roi: 0,
  },
];

const SUMMARY = {
  ok: true,
  since: "",
  clicks: 160,
  uniques: 110,
  conversions: 5,
  rejected: 1,
  cost: 0.423,
  revenue: 12.5,
  payout: 3,
  profit: 12.077,
  roi: 0.2855,
  conversionRate: 0.0313,
};

async function mockReport(page: Page) {
  await seedLocale(page);
  await mockEntityApi(page);
  await mockBrandingApi(page);
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  // 自定义指标投影默认空列表（个别用例自行覆盖）；不打真实 Worker，保证确定性。
  await page.route("**/api/runtime/custom-metrics**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, items: [] }) }),
  );
  await page.route("**/api/stats/summary**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SUMMARY) }),
  );
  await page.route("**/api/admin/clicks**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, since: "", limit: 10, rows: [], next_before: null }),
    }),
  );
  await page.route("**/api/report/group**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        dims: ["offerId"],
        since: "",
        metrics: true,
        filters: {},
        rows: GROUPED,
      }),
    }),
  );
  await page.route("**/api/report/over**", (route) => {
    const url = new URL(route.request().url());
    const bucket = url.searchParams.get("bucket");
    if (bucket) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          bucket,
          since: url.searchParams.get("since_iso") ?? "",
          rows: TIME_SERIES,
        }),
      });
    }
    const dim = url.searchParams.get("dim") ?? "campaignId";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        dim,
        since: url.searchParams.get("since_iso") ?? "",
        rows: FIXTURES[dim] ?? FIXTURES.campaignId,
      }),
    });
  });
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  return errors;
}

test("Trends column selector exposes payout without changing default columns", async ({ page }) => {
  await mockReport(page);
  await page.goto("/reports/trends");
  const table = page.getByTestId("trends-table");
  await expect(table.getByRole("columnheader", { name: /^Payout/ })).toHaveCount(0);
  await page.getByTestId("column-picker").click();
  await page.getByTestId("col-toggle-payout").check();
  await expect(table.locator('thead th[data-col-key="payout"]')).toBeVisible();
  await expect(table.locator("tbody tr").first()).toContainText("$0.75");
  await page.reload();
  await expect(table.locator('thead th[data-col-key="payout"]')).toBeVisible();
  await page.getByTestId("column-picker").click();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(table.getByRole("columnheader", { name: /^Payout/ })).toHaveCount(0);
});

test("Create report selector exposes bot and payout values including totals", async ({ page }) => {
  await mockReport(page);
  await seedLocale(page);
  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByTestId("column-picker").click();
  await page.getByRole("checkbox", { name: "Bots", exact: true }).check();
  await page.getByTestId("col-toggle-payout").check();
  const table = page.getByTestId("report-table");
  await expect(table.getByRole("columnheader", { name: /^Bots/ })).toBeVisible();
  await expect(table.locator('thead th[data-col-key="payout"]')).toBeVisible();
  await expect(table.locator("tbody tr").first()).toContainText("$2.00");
  const botIndex = await table
    .locator("thead th")
    .evaluateAll((headers) => headers.findIndex((header) => header.getAttribute("aria-label") === "Bots"));
  expect(botIndex).toBeGreaterThanOrEqual(0);
  await expect(table.getByTestId("report-totals").locator("td").nth(botIndex)).toHaveText("9");
  await expect(table.getByTestId("report-totals")).toContainText("$2.00");
  await page.reload();
  await page.getByTestId("column-picker").click();
  await expect(page.getByRole("checkbox", { name: "Bots", exact: true })).toBeChecked();
  await expect(page.getByTestId("col-toggle-payout")).toBeChecked();
});

test("Dashboard renders 7 KPI blocks, chart, 4 dimension panels and Recent Clicks", async ({ page }) => {
  const errors = collectErrors(page);
  await mockReport(page);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();

  // 7 个纯色 KPI 块：标签/颜色/顺序对齐参考基线。
  await expect(page.getByTestId("dashboard-kpis").locator("article")).toHaveCount(7);
  await expect(page.getByTestId("kpi-clicks")).toContainText("160");
  await expect(page.getByTestId("kpi-uniques")).toContainText("110");
  await expect(page.getByTestId("kpi-conversions")).toContainText("5");
  await expect(page.getByTestId("kpi-cost")).toContainText("$0.4230");
  await expect(page.getByTestId("kpi-revenue")).toContainText("$12.50");
  await expect(page.getByTestId("kpi-profit")).toContainText("$12.08");
  await expect(page.getByTestId("kpi-roi")).toContainText("28.55%");

  // #718 V-02：卡片本体改用语义令牌 --tc-surface（不再逐 tile 填充主题色）；
  // 顶部 3px 色条仍按 chart-palette 的 light 7 序列标识各 KPI（顺序与 Keitaro 基线一致）。
  const { surface, backgrounds, accents } = await page
    .getByTestId("dashboard-kpis")
    .locator("article")
    .evaluateAll((els) => {
      const probe = document.createElement("div");
      probe.style.backgroundColor = "var(--tc-surface)";
      document.body.appendChild(probe);
      const surface = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return {
        surface,
        backgrounds: els.map((el) => getComputedStyle(el).backgroundColor),
        accents: els.map((el) => getComputedStyle(el.firstElementChild as Element).backgroundColor),
      };
    });
  expect(backgrounds).toEqual(Array(7).fill(surface));
  expect(accents).toEqual([
    "rgb(65, 125, 220)",
    "rgb(139, 83, 229)",
    "rgb(226, 75, 113)",
    "rgb(229, 190, 0)",
    "rgb(222, 97, 0)",
    "rgb(14, 176, 168)",
    "rgb(34, 164, 212)",
  ]);

  // 7 序列图 + 4 个维度面板（Campaign / Landing page / Offer / Source）。
  await expect(page.getByTestId("dashboard-chart")).toBeVisible();
  await expect(page.getByTestId("dashboard-chart")).toContainText("Profit/Loss (confirmed)");
  for (const [dim, title] of [
    ["campaignId", "Campaign"],
    ["landingId", "Landing page"],
    ["offerId", "Offer"],
    ["sourceId", "Source"],
  ] as const) {
    await expect(
      page.getByTestId(`panel-${dim}`).getByRole("columnheader", { name: title, exact: true }),
    ).toBeVisible();
  }
  await expect(page.getByRole("cell", { name: "camp-a", exact: true })).toBeVisible();
  await expect(page.getByTestId("recent-clicks")).toBeVisible();

  expect(errors).toEqual([]);
});

test("#64 ReportGrid 列宽拖拽生效（与 ObjectList 同交互口径）", async ({ page }) => {
  await mockReport(page);

  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("cell", { name: "offer-x", exact: true })).toBeVisible();

  // Clicks 列 +80px：宽度随 grid 状态（消费方未传 onWidthsChange，同会话保持即可）。
  const table = page.getByTestId("report-table");
  const th = table.getByRole("columnheader", { name: "Clicks", exact: true });
  const before = Math.round((await th.boundingBox())!.width);
  const hb = (await page.getByTestId("col-resize-clicks").boundingBox())!;
  await page.mouse.move(hb.x + 3, hb.y + 8);
  await page.mouse.down();
  await page.mouse.move(hb.x + 83, hb.y + 8, { steps: 6 });
  await page.mouse.up();
  const widened = Math.round((await th.boundingBox())!.width);
  expect(widened).toBeGreaterThanOrEqual(before + 70);
  expect(widened).toBeLessThanOrEqual(before + 90);

  // 同会话再断言一次（拖拽后 colgroup 生效，状态保持；不做 reload 断言——宽度不落 localStorage）。
  await expect.poll(async () => Math.round((await th.boundingBox())!.width)).toBeGreaterThanOrEqual(before + 70);
});

test("#554 ReportGrid keeps its header and first column sticky", async ({ page }) => {
  await mockReport(page);
  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("cell", { name: "offer-x", exact: true })).toBeVisible();

  const table = page.getByTestId("report-table");
  await expect(table.locator("thead th").first()).toHaveCSS("position", "sticky");
  await expect(table.locator("thead th").first()).toHaveCSS("top", "0px");
  await expect(table.locator("tbody tr td").first()).toHaveCSS("position", "sticky");
  await expect(table.locator("tbody tr td").first()).toHaveCSS("left", "0px");
});

test("#554 ReportGrid header stays visible while the grid scrolls", async ({ page }) => {
  await mockReport(page);
  const rows = Array.from({ length: 60 }, (_, index) => ({
    values: [`offer-${String(index).padStart(3, "0")}`],
    clicks: 10,
    bots: 1,
    uniques: 5,
    conversions: 0,
    cost: 0,
    revenue: 0,
    payout: 0,
    profit: 0,
    cr: 0,
    epc: 0,
    roi: 0,
  }));
  await page.route("**/api/report/group**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        dims: ["offerId"],
        since: "",
        metrics: true,
        filters: {},
        limit: 2000,
        offset: 0,
        has_more: false,
        rows,
      },
    }),
  );
  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("cell", { name: "offer-000", exact: true })).toBeVisible();

  const scroller = page.getByTestId("report-table");
  const header = scroller.locator("thead th").first();
  const before = (await header.boundingBox())!;
  await scroller.evaluate((node) => (node.scrollTop = 500));
  await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  const after = (await header.boundingBox())!;
  expect(Math.abs(after.y - before.y)).toBeLessThan(2);
});

test("#47/#53 range 入 URL：预设选择生效、刷新保持、非法值回退", async ({ page }) => {
  await mockReport(page);
  await page.goto("/");
  // #53：触发按钮 → 弹层预设按钮（DateRange 组件替代裸 select）。
  await page.getByRole("button", { name: "Date Range" }).click();
  await page.getByRole("button", { name: "This week" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("this_week");

  await page.getByRole("button", { name: "Date Range" }).click();
  await page.getByRole("button", { name: "Last 7 days" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("7d");

  await page.reload();
  await expect(page.getByRole("button", { name: "Date Range" })).toContainText("Last 7 days");
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("7d");

  // 非法值回退默认并被规范化掉。
  await page.goto("/?range=bogus");
  await expect(page.getByRole("button", { name: "Date Range" })).toContainText("Today");
  await expect.poll(() => new URL(page.url()).search).toBe("");

  // #120：custom 区间入 URL（since/until YYYY-MM-DD）——刷新/分享链接可还原。
  await page.goto("/");
  await page.getByRole("button", { name: "Date Range" }).click();
  const customDialog = page.getByRole("dialog", { name: "Date Range" });
  await customDialog.getByRole("button", { name: "2026-11-02" }).click();
  await customDialog.getByRole("button", { name: "2026-11-05" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("since")).toBe("2026-11-02");
  await expect.poll(() => new URL(page.url()).searchParams.get("until")).toBe("2026-11-05");

  await page.reload();
  await expect(page.getByRole("button", { name: "Date Range" })).toContainText("→"); // custom 显示 since → until
  await expect.poll(() => new URL(page.url()).searchParams.get("since")).toBe("2026-11-02");

  // 直接打开分享链接（只带 since/until，无 range）同样还原 custom。
  await page.goto("/?since=2026-11-01&until=2026-11-03");
  await expect(page.getByRole("button", { name: "Date Range" })).toContainText("→");

  // 非法 custom 参数回退默认并被规范化掉（对齐 #47 非法值语义）。
  await page.goto("/?since=bogus&until=2026-11-05");
  await expect(page.getByRole("button", { name: "Date Range" })).toContainText("Today");
  await expect.poll(() => new URL(page.url()).search).toBe("");
});

test("#53 DateRange 三路径：选预设 / 手选起止 / 取消", async ({ page }) => {
  await mockReport(page);

  // 路径 1：选预设 → 按钮显示预设 label + 弹层关闭。
  await page.goto("/");
  await page.getByRole("button", { name: "Date Range" }).click();
  await expect(page.getByRole("dialog", { name: "Date Range" })).toBeVisible();
  await page.getByRole("button", { name: "Yesterday" }).click();
  await expect(page.getByRole("dialog", { name: "Date Range" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Date Range" })).toContainText("Yesterday");

  // 路径 2：手选起止 → 按钮显示 since → until，custom 不写 range。
  await page.goto("/");
  await page.getByRole("button", { name: "Date Range" }).click();
  const dialog = page.getByRole("dialog", { name: "Date Range" });
  // 今天 = 本地 2026-11-06：选过去天 11-02（起点）/ 11-05（终点），未来天被禁选。
  await dialog.getByRole("button", { name: "2026-11-02" }).click(); // 起点
  await dialog.getByRole("button", { name: "2026-11-05" }).click(); // 终点
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Date Range" })).toContainText("→");
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBeNull();

  // 路径 3：取消 → 值不变、弹层关闭。
  await page.goto("/");
  await page.getByRole("button", { name: "Date Range" }).click();
  await page.getByRole("dialog", { name: "Date Range" }).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog", { name: "Date Range" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Date Range" })).toContainText("Today");
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBeNull();

  // #119 双向 toggle：弹层开启时再点触发按钮 → 应关闭（此前 mousedown 先 onClose、
  // click toggle 重开，弹层永远关不掉）。
  await page.getByRole("button", { name: "Date Range" }).click();
  await expect(page.getByRole("dialog", { name: "Date Range" })).toBeVisible();
  await page.getByRole("button", { name: "Date Range" }).click();
  await expect(page.getByRole("dialog", { name: "Date Range" })).toHaveCount(0);
  // 再点一次 → 重新打开（toggle 双向都要活着）。
  await page.getByRole("button", { name: "Date Range" }).click();
  await expect(page.getByRole("dialog", { name: "Date Range" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Date Range" })).toHaveCount(0);
});

test("#229 custom date-time range reaches Dashboard KPIs, chart, and recent clicks", async ({ page }) => {
  await mockReport(page);
  const requests: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) requests.push(url);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Date Range" }).click();
  const dialog = page.getByRole("dialog", { name: "Date Range" });
  await dialog.getByLabel("Custom start time").fill("2026-11-09T09:30");
  await dialog.getByLabel("Custom end time").fill("2026-11-09T10:30");
  await dialog.getByRole("button", { name: "Apply custom range" }).click();

  const since = "2026-11-09T01:30:00.000Z";
  const until = "2026-11-09T02:30:00.000Z";
  await expect.poll(() => new URL(page.url()).searchParams.get("since")).toBe(since);
  await expect.poll(() => new URL(page.url()).searchParams.get("until")).toBe(until);
  await expect
    .poll(() =>
      requests.some((url) => url.pathname === "/api/stats/summary" && url.searchParams.get("until_iso") === until),
    )
    .toBe(true);
  await expect
    .poll(() =>
      requests.some((url) => url.pathname === "/api/report/over" && url.searchParams.get("until_iso") === until),
    )
    .toBe(true);
  await expect
    .poll(() =>
      requests.some((url) => url.pathname === "/api/admin/clicks" && url.searchParams.get("until_iso") === until),
    )
    .toBe(true);

  await page.reload();
  await expect(page.getByRole("button", { name: "Date Range" })).toContainText("→");
  await expect.poll(() => new URL(page.url()).searchParams.get("since")).toBe(since);
});

test("#229 Trends keeps aggregation granularity separate from its custom time range", async ({ page }) => {
  await mockReport(page);
  const requests: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/report/over") requests.push(url);
  });
  await page.goto("/trends");
  await page.getByRole("button", { name: "Time range" }).click();
  const dialog = page.getByRole("dialog", { name: "Time range" });
  await dialog.getByLabel("Custom start time").fill("2026-11-09T09:30");
  await dialog.getByLabel("Custom end time").fill("2026-11-09T10:30");
  await dialog.getByRole("button", { name: "Apply custom range" }).click();
  await page.getByRole("button", { name: "Hours", exact: true }).click();

  await expect
    .poll(() =>
      requests.some(
        (url) =>
          url.searchParams.get("since_iso") === "2026-11-09T01:30:00.000Z" &&
          url.searchParams.get("bucket") === "hour" &&
          url.searchParams.get("until_iso") === "2026-11-09T02:30:00.000Z",
      ),
    )
    .toBe(true);
  await expect.poll(() => new URL(page.url()).searchParams.get("since")).toBe("2026-11-09T01:30:00.000Z");
});

test("Dashboard refetches comparison series when the selected window changes", async ({ page }) => {
  await mockReport(page);
  const requests: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/report/over" && url.searchParams.has("bucket")) requests.push(url);
  });
  await page.goto("/");
  await page.getByLabel("Compare Range").selectOption("custom");

  const selectRange = async (since: string, until: string) => {
    await page.getByRole("button", { name: "Date Range" }).click();
    const dialog = page.getByRole("dialog", { name: "Date Range" });
    await dialog.getByLabel("Custom start time").fill(since);
    await dialog.getByLabel("Custom end time").fill(until);
    await dialog.getByRole("button", { name: "Apply custom range" }).click();
  };

  await selectRange("2026-11-09T09:30", "2026-11-09T10:30");
  await expect
    .poll(() => requests.some((url) => url.searchParams.get("since_iso") === "2026-11-09T00:30:00.000Z"))
    .toBe(true);
  const before = requests.length;
  await selectRange("2026-11-09T09:31", "2026-11-09T10:32");
  await expect
    .poll(() =>
      requests.slice(before).map((url) => ({
        since: url.searchParams.get("since_iso"),
        until: url.searchParams.get("until_iso"),
      })),
    )
    .toContainEqual({ since: "2026-11-09T00:30:00.000Z", until: "2026-11-09T01:31:00.000Z" });
});

test("relative date presets send an exact bounded reporting window", async ({ page }) => {
  await mockReport(page);
  const requests: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/report/over" && url.searchParams.get("dim") === "campaignId") requests.push(url);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Date Range" }).click();
  const initialCount = requests.length;
  await page.getByRole("button", { name: "Last 7 days" }).click();
  await expect.poll(() => requests.slice(initialCount).some((url) => url.searchParams.has("until_iso"))).toBe(true);
  const request = requests.slice(initialCount).find((url) => url.searchParams.has("until_iso"))!;
  expect(Date.parse(request.searchParams.get("until_iso")!) - Date.parse(request.searchParams.get("since_iso")!)).toBe(
    7 * 24 * 60 * 60_000,
  );
});

test("#229 DateRange remains usable on a narrow viewport", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockReport(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Date Range" }).click();

  const dialog = page.getByRole("dialog", { name: "Date Range" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Custom start time")).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
});

test("#30 Settings currency drives report money formatting", async ({ page }) => {
  await mockReport(page);
  await seedLocale(page);
  await page.route("**/api/runtime/currency**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, currency: "EUR" }),
    }),
  );

  await page.goto("/");
  await expect(page.getByTestId("kpi-revenue")).toContainText("€12.50");
  await expect(page.getByTestId("kpi-cost")).toContainText("€0.4230");
});

test("Create report: grouping select, Create and grouped table", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockReport(page);
  await seedLocale(page);
  await page.route("**/api/report/group**", (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, dims: ["offerId"], since: "", metrics: true, rows: GROUPED }),
    });
  });

  await page.goto("/reports/create");
  await expect(page.getByRole("heading", { name: "Report", exact: true })).toBeVisible();
  await expect(page.getByText("Select grouping and press Create")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create", exact: true })).toBeDisabled();

  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();

  await expect(page.getByRole("cell", { name: "offer-x", exact: true })).toBeVisible();
  // 参考默认可见度量 4 列；其余经列设置开启。
  for (const label of ["Offer", "Clicks", "UC (campaign)", "Conv.", "ROI (confirmed)"]) {
    await expect(page.getByTestId("report-table").getByRole("columnheader", { name: label })).toBeVisible();
  }
  await expect(page.getByTestId("report-table").getByRole("columnheader", { name: "Revenue (confirmed)" })).toHaveCount(
    0,
  );

  await page.getByTestId("column-picker").click();
  await page.getByRole("checkbox", { name: "Revenue (confirmed)", exact: true }).check();
  await expect(
    page.getByTestId("report-table").getByRole("columnheader", { name: "Revenue (confirmed)" }),
  ).toBeVisible();

  const last = requests[requests.length - 1];
  expect(last.searchParams.get("dims")).toBe("offerId");
  expect(last.searchParams.get("metrics")).toBe("1");

  expect(errors).toEqual([]);
});

test("Create report: filter chips travel to the grouped API", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockReport(page);
  await seedLocale(page);
  await page.route("**/api/report/group**", (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, dims: ["offerId"], since: "", metrics: true, rows: GROUPED }),
    });
  });

  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Source", exact: true }).click();
  await page.getByLabel("Source — value", { exact: true }).fill("src-a");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await page.getByRole("button", { name: "Create", exact: true }).click();

  await expect(page.getByText("Filters: Source=src-a")).toBeVisible();
  await expect
    .poll(() =>
      requests.some(
        (url) => url.searchParams.get("dims") === "offerId" && url.searchParams.get("filter_sourceId") === "src-a",
      ),
    )
    .toBe(true);

  expect(errors).toEqual([]);
});

test("Create report: Filters can be edited before grouping and reach the grouped API", async ({ page }) => {
  const errors = collectErrors(page);
  await mockReport(page);
  await seedLocale(page);
  const requests: URL[] = [];
  await page.route("**/api/report/group**", (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, dims: ["offerId"], since: "", metrics: true, rows: GROUPED }),
    });
  });

  await page.goto("/reports/create");

  const filtersBtn = page.getByRole("button", { name: "Filters", exact: true });
  await expect(filtersBtn).toBeEnabled();
  await filtersBtn.click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  const field = dialog.getByLabel("Filter field 1", { exact: true });
  await expect(field.locator("option[value]:not([value=''])")).toHaveCount(10);
  for (const value of ["campaignId", "offerId", "landingId", "os", "browser"]) {
    await expect(field.locator(`option[value='${value}']`)).toHaveCount(1);
  }
  await field.selectOption("os");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("iOS");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  expect(requests).toHaveLength(0);
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("filter_os")).toBe("iOS");

  await filtersBtn.click();
  await dialog.getByRole("button", { name: "Reset filters", exact: true }).click();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("filter_os")).toBeNull();

  expect(errors).toEqual([]);
});

test("Trends Filters apply, cancel, reset, and persist across time segments", async ({ page }) => {
  await mockReport(page);
  const requests: URL[] = [];
  await page.route("**/api/report/over**", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        rows: url.searchParams.has("filter_browser") ? TIME_SERIES.slice(0, 1) : TIME_SERIES,
      }),
    });
  });
  await page.goto("/reports/trends");
  const filtersBtn = page.getByRole("button", { name: /^Filters/ });
  await filtersBtn.click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("browser");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("Safari");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("filter_browser")).toBe("Safari");
  await expect(page.getByTestId("trends-table").locator("tbody tr")).toHaveCount(1);
  await expect(
    page.getByRole("status").filter({ hasText: "Conversion and financial metrics are unavailable" }),
  ).toBeVisible();
  const chart = page.getByTestId("dashboard-chart");
  await expect(chart.locator(".tc-chart-legend-item")).toHaveCount(3);
  await expect(chart.locator(".tc-chart-axis-label").filter({ hasText: /^CR$/ })).toHaveCount(0);
  await expect(chart.getByText("Revenue (confirmed)", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("trends-table").locator("tbody tr").first().locator("td").nth(3)).toHaveText("—");
  await page.getByRole("button", { name: "Hours", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("bucket")).toBe("hour");
  expect(requests.at(-1)?.searchParams.get("filter_browser")).toBe("Safari");

  await filtersBtn.click();
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("Chrome");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await filtersBtn.click();
  await expect(dialog.getByLabel("Filter value 1", { exact: true })).toHaveValue("Safari");
  await dialog.getByRole("button", { name: "Reset filters", exact: true }).click();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("filter_browser")).toBeNull();
  await expect(page.getByTestId("trends-table").locator("tbody tr")).toHaveCount(2);
  await expect(
    page.getByRole("status").filter({ hasText: "Conversion and financial metrics are unavailable" }),
  ).toHaveCount(0);
  await expect(chart.locator(".tc-chart-legend-item")).toHaveCount(7);
  await expect(chart.locator(".tc-chart-axis-label").filter({ hasText: /^CR$/ })).toHaveCount(1);
});

test("Trends preserves response-level unavailable-metrics notice even with no rows", async ({ page }) => {
  await mockReport(page);
  const requests: URL[] = [];
  await page.route("**/api/report/over**", async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    await route.fulfill({
      json: {
        ok: true,
        bucket: url.searchParams.get("bucket"),
        since: url.searchParams.get("since_iso"),
        rows: [],
        conversion_metrics_available: false,
      },
    });
  });
  await page.goto("/reports/trends");
  await expect(page.getByTestId("trends-table").locator("tbody tr")).toContainText("No data");
  // No filter is set yet: only response metadata can explain this unavailable state.
  await expect(
    page.getByRole("status").filter({ hasText: "Conversion and financial metrics are unavailable" }),
  ).toBeVisible();
  await expect(page.getByTestId("dashboard-chart").locator(".tc-chart-legend-item")).toHaveCount(3);
  const filters = page.getByRole("button", { name: /^Filters/ });
  await filters.click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("country");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("US");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("filter_country")).toBe("US");
  await expect(page.getByTestId("trends-table").locator("tbody tr")).toContainText("No data");
  await expect(
    page.getByRole("status").filter({ hasText: "Conversion and financial metrics are unavailable" }),
  ).toBeVisible();
  await expect(page.getByTestId("dashboard-chart").locator(".tc-chart-legend-item")).toHaveCount(3);
});

test("unsupported conversion dimensions show unavailable cells, totals and CSV without hiding click metrics", async ({
  page,
}) => {
  await mockReport(page);
  await seedLocale(page);
  await page.route("**/api/admin/exports**", (route) => route.fulfill({ json: { ok: true, rows: [] } }));
  await page.route("**/api/runtime/custom-metrics**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        items: [{ id: "m-epc", name: "Rev per click", formula: "revenue / clicks", format: "money", decimals: 3 }],
      },
    }),
  );
  await page.addInitScript(() => {
    const target = window as unknown as { filterCsv: string | null };
    target.filterCsv = null;
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      void blob.text().then((csv) => {
        target.filterCsv = csv;
      });
      return create(blob);
    };
  });
  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("country");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Conversion and financial metrics are unavailable" }),
  ).toBeVisible();
  await page.getByTestId("column-picker").click();
  for (const name of [
    "Cost",
    "Revenue (confirmed)",
    "Profit/Loss (confirmed)",
    "CR",
    "EPC (confirmed)",
    "Payout",
    "Bots",
    "Rev per click",
  ]) {
    await page.getByRole("checkbox", { name, exact: true }).check();
  }
  await page.getByTestId("column-picker").click();
  const table = page.getByTestId("report-table");
  const headers = (await table.locator("thead th").allTextContents()).map((s) => s.trim());
  const unavailable = [
    "Conv.",
    "Revenue (confirmed)",
    "Profit/Loss (confirmed)",
    "ROI (confirmed)",
    "CR",
    "EPC (confirmed)",
    "Payout",
    "Rev per click",
  ];
  for (const name of unavailable) {
    const column = headers.indexOf(name);
    expect(column, name).toBeGreaterThanOrEqual(0);
    await expect(table.locator("tbody tr").first().locator("td").nth(column)).toHaveText("—");
    await expect(table.getByTestId("report-totals").locator("td").nth(column)).toHaveText("—");
  }
  for (const name of ["Clicks", "UC (campaign)", "Cost", "Bots"]) {
    await expect(table.locator("tbody tr").first().locator("td").nth(headers.indexOf(name))).not.toHaveText("—");
  }
  await page.getByTestId("export").click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { filterCsv: string | null }).filterCsv))
    .not.toBeNull();
  const csv = await page.evaluate(() => (window as unknown as { filterCsv: string }).filterCsv);
  const [csvHeader, csvRow] = csv.split(/\r?\n/).map((line) => line.split(","));
  for (const name of unavailable) expect(csvRow[csvHeader.indexOf(name)], name).toBe("—");

  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Conversion and financial metrics are unavailable" }),
  ).toHaveCount(0);
  await expect(table.locator("tbody tr").first().locator("td").nth(headers.indexOf("Conv."))).toHaveText("2");
  await expect(table.getByRole("cell", { name: "$0.160" })).toHaveCount(1);
});

test("#36 Create report: grouped results beyond one page are loop-fetched until complete", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockReport(page);
  await seedLocale(page);
  await page.route("**/api/report/group**", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    // 模拟服务端分页：offset=0 返回第 1 页（2000 组）+ has_more；offset=2000 返回余下 150 组。
    if (offset === 0) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          dims: ["offerId"],
          since: "",
          metrics: true,
          limit: 2000,
          offset: 0,
          has_more: true,
          rows: Array.from({ length: 2000 }, (_, i) => ({
            values: [`offer-${String(i).padStart(4, "0")}`],
            clicks: 2000 - i,
            uniques: 1000,
            conversions: 1,
            cost: 0.1,
            revenue: 1,
            payout: 0.2,
            profit: 0.9,
            cr: 0.0005,
            epc: 0.0005,
            roi: 9,
          })),
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        dims: ["offerId"],
        since: "",
        metrics: true,
        limit: 2000,
        offset: 2000,
        has_more: false,
        rows: Array.from({ length: 150 }, (_, i) => ({
          values: [`offer-${String(2000 + i).padStart(4, "0")}`],
          clicks: 10,
          uniques: 5,
          conversions: 0,
          cost: 0,
          revenue: 0,
          payout: 0,
          profit: 0,
          cr: 0,
          epc: 0,
          roi: 0,
        })),
      }),
    });
  });

  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();

  // 等 UI 终态（两页取完才渲染 total），再断言请求序列
  await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 2150");
  await expect(page.getByRole("cell", { name: "offer-0000", exact: true })).toBeVisible();
  await expect(requests.length).toBeGreaterThanOrEqual(2);
  const second = requests[1];
  expect(second.searchParams.get("offset")).toBe("2000");
  expect(second.searchParams.get("limit")).toBe("2000");

  expect(errors).toEqual([]);
});

test("#210 export history refreshes after an export from another page", async ({ page }) => {
  await mockReport(page);
  await seedLocale(page);
  await mockSettingsApi(page);
  const exports: Array<Record<string, unknown>> = [];
  await page.route("**/api/admin/exports**", async (route) => {
    if (route.request().method() === "POST") {
      const data = route.request().postDataJSON();
      const row = { id: "fresh-export", file_name: data.fileName, format: "csv", size_bytes: 12, created_at: "" };
      exports.push(row);
      return route.fulfill({ json: { ok: true, row } });
    }
    return route.fulfill({ json: { ok: true, rows: exports } });
  });
  await page.goto("/reports/exported");
  await expect(page.getByTestId("exports-empty")).toBeVisible();
  const sidebar = page; // 侧栏定位不受语言影响：nav 项 testid/href 全局唯一
  await page.getByTestId("app-nav-reports").click();
  await page.locator('a[href="/reports/create"]').click();
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByTestId("report-table")).toBeVisible();
  const recorded = page.waitForResponse(
    (response) => response.url().endsWith("/api/admin/exports") && response.request().method() === "POST",
  );
  await page.getByTestId("export").click();
  await recorded;
  await page.locator('a[href="/reports/exported"]').click();
  await expect(page.getByTestId("exports-row-fresh-export")).toBeVisible();
});

test("#210 report builder refreshes runtime metrics after settings save", async ({ page }) => {
  await mockReport(page);
  await seedLocale(page);
  const state = await mockSettingsApi(page, { custom_metrics: { items: [] } });
  await page.route("**/api/runtime/custom-metrics**", (route) =>
    route.fulfill({ json: { ok: true, items: state.data.settings.custom_metrics.items } }),
  );
  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByTestId("report-table")).toBeVisible();
  const sidebar = page; // 侧栏定位不受语言影响：nav 项 testid/href 全局唯一
  await page.getByTestId("app-nav-settings").click();
  await page.locator('a[href="/settings/custom-metrics"]').click();
  await page.getByTestId("custom-metric-add").click();
  const dialog = page.getByRole("dialog", { name: "Custom metric", exact: true });
  await dialog.getByLabel("Name", { exact: true }).fill("Fresh metric");
  await dialog.getByLabel("Formula", { exact: true }).fill("clicks * 2");
  const saved = page.waitForResponse(
    (response) =>
      response.url().includes("/api/admin/settings/custom_metrics") && response.request().method() === "PUT",
  );
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await saved;
  await page.getByTestId("app-nav-reports").click();
  await page.locator('a[href="/reports/create"]').click();
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByTestId("column-picker").click();
  await expect(page.getByRole("checkbox", { name: "Fresh metric", exact: true })).toBeVisible();
});

test("Create report: custom metric columns are evaluated per row (#14)", async ({ page }) => {
  const errors = collectErrors(page);
  await mockReport(page);
  await seedLocale(page);
  await page.route("**/api/admin/bootstrap**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        currency: "USD",
        timezone: "Asia/Shanghai",
        customMetrics: [
          { id: "m-epc", name: "Rev per click", formula: "revenue / clicks", format: "money", decimals: 3 },
          { id: "m-share", name: "Profit share", formula: "profit / revenue", format: "percent", decimals: 1 },
          { id: "m-bad", name: "Broken", formula: "clicks; DROP TABLE offers", format: "number", decimals: 2 },
        ],
      }),
    }),
  );
  await page.route("**/api/runtime/currency**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, currency: "USD" }),
    }),
  );
  await page.route("**/api/runtime/custom-metrics**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        items: [
          { id: "m-epc", name: "Rev per click", formula: "revenue / clicks", format: "money", decimals: 3 },
          { id: "m-share", name: "Profit share", formula: "profit / revenue", format: "percent", decimals: 1 },
          { id: "m-bad", name: "Broken", formula: "clicks; DROP TABLE offers", format: "number", decimals: 2 },
        ],
      }),
    }),
  );

  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("offerId");
  await page.getByRole("button", { name: "Create", exact: true }).click();

  await page.getByTestId("column-picker").click();
  for (const name of ["Rev per click", "Profit share", "Broken (invalid formula)"]) {
    await page.getByRole("checkbox", { name, exact: true }).check();
  }

  const table = page.getByTestId("report-table");
  // money：沿用内置列的币种符号与小数位（8 / 50 = 0.160）；正值经 ToneValue 带 ▲ 色调符号，非 exact 子串匹配。
  await expect(table.getByRole("cell", { name: "$0.160" })).toHaveCount(1);
  // percent：按 metric.decimals 输出百分比（7.8 / 8 = 97.5%），同带 ▲。
  await expect(table.getByRole("cell", { name: "97.5%" })).toHaveCount(1);
  // 非法公式列保留但整列显示占位符，不让报表失败（Σ 尾行自定义列也是 "—"，排除 report-totals 后按数据行计数）。
  await expect(
    table.locator("tbody tr:not([data-testid=report-totals])").getByRole("cell", { name: "—", exact: true }),
  ).toHaveCount(2);

  expect(errors).toEqual([]);
});

test("Trends renders segmented time series and day table", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockReport(page);
  await page.route("**/api/report/over**", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const bucket = url.searchParams.get("bucket") ?? "day";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, bucket, since: "", rows: TIME_SERIES }),
    });
  });

  await page.goto("/reports/trends");
  await expect(page.getByRole("heading", { name: "Trends", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Days", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("dashboard-chart")).toBeVisible();

  // 表格：Day + 9 个指标列。
  await expect(page.getByTestId("trends-table").getByRole("columnheader")).toHaveCount(10);
  await expect(page.getByRole("cell", { name: "2026-11-01", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Hours", exact: true }).click();
  await expect(page.getByRole("button", { name: "Hours", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => requests[requests.length - 1]?.searchParams.get("bucket")).toBe("hour");

  expect(errors).toEqual([]);
});

test("report API failure shows error state without React errors", async ({ page }) => {
  const errors = collectErrors(page);
  await seedLocale(page, "en-US");
  await mockEntityApi(page);
  // 强制 Dashboard 走 standalone 回退路径（与旧用例覆盖的图表查询一致）。
  await page.route("**/api/dashboard/bootstrap**", (route) => route.fulfill({ status: 404, json: { ok: false } }));
  await page.route("**/api/stats/summary**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SUMMARY) }),
  );
  await page.route("**/api/admin/clicks**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, since: "", limit: 10, rows: [], next_before: null }),
    }),
  );
  await page.route("**/api/report/over**", (route) =>
    route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, status: 502, error: "ae down" }),
    }),
  );

  await page.goto("/");
  // F-DASH-13：失败区块显示脱敏错误 + Retry，不直出上游原始错误文本。
  const chartError = page.getByTestId("dashboard-chart-error").getByRole("alert");
  await expect(chartError).toContainText("Unable to load the report");
  await expect(chartError.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await expect(page.getByText("ae down")).toHaveCount(0);

  // 故意触发 502：浏览器会把失败请求记为 console error（"Failed to load resource"）。
  // 这里只断言没有 React/JS 运行时错误；网络失败由 UI 错误态承载。
  expect(errors.filter((e) => !e.includes("Failed to load resource"))).toEqual([]);
});

test("#51 对比区间：KPI 差值 ▲▼ + 图表虚线叠加 + URL 恢复", async ({ page }) => {
  const COMPARE_SUMMARY = {
    ok: true,
    since: "",
    clicks: 100,
    uniques: 80,
    conversions: 4,
    rejected: 0,
    cost: 0.5,
    revenue: 10,
    payout: 2,
    profit: 9.5,
    roi: 19,
    conversionRate: 0.04,
  };
  const summaryUrls: string[] = [];
  let mainSince = "";
  await mockReport(page);
  // 对比区间 since_iso 不同于主区间：按 since_iso 分流两份 summary。
  await page.unroute("**/api/stats/summary**");
  await page.route("**/api/stats/summary**", (route) => {
    const sinceIso = new URL(route.request().url()).searchParams.get("since_iso") ?? "";
    summaryUrls.push(sinceIso);
    // 首份 = 主区间（对比关时唯一请求）。reload 后两请求并行到达、顺序不定，
    // 顺序分流会错乱；对比区间比主区间早 24h → ISO 字符串必更小，按时间大小分流与顺序无关。
    if (!mainSince) mainSince = sinceIso;
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(sinceIso < mainSince ? COMPARE_SUMMARY : SUMMARY),
    });
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  // 对比关：无差值行。
  await expect(page.getByTestId("dashboard-kpis").locator("article")).toHaveCount(7);
  await expect(page.getByTestId("kpi-delta-clicks")).toHaveCount(0);

  // 开对比（Previous period）：clicks 160 vs 100 = +60% ▲；revenue 12.5 vs 10 = +25% ▲；
  // cost 0.423 vs 0.5 = -15.4% ▼；conversions 5 vs 4 = +25% ▲。
  await page.getByRole("combobox", { name: "Compare Range" }).selectOption("prev");
  await expect(page.getByTestId("kpi-delta-clicks")).toHaveText("▲ 60%");
  await expect(page.getByTestId("kpi-delta-conversions")).toHaveText("▲ 25%");
  await expect(page.getByTestId("kpi-delta-revenue")).toHaveText("▲ 25%");
  await expect(page.getByTestId("kpi-delta-cost")).toHaveText("▼ 15%");

  // 图表：虚线对比序列图例出现。
  await expect(page.getByTestId("dashboard-chart")).toContainText("Comparison · Clicks");

  // URL 写回 compare=prev，刷新恢复（不再触发选择器操作差值仍在）。
  await page.reload();
  await expect(page.getByTestId("kpi-delta-clicks")).toHaveText("▲ 60%");
});

test("#140 Create report exposes distinct sales/leads/rejected and CPC", async ({ page }) => {
  await mockReport(page);
  await seedLocale(page);
  await page.route("**/api/report/group**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        dims: ["sourceId"],
        has_more: false,
        rows: [
          {
            values: ["source-a"],
            clicks: 10,
            uniques: 5,
            cost: 5,
            conversions: 7,
            sales: 2,
            leads: 3,
            rejected: 4,
            cpc: 0.5,
            roi: 1,
          },
        ],
      }),
    }),
  );
  await page.goto("/reports/create");
  await page.getByLabel("Grouping 1").selectOption("sourceId");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("cell", { name: "source-a", exact: true })).toBeVisible();
  await page.getByTestId("column-picker").click();
  for (const label of ["Sales", "Leads", "Rejected", "CPC"])
    await page.getByRole("checkbox", { name: label, exact: true }).check();
  const table = page.getByTestId("report-table");
  const row = table.locator("tbody tr").filter({ has: page.getByRole("cell", { name: "source-a", exact: true }) });
  for (const [label, value] of [
    ["Sales", "2"],
    ["Leads", "3"],
    ["Rejected", "4"],
    ["CPC", "$0.50"],
  ]) {
    const col = await table
      .locator("thead th")
      .evaluateAll((ths, text) => ths.findIndex((th) => th.textContent?.trim() === text), label);
    await expect(row.locator("td").nth(col)).toHaveText(value);
  }
});
