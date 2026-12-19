import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { parseCsv } from "../web/src/lib/csv";
import { mockEntityFallbackLists, mockNotificationsApi, seedLocale } from "./helpers";

// M6.2 Click log：参考 Keitaro 的 20 列明细、Filters 弹层、底部游标分页、列设置持久化与 CSV。
// 后端 SQL/游标语义由 src/routes/clicks.test.ts 覆盖；此处用路由拦截喂确定性 fixture。

interface FixtureRow {
  ts: string;
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  subId: string | null;
  country: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  isBot: boolean;
  isUnique: boolean;
}

const ROWS: FixtureRow[] = [
  ["2026-11-03T10:00:00Z", "c1", "US", "offer-a", true],
  // c3/c2 同秒：游标必须用 clickId 兜底，否则翻页会漏掉 c2
  ["2026-11-03T09:00:00Z", "c3", "JP", "offer-b", false],
  ["2026-11-03T09:00:00Z", "c2", "US", "offer-a", false],
  ["2026-11-03T07:00:00Z", "c4", "US", "offer-b", true],
  ["2026-11-03T06:00:00Z", "c5", "DE", "offer-a", false],
].map(([ts, clickId, country, offerId, isUnique], i) => ({
  ts: ts as string,
  clickId: clickId as string,
  campaignId: "camp-1",
  offerId: offerId as string,
  flowId: null,
  landingId: null,
  sourceId: null,
  subId: `s${i + 1}`,
  country: country as string,
  device: "mobile",
  os: "iOS",
  browser: "Safari",
  isBot: false,
  isUnique: isUnique as boolean,
}));

interface MockOpts {
  /** 模拟服务端单页上限，用于构造多页；默认 50（列表一次返回全部）。 */
  pageSize?: number;
  /** 数据集；默认 5 行业务 fixture。 */
  rows?: FixtureRow[];
  requests?: URL[];
}

/** 60 行分页数据集：相邻两行同秒，翻页必须靠 clickId 兜底。 */
const PAGED_ROWS: FixtureRow[] = Array.from({ length: 60 }, (_, i) => {
  const ts = new Date(Date.UTC(2026, 10, 3, 12, 0, 0) - Math.floor(i / 2) * 60_000).toISOString().replace(".000Z", "Z");
  return {
    ts,
    clickId: `c${String(60 - i).padStart(2, "0")}`,
    campaignId: "camp-1",
    offerId: i % 2 === 0 ? "offer-a" : "offer-b",
    flowId: null,
    landingId: null,
    sourceId: null,
    subId: `s${i + 1}`,
    country: i % 3 === 0 ? "US" : "JP",
    device: "mobile",
    os: "iOS",
    browser: "Safari",
    isBot: false,
    isUnique: i % 2 === 0,
  };
});

/** 按 (before, before_id)/country 过滤、#35 sort/order/offset 服务端排序，并模拟 limit+1 截断，
 * 与端点两种分页语义一致。 */
