import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { parseCsv } from "../web/src/lib/csv";
import { mockEntityFallbackLists, mockNotificationsApi, seedLocale } from "./helpers";

// M6.2 Conversion log：参考 Keitaro 的转化明细列、Filters 弹层、底部游标分页与 CSV。
// 后端 SQL/游标语义由 src/routes/conversions.test.ts（真实 SQLite）覆盖；此处用路由拦截喂 fixture。

// fixture 必须逐字段匹配 GET /api/admin/conversions 的真实行契约（src/routes/conversions.ts）：
// 缺 payout 等列会让表格渲染直接抛错，等于测不到分页/筛选本身。
interface FixtureRow {
  id: number;
  conversionId: string;
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  status: "approved" | "rejected";
  statusRaw: string;
  revenue: number;
  payout: number;
  createdAt: string;
  attributed: boolean;
}

function row(
  id: number,
  conversionId: string,
  clickId: string,
  campaignId: string,
  offerId: string,
  createdAt: string,
  status: "approved" | "rejected",
  revenue: number,
  payout: number,
  attributed: boolean,
): FixtureRow {
  return {
    id,
    conversionId,
    clickId,
    campaignId,
    offerId,
    flowId: `flow-${id}`,
    landingId: null,
    sourceId: null,
    status,
    statusRaw: status === "approved" ? "sale" : "rejected",
    revenue,
    payout,
    createdAt,
    attributed,
  };
}

const ROWS: FixtureRow[] = [
  row(5, "cv5", "clk5", "camp-1", "offer-a", "2026-11-03T10:00:00.000Z", "approved", 12.5, 3.2, true),
  // cv4 与 cv5 同毫秒：游标必须用 id 兜底，否则翻页会漏行。
  row(4, "cv4", "clk4", "camp-1", "offer-b", "2026-11-03T10:00:00.000Z", "rejected", 0, 0, false),
  row(3, "cv3", "clk3", "camp-2", "offer-a", "2026-11-03T09:00:00.000Z", "approved", 8, 2, true),
  row(2, "cv2", "clk2", "camp-2", "offer-b", "2026-11-03T08:00:00.000Z", "approved", 3, 0.75, false),
  row(1, "cv1", "clk1", "camp-1", "offer-a", "2026-11-03T07:00:00.000Z", "rejected", 0, 0, false),
];

interface MockOpts {
  pageSize?: number;
  /** 数据集；默认 5 行业务 fixture。 */
  rows?: FixtureRow[];
  requests?: URL[];
}

/** 120 行分页数据集：相邻两行同毫秒，翻页必须靠 id 兜底。 */
const PAGED_ROWS: FixtureRow[] = Array.from({ length: 120 }, (_, i) =>
  row(
    120 - i,
    `cv${String(120 - i).padStart(3, "0")}`,
    `clk${120 - i}`,
    i % 2 === 0 ? "camp-1" : "camp-2",
    i % 2 === 0 ? "offer-a" : "offer-b",
    new Date(Date.UTC(2026, 10, 3, 12, 0, 0) - Math.floor(i / 2) * 60_000).toISOString(),
    i % 2 === 0 ? "approved" : "rejected",
    i % 2 === 0 ? 10 : 0,
    i % 2 === 0 ? 2.5 : 0,
    i % 2 === 0,
  ),
);

