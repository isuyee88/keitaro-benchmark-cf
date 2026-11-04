import { test, expect, type Page } from "@playwright/test";

// FE3 Click log：G6 明细端点的 UI 契约——游标分页不重不漏、过滤透传、列开关持久化、CSV 与表头一致。
// 后端 SQL/游标语义由 src/routes/clicks.test.ts 覆盖；此处用路由拦截喂确定性 fixture。

interface FixtureRow {
  ts: string;
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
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
].map(([ts, clickId, country, offerId, isUnique]) => ({
  ts: ts as string,
  clickId: clickId as string,
  campaignId: "camp-1",
  offerId: offerId as string,
  flowId: null,
  landingId: null,
  sourceId: null,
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
  requests?: URL[];
}

/** 按 (before, before_id)/country 过滤并模拟 limit+1 截断，与 G6 端点复合游标语义一致。 */
async function mockClicks(page: Page, opts: MockOpts = {}) {
  const pageSize = opts.pageSize ?? 50;
  await page.route("**/api/admin/clicks**", async (route) => {
    const url = new URL(route.request().url());
    opts.requests?.push(url);
    const before = url.searchParams.get("before");
    const beforeId = url.searchParams.get("before_id");
    const country = url.searchParams.get("country");
    let rows = ROWS;
    if (country) rows = rows.filter((r) => r.country === country);
    if (before) {
      rows = rows.filter((r) => r.ts < before || (r.ts === before && beforeId != null && r.clickId < beforeId));
    }
    const slice = rows.slice(0, pageSize);
    const hasMore = rows.length > pageSize;
    const tail = slice[slice.length - 1];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        since: url.searchParams.get("since_iso") ?? "",
        limit: pageSize,
        rows: slice,
        next_before: hasMore ? tail?.ts ?? null : null,
        next_before_id: hasMore ? tail?.clickId ?? null : null,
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

test("cursor pagination loads every row exactly once and stops at the end", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockClicks(page, { pageSize: 2, requests });

  await page.goto("/reports/clicks");
  await expect(page.getByRole("heading", { name: "Click log", exact: true })).toBeVisible();
  await expect(page.getByText("已加载 2 条")).toBeVisible();

  await page.getByRole("button", { name: "加载更多" }).click();
  await expect(page.getByText("已加载 4 条")).toBeVisible();
  // 第二页请求带复合游标：c3 与 c2 同秒，必须靠 clickId 才能不漏掉 c2
  expect(requests[1].searchParams.get("before")).toBe("2026-11-03T09:00:00Z");
  expect(requests[1].searchParams.get("before_id")).toBe("c3");
  await expect(page.getByRole("cell", { name: "c2", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "加载更多" }).click();
  await expect(page.getByText("已加载 5 条")).toBeVisible();
  await expect(page.getByRole("button", { name: "没有更多" })).toBeDisabled();

  // 不重不漏：5 个 clickId 各出现一次
  const bodyText = await page.getByTestId("click-table").locator("tbody").innerText();
  for (const r of ROWS) expect(bodyText.split(r.clickId).length - 1).toBe(1);

  expect(errors).toEqual([]);
});

test("filters travel to the API and narrow the table", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockClicks(page, { requests });

  await page.goto("/reports/clicks");
  await expect(page.getByText("已加载 5 条")).toBeVisible();

  await page.getByLabel("国家 筛选").fill("US");
  await page.getByRole("button", { name: "应用筛选" }).click();

  await expect(page.getByText("已加载 3 条")).toBeVisible();
  await expect(page.getByRole("cell", { name: "JP", exact: true })).toHaveCount(0);
  const last = requests[requests.length - 1];
  expect(last.searchParams.get("country")).toBe("US");

  await page.getByRole("button", { name: "重置" }).click();
  await expect(page.getByText("已加载 5 条")).toBeVisible();

  expect(errors).toEqual([]);
});

test("column toggle persists in localStorage across reloads", async ({ page }) => {
  const errors = collectErrors(page);
  await mockClicks(page);

  await page.goto("/reports/clicks");
  await expect(page.getByRole("button", { name: "按 国家 排序" })).toBeVisible();

  await page.getByText("显示列（13/13）").click();
  await page.getByRole("checkbox", { name: "国家", exact: true }).uncheck();
  await expect(page.getByRole("button", { name: "按 国家 排序" })).toHaveCount(0);
  await expect(page.getByText("显示列（12/13）")).toBeVisible();

  await page.reload();
  await expect(page.getByTestId("click-table").locator("tbody tr").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "按 国家 排序" })).toHaveCount(0);
  await expect(page.getByText("显示列（12/13）")).toBeVisible();

  expect(errors).toEqual([]);
});

test("CSV header matches the visible table columns", async ({ page }) => {
  const errors = collectErrors(page);
  await mockClicks(page);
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
  // 路由级 lazy：等表头真正渲染后再采样，避免 chunk 未到时拿到空数组。
  await expect(page.getByTestId("click-table").locator("thead th").first()).toBeVisible();
  const headers = await page.getByTestId("click-table").locator("thead th").allInnerTexts();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "导出 CSV" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("clicks-24h.csv");

  await page.waitForFunction(() => (window as unknown as { __csvText: string | null }).__csvText !== null);
  const csv = await page.evaluate(() => (window as unknown as { __csvText: string | null }).__csvText);
  const csvHeader = (csv ?? "").split("\n")[0].split(",");
  expect(csvHeader).toEqual(headers.map((h) => h.trim()));
  expect((csv ?? "").split("\n")).toHaveLength(ROWS.length + 1);

  expect(errors).toEqual([]);
});

test("sorting toggles direction without dropping rows", async ({ page }) => {
  const errors = collectErrors(page);
  await mockClicks(page);

  await page.goto("/reports/clicks");
  await expect(page.getByText("已加载 5 条")).toBeVisible();

  await page.getByRole("button", { name: "按 时间 排序" }).click();
  await expect(page.getByTestId("click-table").locator("tbody tr").first()).toContainText("c5");
  await page.getByRole("button", { name: "按 时间 排序" }).click();
  await expect(page.getByTestId("click-table").locator("tbody tr").first()).toContainText("c1");
  await expect(page.getByText("已加载 5 条")).toBeVisible();

  expect(errors).toEqual([]);
});