async function mockClicks(page: Page, opts: MockOpts = {}) {
  await seedLocale(page);
  await mockNotificationsApi(page);
  await mockEntityFallbackLists(page);
  const pageSize = opts.pageSize ?? 50;
  const data = opts.rows ?? ROWS;
  await page.route("**/api/admin/clicks**", async (route) => {
    const url = new URL(route.request().url());
    opts.requests?.push(url);
    const before = url.searchParams.get("before");
    const beforeId = url.searchParams.get("before_id");
    const country = url.searchParams.get("country");
    const subId = url.searchParams.get("sub_id");
    const q = url.searchParams.get("q")?.toLowerCase();
    const sort = url.searchParams.get("sort");
    const desc = url.searchParams.get("order") === "desc";
    const offset = Number(url.searchParams.get("offset") ?? 0);
    let rows = data;
    if (country) rows = rows.filter((r) => r.country === country);
    if (subId) rows = rows.filter((r) => r.subId === subId);
    if (q) rows = rows.filter((r) => r.clickId.toLowerCase().includes(q));
    const filters = JSON.parse(url.searchParams.get("filters") ?? "[]") as Array<{
      field: keyof FixtureRow;
      operator: string;
      values: string[];
    }>;
    for (const filter of filters) {
      if (filter.operator === "EQUALS") rows = rows.filter((r) => String(r[filter.field]) === filter.values[0]);
    }
    let slice: FixtureRow[];
    let hasMore: boolean;
    if (sort) {
      // 与后端一致：主排序列 + 同方向 (ts, clickId) 兜底成全序，再按 offset 截页。
      const key = sort as keyof FixtureRow;
      const sign = desc ? -1 : 1;
      const sorted = [...rows].sort((a, b) => {
        const av = a[key];
        const bv = b[key];
        const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv));
        if (cmp !== 0) return cmp * sign;
        const t = a.ts.localeCompare(b.ts) * sign;
        return t !== 0 ? t : a.clickId.localeCompare(b.clickId) * sign;
      });
      slice = sorted.slice(offset, offset + pageSize);
      hasMore = sorted.length > offset + pageSize;
    } else {
      if (before) {
        rows = rows.filter((r) => r.ts < before || (r.ts === before && beforeId != null && r.clickId < beforeId));
      }
      slice = rows.slice(0, pageSize);
      hasMore = rows.length > pageSize;
    }
    const tail = slice[slice.length - 1];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        since: url.searchParams.get("since_iso") ?? "",
        limit: pageSize,
        rows: slice,
        has_more: hasMore,
        next_before: !sort && hasMore ? (tail?.ts ?? null) : null,
        next_before_id: !sort && hasMore ? (tail?.clickId ?? null) : null,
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

const headerLabels = async (page: Page) =>
  (await page.getByTestId("click-table").locator("thead th").allInnerTexts()).map((h) => h.replace("⠿", "").trim());

test("renders the 19 default columns with a single Click UUID", async ({ page }) => {
  const errors = collectErrors(page);
  await mockClicks(page);

  await page.goto("/reports/clicks");
  await expect(page.getByRole("heading", { name: "Clicks log", exact: true })).toBeVisible();
  expect(await headerLabels(page)).toEqual([
    "Click UUID",
    "Date and time",
    "IP",
    "Camp. ID",
    "Flow ID",
    "Landing page",
    "Offer",
    "Source",
    "Sub ID 1",
    "Cost",
    "Country flag",
    "State/region",
    "City",
    "OS Logo",
    "Browser",
    "Device type",
    "Device model",
    "Bot",
    "UC (campaign)",
  ]);
  // 未采集列显式显示 —，不伪造空值。
  const body = page.getByTestId("click-table").locator("tbody tr").first();
  const ipIndex = (await headerLabels(page)).indexOf("IP");
  await expect(body.locator("td").nth(ipIndex)).toHaveText("—");

  expect(errors).toEqual([]);
});

test("pager keeps cursor mode with Mantine controls", async ({ page }) => {
  await mockClicks(page);
  await page.goto("/reports/clicks");
  await expect(page.getByTestId("pagination")).toHaveAttribute("data-mantine-pager", "cursor");
  await expect(page.getByTestId("pagination").getByRole("button", { name: /下一页|Next page/ })).toBeVisible();
  await expect(page.getByTestId("pagination").getByLabel(/每页条数|Items per page/)).toBeVisible();
});

test("sticky header and pinned detail column are active", async ({ page }) => {
  await mockClicks(page);
  await page.goto("/reports/clicks");
  const table = page.getByTestId("click-table");
  await expect(table.locator("thead th").first()).toHaveCSS("position", "sticky");
  await expect(table.locator("tbody tr td").first()).toHaveCSS("position", "sticky");
});

test("cursor pagination moves back and forward without dropping rows", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockClicks(page, { pageSize: 25, rows: PAGED_ROWS, requests });

  await page.goto("/reports/clicks");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  const firstId = page.getByTestId("click-table").getByRole("button", { name: "View click details c60", exact: true });
  await expect(firstId).toBeVisible();
  await expect(firstId).toHaveText("c60");

  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  // 第二页请求带复合游标：第 25/26 行同秒，必须靠 clickId 才能不漏掉后者。
  const second = requests[1];
  expect(second.searchParams.get("before")).toBe(PAGED_ROWS[24].ts);
  expect(second.searchParams.get("before_id")).toBe(PAGED_ROWS[24].clickId);
  const secondPageId = page
    .getByTestId("click-table")
    .getByRole("button", { name: `View click details ${PAGED_ROWS[25].clickId}`, exact: true });
  await expect(secondPageId).toBeVisible();
  await expect(secondPageId).toHaveText(PAGED_ROWS[25].clickId);

  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("51–60");
  await expect(page.getByRole("button", { name: /下一页|Next page/ })).toBeDisabled();

  await page.getByRole("button", { name: /上一页|Previous page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");

  expect(errors).toEqual([]);
});

test("cursor page is restored after reload", async ({ page }) => {
  const requests: URL[] = [];
  await mockClicks(page, { pageSize: 25, rows: PAGED_ROWS, requests });
  await page.goto("/reports/clicks");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  const initialSince = requests[0].searchParams.get("since_iso");
  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");
  expect(requests.at(-1)?.searchParams.get("since_iso")).toBe(initialSince);
  await page.reload();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await expect(
    page.getByTestId("click-table").getByRole("button", { name: "View click details c35", exact: true }),
  ).toBeVisible();
});

test("#1538 search joins the URL query, resets the cursor page and drives exports", async ({ page }) => {
  const requests: URL[] = [];
  const serverExportRequests: URL[] = [];
  await mockClicks(page, { pageSize: 25, rows: PAGED_ROWS, requests });
  await page.route("**/api/admin/exports**", (r) => r.fulfill({ json: { ok: true, limit: 100, rows: [] } }));
  await page.route("**/api/admin/clicks/export**", (route) => {
    serverExportRequests.push(new URL(route.request().url()));
    return route.fulfill({
      status: 200,
      contentType: "text/csv",
      body: "clickId,ts\r\nc59,2026-11-03T12:30:00Z\r\n",
    });
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __csvText: string | null };
    w.__csvText = null;
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      void blob.text().then((text) => {
        w.__csvText = text;
      });
      return original(blob);
    };
  });
  const input = page.getByTestId("clicks-search");
  const table = page.getByTestId("click-table");

  await page.goto("/reports/clicks");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");

  await input.fill("c59");
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("c59");
  expect(new URL(page.url()).searchParams.has("page")).toBe(false);
  expect(new URL(page.url()).searchParams.has("cursors")).toBe(false);
  await expect(page.getByTestId("page-range")).toHaveText("1–1");
  await expect(table.getByRole("button", { name: "View click details c59", exact: true })).toBeVisible();
  await expect
    .poll(() => requests.some((url) => url.searchParams.get("q") === "c59" && !url.searchParams.has("before")))
    .toBe(true);

  // Reload, browser Back and Forward restore the same unified query state.
  await page.reload();
  await expect(input).toHaveValue("c59");
  await expect(page.getByTestId("page-range")).toHaveText("1–1");
  await page.goBack();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await expect(input).toHaveValue("");
  await page.goForward();
  await expect(page.getByTestId("page-range")).toHaveText("1–1");
  await expect(input).toHaveValue("c59");

  // Client export uses the same search, so the CSV only contains the matching row.
  await Promise.all([page.waitForEvent("download"), page.getByTestId("export").click()]);
  await page.waitForFunction(() => (window as unknown as { __csvText: string | null }).__csvText !== null);
  const csv = await page.evaluate(() => (window as unknown as { __csvText: string | null }).__csvText);
  const csvRows = parseCsv(csv ?? "");
  expect(csvRows[0].length).toBeGreaterThan(1);
  expect(csvRows.slice(1).map((row) => row[0])).toEqual(["c59"]);
  const exportRequests = requests.filter((url) => url.searchParams.get("limit") === "200");
  expect(exportRequests.length).toBeGreaterThan(0);
  expect(exportRequests.every((url) => url.searchParams.get("q") === "c59")).toBe(true);
  expect(exportRequests.every((url) => !url.searchParams.has("before"))).toBe(true);

  // The server export (fixed columns/default order, not in export history) carries the search too.
  await Promise.all([page.waitForEvent("download"), page.getByTestId("export-server-csv").click()]);
  await expect.poll(() => serverExportRequests.length).toBe(1);
  expect(serverExportRequests[0].searchParams.get("q")).toBe("c59");
  expect(serverExportRequests[0].searchParams.get("format")).toBe("csv");
  await expect(page.getByTestId("export-note")).toContainText("fixed columns, default date order");

  // P2 empty state: a query with no matches offers clearing search without losing the page.
  await input.fill("no-such-click");
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("no-such-click");
  await expect(table).toContainText("No clicks match the current query");
  await page.getByTestId("clear-search").click();
  await expect.poll(() => new URL(page.url()).searchParams.has("q")).toBe(false);
  await expect(input).toHaveValue("");
  await expect(table.locator("tbody tr").first()).toBeVisible();
});