/** 与后端 (created_at DESC, id DESC) + 复合游标语义一致。 */
async function mockConversions(page: Page, opts: MockOpts = {}) {
  await seedLocale(page);
  await mockNotificationsApi(page);
  await mockEntityFallbackLists(page);
  await page.route("**/api/admin/campaigns/*", (route) =>
    route.fulfill({ json: { ok: true, row: { id: "camp-1", name: "Campaign One" } } }),
  );
  const pageSize = opts.pageSize ?? 25; // #41：UI 默认每页 25，与 Clicks log 对齐
  const data = opts.rows ?? ROWS;
  await page.route("**/api/admin/conversions**", async (route) => {
    const url = new URL(route.request().url());
    opts.requests?.push(url);
    let rows = [...data];
    const campaign = url.searchParams.get("campaign_id");
    const offer = url.searchParams.get("offer_id");
    const status = url.searchParams.get("status");
    const conversionId = url.searchParams.get("conversion_id");
    const q = url.searchParams.get("q")?.toLowerCase();
    if (campaign) rows = rows.filter((r) => r.campaignId === campaign);
    if (offer) rows = rows.filter((r) => r.offerId === offer);
    if (status) rows = rows.filter((r) => r.status === status);
    if (conversionId) rows = rows.filter((r) => r.conversionId === conversionId);
    if (q) rows = rows.filter((r) => r.conversionId.toLowerCase().includes(q));
    const filters = JSON.parse(url.searchParams.get("filters") ?? "[]") as Array<{
      field: keyof FixtureRow;
      operator: string;
      values: string[];
    }>;
    for (const filter of filters) {
      if (filter.operator === "EQUALS") rows = rows.filter((r) => String(r[filter.field]) === filter.values[0]);
    }
    const sort = url.searchParams.get("sort");
    const order = url.searchParams.get("order") === "asc" ? 1 : -1;
    const offset = Number(url.searchParams.get("offset") ?? "0");
    if (sort === "revenue") {
      rows.sort(
        (a, b) =>
          (a.revenue - b.revenue) * order || a.createdAt.localeCompare(b.createdAt) * order || (a.id - b.id) * order,
      );
    }

    const before = url.searchParams.get("before");
    const beforeId = Number(url.searchParams.get("before_id"));
    if (!sort && before && Number.isFinite(beforeId)) {
      rows = rows.filter((r) => r.createdAt < before || (r.createdAt === before && r.id < beforeId));
    }
    const slice = sort ? rows.slice(offset, offset + pageSize) : rows.slice(0, pageSize);
    const hasMore = sort ? offset + slice.length < rows.length : rows.length > pageSize;
    const tail = slice[slice.length - 1];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        since: url.searchParams.get("since_iso") ?? "",
        limit: pageSize,
        rows: slice,
        next_before: hasMore ? (tail?.createdAt ?? null) : null,
        next_before_id: hasMore ? (tail?.id ?? null) : null,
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
  (await page.getByTestId("conversion-table").locator("thead th").allInnerTexts()).map((h) =>
    h.replace("⠿", "").trim(),
  );

test("renders the 10 default columns with Click UUID and visitor context status", async ({ page }) => {
  const errors = collectErrors(page);
  await mockConversions(page);

  await page.goto("/reports/conversions");
  await expect(page.getByRole("heading", { name: "Conversions log", exact: true })).toBeVisible();
  expect(await headerLabels(page)).toEqual([
    "Transaction ID (tid)",
    "Click UUID",
    // #1549：en-US 下 `log.col.campaignId` 本地化标签为 "Camp. ID"（点击日志同名列的既有文案）。
    "Camp. ID",
    "Landing page",
    "Offer",
    "Source",
    "Date and time",
    "Revenue",
    "Conversion type",
    "Visitor context",
  ]);
  // Click UUID 显示原始点击标识，与联盟交易 tid 区分。
  const first = page.getByTestId("conversion-table").locator("tbody tr").first();
  await expect(first.locator("td").nth(1)).toHaveText(ROWS[0].clickId);
  const eventId = first.getByRole("button", { name: "View conversion details cv5", exact: true });
  await expect(eventId).toBeVisible();
  await expect(eventId).toHaveText("cv5");

  expect(errors).toEqual([]);
});

test("conversion log defaults to a seven-day request window", async ({ page }) => {
  const requests: URL[] = [];
  await mockConversions(page, { requests });

  await page.goto("/reports/conversions");
  await expect(page.getByRole("heading", { name: "Conversions log", exact: true })).toBeVisible();
  await expect(page.getByTestId("conversion-table")).toBeVisible();
  await expect(page.getByRole("button", { name: "View conversion details cv5", exact: true })).toBeVisible();

  const request = requests[0];
  expect(request).toBeDefined();
  const since = Date.parse(request.searchParams.get("since_iso") ?? "");
  const until = Date.parse(request.searchParams.get("until_iso") ?? "");
  expect(Number.isFinite(since)).toBe(true);
  expect(Number.isFinite(until)).toBe(true);
  expect(until - since).toBe(7 * 24 * 60 * 60 * 1000);
});

test("cursor pagination moves back and forward without dropping rows", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockConversions(page, { pageSize: 25, rows: PAGED_ROWS, requests });

  await page.goto("/reports/conversions");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");

  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  // 第二页请求带复合游标：第 25/26 行同毫秒，必须靠 id 才能不漏掉后者。
  const second = requests[1];
  expect(second.searchParams.get("before")).toBe(PAGED_ROWS[24].createdAt);
  expect(second.searchParams.get("before_id")).toBe(String(PAGED_ROWS[24].id));
  const secondPageId = page
    .getByTestId("conversion-table")
    .getByRole("button", { name: `View conversion details ${PAGED_ROWS[25].conversionId}`, exact: true });
  await expect(secondPageId).toBeVisible();
  await expect(secondPageId).toHaveText(PAGED_ROWS[25].conversionId);

  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("51–75"); // 120 行 ÷ 25 = 5 页
  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("76–100");
  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("101–120");
  await expect(page.getByRole("button", { name: /下一页|Next page/ })).toBeDisabled(); // 真末页

  await page.getByRole("button", { name: /上一页|Previous page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("76–100");

  expect(errors).toEqual([]);
});

test("browser back and forward restore conversion cursor pages", async ({ page }) => {
  const requests: URL[] = [];
  await mockConversions(page, { pageSize: 25, rows: PAGED_ROWS, requests });
  await page.goto("/reports/conversions");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");

  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");

  await page.goBack();
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await expect.poll(() => new URL(page.url()).searchParams.has("page")).toBe(false);

  await page.goForward();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");
  expect(requests.at(-1)?.searchParams.get("before_id")).toBe(String(PAGED_ROWS[24].id));
});

test("changing conversion sort on a later cursor page resets pagination", async ({ page }) => {
  const requests: URL[] = [];
  await mockConversions(page, { rows: PAGED_ROWS, requests });
  await page.goto("/reports/conversions");
  await expect(page.getByTestId("conversion-table")).toBeVisible();

  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");
  await expect.poll(() => requests.at(-1)?.searchParams.has("before")).toBe(true);

  await page.getByRole("button", { name: "Sort by Revenue" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("sort")).toBe("revenue");
  await expect.poll(() => new URL(page.url()).searchParams.has("page")).toBe(false);
  await expect.poll(() => new URL(page.url()).searchParams.has("cursors")).toBe(false);
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe("revenue");
  const sortedFirst = [...PAGED_ROWS].sort(
    (a, b) => a.revenue - b.revenue || a.createdAt.localeCompare(b.createdAt) || a.id - b.id,
  )[0];
  await expect(
    page.getByRole("button", { name: `View conversion details ${sortedFirst.conversionId}`, exact: true }),
  ).toBeVisible();
  expect(requests.at(-1)?.searchParams.get("offset")).toBeNull();
  expect(requests.at(-1)?.searchParams.has("before")).toBe(false);
});

test("sorted conversion pages restore after reload and browser history navigation", async ({ page }) => {
  const requests: URL[] = [];
  await mockConversions(page, { rows: PAGED_ROWS, requests });
  await page.goto("/reports/conversions");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await page.getByRole("button", { name: "Sort by Revenue" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("sort")).toBe("revenue");

  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await expect.poll(() => requests.at(-1)?.searchParams.get("offset")).toBe("25");
  await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");
  const sortedRows = [...PAGED_ROWS].sort(
    (a, b) => a.revenue - b.revenue || a.createdAt.localeCompare(b.createdAt) || a.id - b.id,
  );
  const secondSortedId = sortedRows[25].conversionId;
  const secondPageEventId = page.getByRole("button", {
    name: `View conversion details ${secondSortedId}`,
    exact: true,
  });
  await expect(secondPageEventId).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  expect(requests.at(-1)?.searchParams.get("offset")).toBe("25");
  await expect(secondPageEventId).toBeVisible();

  await page.goBack();
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await page.goForward();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await expect(secondPageEventId).toBeVisible();
  expect(new URL(page.url()).searchParams.get("sort")).toBe("revenue");
  expect(new URL(page.url()).searchParams.get("page")).toBe("1");
});

test("#1538 conversion search joins the URL query, resets the cursor page and drives exports", async ({ page }) => {
  const requests: URL[] = [];
  await mockConversions(page, { pageSize: 25, rows: PAGED_ROWS, requests });
  await page.route("**/api/admin/exports**", (route) => route.fulfill({ json: { ok: true, limit: 100, rows: [] } }));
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
  const input = page.getByTestId("conversions-search");
  const table = page.getByTestId("conversion-table");

  await page.goto("/reports/conversions");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");

  await input.fill("cv120");
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("cv120");
  expect(new URL(page.url()).searchParams.has("page")).toBe(false);
  expect(new URL(page.url()).searchParams.has("cursors")).toBe(false);
  await expect(page.getByTestId("page-range")).toHaveText("1–1");
  await expect
    .poll(() => requests.some((url) => url.searchParams.get("q") === "cv120" && !url.searchParams.has("before")))
    .toBe(true);

  await page.reload();
  await expect(input).toHaveValue("cv120");
  await page.goBack();
  await expect(page.getByTestId("page-range")).toHaveText("26–50");
  await expect(input).toHaveValue("");
  await page.goForward();
  await expect(page.getByTestId("page-range")).toHaveText("1–1");
  await expect(input).toHaveValue("cv120");

  await Promise.all([page.waitForEvent("download"), page.getByTestId("export").click()]);
  await page.waitForFunction(() => (window as unknown as { __csvText: string | null }).__csvText !== null);
  const csv = await page.evaluate(() => (window as unknown as { __csvText: string | null }).__csvText);
  const csvRows = parseCsv(csv ?? "");
  expect(csvRows[0].length).toBeGreaterThan(1);
  expect(csvRows.slice(1).map((row) => row[0])).toEqual(["cv120"]);
  const exportRequests = requests.filter((url) => url.searchParams.get("limit") === "200");
  expect(exportRequests.length).toBeGreaterThan(0);
  expect(exportRequests.every((url) => url.searchParams.get("q") === "cv120")).toBe(true);

  await input.fill("no-such-conversion");
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("no-such-conversion");
  await expect(table).toContainText("No conversions match the current query");
  await page.getByTestId("clear-search").click();
  await expect.poll(() => new URL(page.url()).searchParams.has("q")).toBe(false);
  await expect(input).toHaveValue("");
  await expect(table.locator("tbody tr").first()).toBeVisible();
});

test("malformed context snapshot cursor resets conversions to the first page", async ({ page }) => {
  const requests: URL[] = [];
  await mockConversions(page, { requests });
  const malformedCursor = encodeURIComponent(
    JSON.stringify([null, { before: "2026-11-03T09:00:00Z", beforeId: 42, contextSnapshotIso: "bad" }]),
  );

  await page.goto(`/reports/conversions?page=1&cursors=${malformedCursor}`);
  await expect(page.getByTestId("page-range")).toHaveText("1–5");
  await expect.poll(() => new URL(page.url()).searchParams.has("page")).toBe(false);
  expect(requests.at(-1)?.searchParams.has("before")).toBe(false);
  expect(requests.at(-1)?.searchParams.get("context_snapshot_iso")).not.toBe("bad");
});

test("conversion cursors without an ID reset to the first page", async ({ page }) => {
  const requests: URL[] = [];
  await mockConversions(page, { requests });
  const malformedCursor = encodeURIComponent(JSON.stringify([null, { before: "2026-11-03T09:00:00Z" }]));

  await page.goto(`/reports/conversions?page=1&cursors=${malformedCursor}`);
  await expect(page.getByTestId("page-range")).toHaveText("1–5");
  await expect.poll(() => new URL(page.url()).searchParams.has("page")).toBe(false);
  expect(requests.at(-1)?.searchParams.has("before")).toBe(false);
  expect(requests.at(-1)?.searchParams.has("before_id")).toBe(false);
});

test("Filters modal sends status and campaign to the API", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockConversions(page, { requests });
  await page.route("**/api/admin/campaigns?**", (route) =>
    route.fulfill({ json: { ok: true, rows: [{ id: "camp-1", name: "Campaign One" }], total: 1 } }),
  );

  await page.goto("/reports/conversions");
  await expect(page.getByTestId("page-range")).toHaveText("1–5");

  await page.getByTestId("filters").click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("status");
  await dialog.getByLabel("Filter value 1", { exact: true }).selectOption("rejected");
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 2", { exact: true }).selectOption("campaignId");
  await dialog.getByLabel("Filter value 2", { exact: true }).selectOption("camp-1");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();

  await expect(page.getByTestId("page-range")).toHaveText("1–2");
  await expect(
    page.getByTestId("conversion-table").getByRole("button", { name: "View conversion details cv5", exact: true }),
  ).toHaveCount(0);
  const last = requests[requests.length - 1];
  expect(JSON.parse(last.searchParams.get("filters")!)).toEqual([
    { field: "status", operator: "EQUALS", values: ["rejected"] },
    { field: "campaignId", operator: "EQUALS", values: ["camp-1"] },
  ]);

  // Reset 只清草稿，Apply 后才生效。
  await page.getByTestId("filters").click();
  await page.getByRole("dialog", { name: "Filters" }).getByRole("button", { name: "Reset filters" }).click();
  await page.getByRole("dialog", { name: "Filters" }).getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByTestId("page-range")).toHaveText("1–5");

  expect(errors).toEqual([]);
});

test("conversion selector includes shared dimensions and persists optional columns", async ({ page }) => {
  await mockConversions(page);
  await page.goto("/reports/conversions");
  await page.getByTestId("column-picker").click();
  const search = page.getByTestId("column-search");
  await search.fill("Sub ID 10");
  await page.getByTestId("col-toggle-subId10").check();
  await search.fill("Flow ID");
  // flowId 与 flowEntityId 在 en-US 下都显示为 "Flow ID"；用稳定 testid 精确选中 flowEntityId。
  await page.getByTestId("col-toggle-flowEntityId").check();
  await page.reload();
  const table = page.getByTestId("conversion-table");
  await expect(table.locator('[data-col-key="subId10"]')).toBeVisible();
  await expect(table.locator('[data-col-key="flowEntityId"]')).toBeVisible();
  await expect(table.locator("tbody tr").first()).toContainText("flow-5");
  await page.getByTestId("column-picker").click();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(table.locator("thead th")).toHaveCount(10);
});

test("CSV header matches visible columns and row count", async ({ page }, testInfo) => {
  // CI-4（#77）：远程（CF Preview）多 worker 下 blob 回填与导航竞态更慢，本地 30s 余量不够——45s + 显式 15s。
  testInfo.setTimeout(45_000);
  const errors = collectErrors(page);
  await mockConversions(page);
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

  await page.goto("/reports/conversions");
  await expect(page.getByTestId("conversion-table").locator("thead th").first()).toBeVisible();
  const headers = await headerLabels(page);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export").click()]);
  expect(download.suggestedFilename()).toBe("conversions-log-7d.csv");

  await page.waitForFunction(() => (window as unknown as { __csvText: string | null }).__csvText !== null, undefined, {
    timeout: 15_000,
  });
  // CI-4（#77）：远程（CF Preview）下 blob.text() 回填与页面导航竞态，
  // waitForFunction 成立后 evaluate 前导航会摧毁执行上下文——导出后本页无导航，重试一次即可。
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
  // #1549：CSV 表头固定使用规范英文源 label（机器消费/服务端导出对齐），屏幕列名按 locale 本地化；
  // 目前只有 campaignId 在 en-US 下屏幕显示 "Camp. ID"、CSV 保留 "Campaign"。
  expect(parsed[0]).toEqual(headers.map((label) => (label === "Camp. ID" ? "Campaign" : label)));
  expect(parsed).toHaveLength(ROWS.length + 1);
  expect(errors).toEqual([]);
});

test("#494 conversion export reuses the page's server sort-key mapping", async ({ page }) => {
  const requests: URL[] = [];
  await mockConversions(page, { requests });
  await page.route("**/api/admin/exports**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        row: { id: "1", file_name: "conversions-log-24h.csv", format: "csv", size_bytes: 1, created_at: "" },
      }),
    }),
  );

  // UI 列键 unique → 服务端 isUnique：直接透传会 400，导出必须与页面查询同一映射。
  await page.goto("/reports/conversions?sort=unique&order=asc");
  await expect(page.getByTestId("page-range")).toHaveText("1–5");
  await Promise.all([page.waitForEvent("download"), page.getByTestId("export").click()]);
  await expect
    .poll(
      () =>
        requests
          .filter((r) => r.searchParams.get("limit") === "200")
          .at(-1)
          ?.searchParams.get("sort") ?? null,
    )
    .toBe("isUnique");

  // UI 列键 status → 服务端 conversionType：屏幕按 conversion_type 排序，导出必须同序。
  requests.length = 0;
  await page.goto("/reports/conversions?sort=status&order=asc");
  await expect(page.getByTestId("page-range")).toHaveText("1–5");
  await Promise.all([page.waitForEvent("download"), page.getByTestId("export").click()]);
  await expect
    .poll(
      () =>
        requests
          .filter((r) => r.searchParams.get("limit") === "200")
          .at(-1)
          ?.searchParams.get("sort") ?? null,
    )
    .toBe("conversionType");
});