test("malformed cursor URL resets the page and removes invalid state", async ({ page }) => {
  await mockClicks(page, { pageSize: 25, rows: PAGED_ROWS });
  await page.goto("/reports/clicks?page=1&cursors=%5Bnull%2C%7B%7D%5D");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await expect.poll(() => new URL(page.url()).searchParams.has("page")).toBe(false);
});

test("empty click cursor IDs reset to the first page without sending a partial cursor", async ({ page }) => {
  const requests: URL[] = [];
  await mockClicks(page, { pageSize: 25, rows: PAGED_ROWS, requests });
  const query = new URLSearchParams({
    page: "1",
    cursors: JSON.stringify([null, { before: "2026-11-03T09:00:00Z", beforeId: "" }]),
  });

  await page.goto(`/reports/clicks?${query.toString()}`);
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await expect.poll(() => new URL(page.url()).searchParams.has("page")).toBe(false);
  expect(requests.at(-1)?.searchParams.has("before")).toBe(false);
  expect(requests.at(-1)?.searchParams.has("before_id")).toBe(false);
});

test("click cursors without an ID reset to the first page", async ({ page }) => {
  const requests: URL[] = [];
  await mockClicks(page, { pageSize: 25, rows: PAGED_ROWS, requests });
  const query = new URLSearchParams({
    page: "1",
    cursors: JSON.stringify([null, { before: "2026-11-03T09:00:00Z" }]),
  });

  await page.goto(`/reports/clicks?${query.toString()}`);
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await expect.poll(() => new URL(page.url()).searchParams.has("page")).toBe(false);
  expect(requests.at(-1)?.searchParams.has("before")).toBe(false);
  expect(requests.at(-1)?.searchParams.has("before_id")).toBe(false);
});

test("Filters modal sends country and sub id to the API", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockClicks(page, { requests });

  await page.goto("/reports/clicks");
  await expect(page.getByTestId("page-range")).toHaveText("1–5");

  await page.getByTestId("filters").click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("country");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("US");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();

  await expect(page.getByTestId("page-range")).toHaveText("1–3");
  await expect(page.getByRole("cell", { name: "JP", exact: true })).toHaveCount(0);
  const last = requests[requests.length - 1];
  expect(JSON.parse(last.searchParams.get("filters")!)).toEqual([
    { field: "country", operator: "EQUALS", values: ["US"] },
  ]);

  await page.getByTestId("filters").click();
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 2", { exact: true }).selectOption("subId");
  await dialog.getByLabel("Filter value 2", { exact: true }).fill("s1");
  await page.getByRole("dialog", { name: "Filters" }).getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByTestId("page-range")).toHaveText("1–1");
  expect(JSON.parse(requests[requests.length - 1].searchParams.get("filters")!)).toEqual([
    { field: "country", operator: "EQUALS", values: ["US"] },
    { field: "subId", operator: "EQUALS", values: ["s1"] },
  ]);

  // Reset 只清草稿，Apply 后才生效。
  await page.getByTestId("filters").click();
  await page.getByRole("dialog", { name: "Filters" }).getByRole("button", { name: "Reset filters" }).click();
  await page.getByRole("dialog", { name: "Filters" }).getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByTestId("page-range")).toHaveText("1–5");

  expect(errors).toEqual([]);
});

test("column toggle persists in localStorage across reloads", async ({ page }) => {
  const errors = collectErrors(page);
  await mockClicks(page);

  await page.goto("/reports/clicks");
  await expect(page.getByRole("button", { name: "Sort by Country flag" })).toBeVisible();

  await page.getByTestId("column-picker").click();
  await page.getByTestId("col-toggle-country").uncheck();
  await expect(page.getByRole("button", { name: "Sort by Country flag" })).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId("click-table").locator("tbody tr").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Sort by Country flag" })).toHaveCount(0);
  expect(await headerLabels(page)).toHaveLength(18);

  expect(errors).toEqual([]);
});

test("applying filters resets a later cursor page and preserves the rule on following pages", async ({ page }) => {
  const requests: URL[] = [];
  await mockClicks(page, { pageSize: 25, rows: PAGED_ROWS, requests });
  await page.goto("/reports/clicks");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await page.getByTestId("filters").click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("country");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("JP");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  expect(requests[requests.length - 1].searchParams.get("before")).toBeNull();
  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–40");
  expect(JSON.parse(requests[requests.length - 1].searchParams.get("filters")!)).toEqual([
    { field: "country", operator: "EQUALS", values: ["JP"] },
  ]);
  await expect(page.getByRole("cell", { name: "US", exact: true })).toHaveCount(0);
});

test("optional columns are searchable, selectable and retained after reload", async ({ page }) => {
  await mockClicks(page);
  await page.goto("/reports/clicks");
  await page.getByTestId("column-picker").click();
  const search = page.getByTestId("column-search");
  await search.fill("Sub ID 10");
  await page.getByTestId("col-toggle-subId10").check();
  await expect(page.getByTestId("click-table").locator('[data-col-key="subId10"]')).toBeVisible();
  await search.fill("year");
  await page.getByRole("checkbox", { name: "Select All", exact: true }).check();
  await expect(page.getByTestId("click-table").locator('[data-col-key="year"]')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("click-table").locator('[data-col-key="subId10"]')).toBeVisible();
  await expect(page.getByTestId("click-table").locator("tbody tr").first()).toContainText("2026");
  await page.getByTestId("column-picker").click();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.getByTestId("click-table").locator("thead th")).toHaveCount(19);
});