test("#494 export covers every matching page, not just the visible rows", async ({ page }) => {
  const requests: URL[] = [];
  await mockConversions(page, { pageSize: 25, rows: PAGED_ROWS, requests });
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
  await page.goto("/reports/conversions");
  await expect(page.getByTestId("page-range")).toHaveText("1–25");

  const [_download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export").click()]);
  await page.waitForFunction(() => (window as unknown as { __csvText: string | null }).__csvText !== null, undefined, {
    timeout: 15_000,
  });
  const csv = await page.evaluate(() => (window as unknown as { __csvText: string | null }).__csvText);

  // 120 行（跨 5 页）全部进入 CSV。
  expect(parseCsv(csv ?? "")).toHaveLength(PAGED_ROWS.length + 1);
  const exportReqs = requests.filter((r) => r.searchParams.get("limit") === "200");
  expect(exportReqs.length).toBe(5);
  expect(exportReqs[0].searchParams.has("before")).toBe(false);
  await expect(page.getByTestId("export-note")).toHaveText("Exported 120 matching row(s).");
  await expect.poll(() => recorded.length).toBe(1);
  expect(recorded[0].trim().split(/\r\n/)).toHaveLength(PAGED_ROWS.length + 1);
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
});

test("conversions log stays usable at 390px and has no blocking axe findings", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockConversions(page);
  await page.goto("/reports/conversions");
  await expect(page.getByTestId("conversion-table")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  const blocking = (await new AxeBuilder({ page }).analyze()).violations.filter(
    (item) => item.impact === "critical" || item.impact === "serious",
  );
  expect(blocking.map((item) => ({ id: item.id, nodes: item.nodes.map((node) => node.target.join(" ")) }))).toEqual([]);
});

test("conversions log follows the dark scheme", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("tc-theme", "dark"));
  await mockConversions(page);
  await page.goto("/reports/conversions");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByTestId("conversion-table").locator("thead th").first()).toBeVisible();
});