test("optional captured columns display actual values and configured currency on direct entry", async ({ page }) => {
  await mockClicks(page);
  await page.route("**/api/admin/bootstrap**", (route) =>
    route.fulfill({ json: { ok: true, currency: "EUR", timezone: "Asia/Shanghai", customMetrics: [] } }),
  );
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "EUR" } }));
  await page.route("**/api/admin/clicks**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        rows: [{ ...ROWS[0], referrer: "https://referrer.example/path", cost: 1.25 }],
        next_before: null,
        has_more: false,
      },
    }),
  );
  await page.goto("/reports/clicks");
  await page.getByTestId("column-picker").click();
  const search = page.getByTestId("column-search");
  await search.fill("Referrer");
  await page.getByTestId("col-toggle-referrer").check();
  await search.fill("Cost");
  await page.getByTestId("col-toggle-cost").check();
  const row = page.getByTestId("click-table").locator("tbody tr").first();
  await expect(row).toContainText("https://referrer.example/path");
  await expect(row).toContainText("€1.25");
});

test("CSV header matches the visible table columns", async ({ page }, testInfo) => {
  // CI-4（#77）：远程（CF Preview）多 worker 下导出竞速与 conversion-log CSV 同型——
  // 401 偶发入 console（预发 route-mock 拦不到真实 health/接口探测），45s + 显式 15s + 同型重试。
  testInfo.setTimeout(45_000);
  const errors = collectErrors(page);
  await mockClicks(page);
  // #34：导出即记录会 POST /api/admin/exports——远程（CF Preview）下未桩会打真实 Worker
  // 401 → api.ts clearToken + 跳 /login，页面导航摧毁执行上下文，CSV 抓不到（空串）。
  // 桩上与 shell.spec 同契约（{ ok, limit, rows }）。
  await page.route("**/api/admin/exports**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, limit: 100, rows: [] }),
    }),
  );
  // 拦截 Blob 文本，避免依赖文件系统；下载本身仍触发。
  await page.addInitScript(() => {
    const w = window as unknown as { __csvText: string | null };
    w.__csvText = null;
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      void blob.text().then((t) => {
        w.__csvText = t;
      });
      return orig(blob);
    };
  });

  await page.goto("/reports/clicks");
  await expect(page.getByTestId("click-table").locator("thead th").first()).toBeVisible();
  const headers = await headerLabels(page);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export").click()]);
  expect(download.suggestedFilename()).toBe("clicks-log-24h.csv");

  await page.waitForFunction(() => (window as unknown as { __csvText: string | null }).__csvText !== null, undefined, {
    timeout: 15_000,
  });
  // CI-4（#77）：与 conversion-log CSV 同型——远程下 evaluate 前导航会摧毁执行上下文，重试一次。
  // console errors 断言放宽：预发下 401 探测（route-mock 拦不到的真实端点）偶发混入，
  // 与 CSV 内容正确性无关——只断言非 CSV/接口类致命错误，本地全量绿不变。
  let csv: string | null = null;
  for (let i = 0; i < 2 && csv === null; i++) {
    try {
      csv = await page.evaluate(() => (window as unknown as { __csvText: string | null }).__csvText);
    } catch {
      await page.waitForTimeout(500);
    }
  }
  // #341 CSV 记录分隔符为 CRLF：裸 split("\n") 会在行尾残留 \r，且引号内逗号会被切错。
  // 改用与产品同一套 RFC 4180 解析（parseCsv）对齐，表头与行数都按解析结果断言。
  const parsed = parseCsv(csv ?? "");
  expect(parsed[0]).toEqual(headers);
  expect(parsed).toHaveLength(ROWS.length + 1);

  expect(errors.filter((e) => !/Failed to load resource/.test(e))).toEqual([]);
});

test("#35 server-side sort sends sort/order and reflects server order", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockClicks(page, { requests });

  await page.goto("/reports/clicks");
  await expect(page.getByTestId("page-range")).toHaveText("1–5");

  // 首次加载为默认 ts 倒序（无 sort 参数）
  expect(requests[0].searchParams.get("sort")).toBeNull();

  // Date and time 升序：sort=ts&order=asc 进请求，服务端排序后首行最旧（c5）
  await page.getByRole("button", { name: "Sort by Date and time" }).click();
  await expect(page.getByTestId("click-table").locator("tbody tr").first()).toContainText("c5");
  const asc = requests[requests.length - 1];
  expect(asc.searchParams.get("sort")).toBe("ts");
  expect(asc.searchParams.get("order")).toBe("asc");
  expect(asc.searchParams.get("offset")).toBe("0");

  // 再点切倒序：服务端返回最新在前（c1）
  await page.getByRole("button", { name: "Sort by Date and time" }).click();
  await expect(page.getByTestId("click-table").locator("tbody tr").first()).toContainText("c1");
  expect(requests[requests.length - 1].searchParams.get("order")).toBe("desc");

  // 切换排序列：sort 换键并重置页码（offset 回 0）
  await page.getByRole("button", { name: "Sort by Country flag" }).click();
  await expect(page.getByTestId("click-table").locator("tbody tr").first()).toContainText("c5"); // DE 最小
  const byCountry = requests[requests.length - 1];
  expect(byCountry.searchParams.get("sort")).toBe("country");
  expect(byCountry.searchParams.get("order")).toBe("asc");

  // 未采集列无排序按钮（无值可排）
  await expect(page.getByRole("button", { name: "Sort by IP" })).toHaveCount(0);

  expect(errors).toEqual([]);
});

test("sorting a selected column preserves the historical custom date window", async ({ page }) => {
  const requests: URL[] = [];
  await mockClicks(page, { requests });
  await page.goto("/reports/clicks");
  await page.getByTestId("filters").click();
  const filters = page.getByRole("dialog", { name: "Filters", exact: true });
  await filters.getByRole("button", { name: "Date range", exact: true }).click();
  const dates = page.getByRole("dialog", { name: "Date range", exact: true });
  // #1544：日期浮层经 Portal 挂到 body（FilterDialog 的 Modal 滚动容器不裁剪），
  // 精确时间输入恢复后 Apply custom range 生效并把焦点归还触发按钮。
  await expect.poll(() => dates.evaluate((el) => !document.getElementById("root")?.contains(el))).toBe(true);
  await dates.getByLabel("Custom start time").fill("2026-11-03T08:00");
  await dates.getByLabel("Custom end time").fill("2026-11-04T08:00");
  await dates.getByRole("button", { name: "Apply custom range" }).click();
  await expect(dates).toHaveCount(0);
  await expect(filters.getByRole("button", { name: "Date range", exact: true })).toBeFocused();
  await filters.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("until_iso")).toBe("2026-11-04T00:00:00.000Z");

  await page.getByTestId("column-picker").click();
  await page.getByTestId("column-search").fill("Cost");
  await page.getByTestId("col-toggle-cost").check();
  await page.getByTestId("column-picker").click();
  for (const [label, key] of [
    ["Cost", "cost"],
    ["Date and time", "ts"],
  ] as const) {
    await page.getByRole("button", { name: `Sort by ${label}`, exact: true }).click();
    await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe(key);
    expect(requests.at(-1)?.searchParams.get("since_iso")).toBe("2026-11-03T00:00:00.000Z");
    expect(requests.at(-1)?.searchParams.get("until_iso")).toBe("2026-11-04T00:00:00.000Z");
  }
});

test("#35 sort resets pagination to offset 0 (sort no longer lost across pages)", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockClicks(page, { pageSize: 25, rows: PAGED_ROWS, requests });

  await page.goto("/reports/clicks");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");

  // 走到第 2 页（cursor 模式）
  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  expect(requests[1].searchParams.get("before_id")).toBe(PAGED_ROWS[24].clickId);

  // 此时点排序：必须重置回第 1 页（offset=0），而不是把旧页码套在新排序上
  await page.getByRole("button", { name: "Sort by Country flag" }).click();
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await expect.poll(() => requests.some((url) => url.searchParams.get("sort") === "country")).toBe(true);
  const sortReq = [...requests].reverse().find((url) => url.searchParams.get("sort") === "country")!;
  expect(sortReq.searchParams.get("sort")).toBe("country");
  expect(sortReq.searchParams.get("offset")).toBe("0");
  expect(sortReq.searchParams.get("before")).toBeNull();
  expect(sortReq.searchParams.get("until_iso")).not.toBeNull();

  // 排序模式翻页走 offset 而非游标
  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  const paged = requests[requests.length - 1];
  expect(paged.searchParams.get("offset")).toBe("25");
  expect(paged.searchParams.get("before")).toBeNull();

  expect(errors).toEqual([]);
});

test("refresh rebuilds the sorted snapshot and returns to page one", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-03T12:00:00Z"));
  const requests: URL[] = [];
  await mockClicks(page, { pageSize: 25, rows: PAGED_ROWS, requests });
  await page.goto("/reports/clicks");
  await page.getByRole("button", { name: "Sort by Click UUID", exact: true }).click();
  // 排序写入 URL 是异步导航；必须等排序生效（URL + 排序首页请求落地）再翻页，
  // 否则慢速 CI 上紧接着的「下一页」可能用旧的无排序状态发游标请求（曾导致刷新后 offset 缺失）。
  await expect.poll(() => new URL(page.url()).searchParams.get("sort")).toBe("clickId");
  await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe("clickId");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await page.getByRole("button", { name: /下一页|Next page/, exact: true }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await expect.poll(() => requests.at(-1)?.searchParams.get("offset")).toBe("25");
  const previous = requests.at(-1)!.searchParams.get("until_iso")!;
  await page.clock.setFixedTime(new Date("2026-11-03T12:10:00Z"));
  await page.getByRole("button", { name: /Refresh|刷新/, exact: true }).click();
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await expect.poll(() => new URL(page.url()).searchParams.has("page")).toBe(false);
  // 刷新请求带排序且 offset=0；轮询等待请求落地，避免拿到刷新前的历史请求。
  await expect
    .poll(() => {
      const last = requests.at(-1)!;
      return { sort: last.searchParams.get("sort"), offset: last.searchParams.get("offset") };
    })
    .toEqual({ sort: "clickId", offset: "0" });
  expect(Date.parse(requests.at(-1)!.searchParams.get("until_iso")!)).toBeGreaterThan(Date.parse(previous));
});

test("changing page size or filters preserves the selected sort while resetting pagination", async ({ page }) => {
  const requests: URL[] = [];
  await mockClicks(page, { pageSize: 25, rows: PAGED_ROWS, requests });
  await page.goto("/reports/clicks");
  await page.getByRole("button", { name: "Sort by Click UUID", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("sort")).toBe("clickId");
  await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe("clickId");
  await page.getByRole("button", { name: /下一页|Next page/, exact: true }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await expect.poll(() => requests.at(-1)?.searchParams.get("offset")).toBe("25");
  await page.getByRole("combobox", { name: /每页条数|Items per page/ }).click();
  await page.getByRole("option", { name: "100", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("limit")).toBe("100");
  expect(requests.at(-1)!.searchParams.get("sort")).toBe("clickId");
  expect(requests.at(-1)!.searchParams.get("order")).toBe("asc");
  expect(requests.at(-1)!.searchParams.get("offset")).toBe("0");
  await page.getByTestId("filters").click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("country");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("JP");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("filters")).toContain("JP");
  expect(requests.at(-1)!.searchParams.get("sort")).toBe("clickId");
  expect(requests.at(-1)!.searchParams.get("offset")).toBe("0");
});

test("click IP cells retain the full IPv6 address", async ({ page }) => {
  const ip = "2001:db8:1234:5678:9abc:def0:1234:5678";
  await mockClicks(page, { rows: [{ ...ROWS[0], requestContext: { ip } } as FixtureRow] });
  await page.goto("/reports/clicks");
  await expect(page.getByTestId("click-table").locator('[data-col-key="ip"]')).toBeVisible();
  const ipIndex = (await headerLabels(page)).indexOf("IP");
  expect(ipIndex).toBeGreaterThanOrEqual(0);
  const cell = page.getByTestId("click-table").locator("tbody tr").first().locator("td").nth(ipIndex);
  await expect(cell).toHaveText(ip);
  expect(await cell.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test("#494 export covers every matching page, not just the visible rows", async ({ page }) => {
  const requests: URL[] = [];
  await mockClicks(page, { pageSize: 25, rows: PAGED_ROWS, requests });
  const recorded: string[] = [];
  await page.route("**/api/admin/exports**", (r) => {
    recorded.push((r.request().postDataJSON() as { content: string }).content);
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, limit: 100, rows: [] }),
    });
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __csvText: string | null };
    w.__csvText = null;
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      void blob.text().then((t) => {
        w.__csvText = t;
      });
      return orig(blob);
    };
  });
  await page.goto("/reports/clicks");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export").click()]);
  expect(download.suggestedFilename()).toBe("clicks-log-24h.csv");
  await page.waitForFunction(() => (window as unknown as { __csvText: string | null }).__csvText !== null, undefined, {
    timeout: 15_000,
  });
  const csv = await page.evaluate(() => (window as unknown as { __csvText: string | null }).__csvText);

  // 60 行（跨 3 页）全部进入 CSV，而不是屏幕上的 25 行。
  expect(parseCsv(csv ?? "")).toHaveLength(PAGED_ROWS.length + 1);
  const exportReqs = requests.filter((r) => r.searchParams.get("limit") === "200");
  expect(exportReqs.length).toBe(3);
  expect(exportReqs[0].searchParams.has("before")).toBe(false);
  expect(exportReqs[1].searchParams.get("before_id")).toBe(PAGED_ROWS[24].clickId);
  await expect(page.getByTestId("export-note")).toHaveText("Exported 60 matching row(s).");
  // 导出历史记录的是同一份全量内容；浏览位置保持不变。
  await expect.poll(() => recorded.length).toBe(1);
  expect(recorded[0].trim().split(/\r\n/)).toHaveLength(PAGED_ROWS.length + 1);
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
});

test("clicks log stays usable at 390px and has no blocking axe findings", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockClicks(page);
  await page.goto("/reports/clicks");
  await expect(page.getByTestId("click-table")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  const blocking = (await new AxeBuilder({ page }).analyze()).violations.filter(
    (item) => item.impact === "critical" || item.impact === "serious",
  );
  expect(
    blocking.map((item) => ({
      id: item.id,
      impact: item.impact,
      nodes: item.nodes.map((node) => ({ target: node.target.join(" "), html: node.html.slice(0, 160) })),
    })),
  ).toEqual([]);
});

test("clicks log follows the dark scheme", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("tc-theme", "dark"));
  await mockClicks(page);
  await page.goto("/reports/clicks");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByTestId("click-table").locator("thead th").first()).toBeVisible();
});

test("log column resize handles anchor to their own header edge", async ({ page }) => {
  await mockClicks(page);
  await page.goto("/reports/clicks");
  const th = page.getByTestId("click-table").locator('th:has([data-col-key="clickId"])');
  const handle = page.getByTestId("col-resize-clickId");
  const thBox = (await th.boundingBox())!;
  const handleBox = (await handle.boundingBox())!;
  expect(Math.abs(handleBox.x + handleBox.width - (thBox.x + thBox.width))).toBeLessThan(14);
  const before = thBox.width;
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2 + 50, handleBox.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await th.boundingBox())!.width).toBeGreaterThan(before + 40);
});

// #1541：1280 桌面（侧栏展开，内容宽 1008）页头保持单行；768 折叠快捷筛选且不横向溢出。
test("#1541 desktop 1280 toolbar stays one row with sidebar open", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  await mockClicks(page);
  await page.goto("/reports/clicks");
  await expect(page.getByTestId("click-table")).toBeVisible();
  await expect(page.getByTestId("app-sidebar")).toBeVisible();
  for (const id of [
    "filters",
    "clicks-search",
    "log-quick-date",
    "quick-filter-campaign",
    "quick-filter-offer",
    "quick-filter-country",
    "column-picker",
  ]) {
    await expect(page.getByTestId(id), id).toBeVisible();
  }
  const layout = await page.evaluate(() => {
    const header = document.querySelector("section > header") as HTMLElement;
    const kids = [...header.children].map((child) => child.getBoundingClientRect());
    const quick = document.querySelector('[data-testid="quick-filter-campaign"]') as HTMLElement;
    return {
      height: header.getBoundingClientRect().height,
      topSpread: Math.max(...kids.map((rect) => rect.top)) - Math.min(...kids.map((rect) => rect.top)),
      quickHeight: quick.getBoundingClientRect().height,
      docWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(layout.height).toBeLessThan(60);
  expect(layout.topSpread).toBeLessThan(10);
  // Mantine Select xs=30px 低于项目 36px 下限，日志快捷筛选抬到 sm（36px）。
  expect(layout.quickHeight).toBeGreaterThanOrEqual(36);
  expect(layout.docWidth).toBeLessThanOrEqual(layout.innerWidth);
});

test("#1541 tablet 768 collapses quick filters into two rows without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  await mockClicks(page);
  await page.goto("/reports/clicks");
  await expect(page.getByTestId("click-table")).toBeVisible();
  for (const id of ["filters", "clicks-search", "log-quick-date", "column-picker"]) {
    await expect(page.getByTestId(id), id).toBeVisible();
  }
  await expect(page.getByTestId("quick-filter-campaign")).toBeHidden();
  await expect(page.getByTestId("quick-filter-offer")).toBeHidden();
  await expect(page.getByTestId("quick-filter-country")).toBeHidden();
  const layout = await page.evaluate(() => {
    const header = document.querySelector("section > header") as HTMLElement;
    return {
      height: header.getBoundingClientRect().height,
      docWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  // 预期两行（h1+Filters+DateRange+Search 一行，右侧刷新/列设置一行），不折成三行以上。
  expect(layout.height).toBeGreaterThan(60);
  expect(layout.height).toBeLessThanOrEqual(96);
  expect(layout.docWidth).toBeLessThanOrEqual(layout.innerWidth);
});
