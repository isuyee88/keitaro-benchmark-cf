import { test, expect, type Page } from "@playwright/test";

// M4.1 Conversion log：D1 转化明细 UI 契约——复合游标分页、筛选透传、CSV 与表头一致。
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
  attributed: boolean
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
  requests?: URL[];
}

/** 与后端 (created_at DESC, id DESC) + 复合游标语义一致。 */
async function mockConversions(page: Page, opts: MockOpts = {}) {
  const pageSize = opts.pageSize ?? 50;
  await page.route("**/api/admin/conversions**", async (route) => {
    const url = new URL(route.request().url());
    opts.requests?.push(url);
    let rows = [...ROWS];
    const campaign = url.searchParams.get("campaign_id");
    const offer = url.searchParams.get("offer_id");
    const status = url.searchParams.get("status");
    const conversionId = url.searchParams.get("conversion_id");
    if (campaign) rows = rows.filter((r) => r.campaignId === campaign);
    if (offer) rows = rows.filter((r) => r.offerId === offer);
    if (status) rows = rows.filter((r) => r.status === status);
    if (conversionId) rows = rows.filter((r) => r.conversionId === conversionId);
    const before = url.searchParams.get("before");
    const beforeId = Number(url.searchParams.get("before_id"));
    if (before && Number.isFinite(beforeId)) {
      rows = rows.filter((r) => r.createdAt < before || (r.createdAt === before && r.id < beforeId));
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
        next_before: hasMore ? tail?.createdAt ?? null : null,
        next_before_id: hasMore ? tail?.id ?? null : null,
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

test("cursor pagination loads every conversion exactly once and stops at the end", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockConversions(page, { pageSize: 2, requests });

  await page.goto("/reports/conversions");
  await expect(page.getByRole("heading", { name: "Conversion log", exact: true })).toBeVisible();
  await expect(page.getByText("已加载 2 条")).toBeVisible();

  await page.getByRole("button", { name: "加载更多" }).click();
  await expect(page.getByText("已加载 4 条")).toBeVisible();
  // 第二页请求带复合游标：cv4/cv5 同毫秒，必须靠 id 才能不漏 cv4。
  expect(requests[1].searchParams.get("before")).toBe("2026-11-03T10:00:00.000Z");
  expect(requests[1].searchParams.get("before_id")).toBe("4");
  await expect(page.getByRole("cell", { name: "cv4", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "加载更多" }).click();
  await expect(page.getByText("已加载 5 条")).toBeVisible();
  await expect(page.getByRole("button", { name: "没有更多" })).toBeDisabled();

  const bodyText = await page.getByTestId("conversion-table").locator("tbody").innerText();
  for (const r of ROWS) expect(bodyText.split(r.conversionId).length - 1).toBe(1);

  expect(errors).toEqual([]);
});

test("filters travel to the API and narrow the table", async ({ page }) => {
  const errors = collectErrors(page);
  const requests: URL[] = [];
  await mockConversions(page, { requests });

  await page.goto("/reports/conversions");
  await expect(page.getByText("已加载 5 条")).toBeVisible();

  await page.getByLabel("状态筛选").selectOption("rejected");
  await page.getByLabel("Campaign 筛选").fill("camp-1");
  await page.getByRole("button", { name: "应用筛选" }).click();

  await expect(page.getByText("已加载 2 条")).toBeVisible();
  await expect(page.getByRole("cell", { name: "cv5", exact: true })).toHaveCount(0);
  const last = requests[requests.length - 1];
  expect(last.searchParams.get("status")).toBe("rejected");
  expect(last.searchParams.get("campaign_id")).toBe("camp-1");

  await page.getByRole("button", { name: "重置" }).click();
  await expect(page.getByText("已加载 5 条")).toBeVisible();
  expect(errors).toEqual([]);
});

test("CSV header matches visible columns and row count", async ({ page }) => {
  const errors = collectErrors(page);
  await mockConversions(page);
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
  const headers = await page.getByTestId("conversion-table").locator("thead th").allInnerTexts();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "导出 CSV" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("conversions-7d.csv");

  await page.waitForFunction(() => (window as unknown as { __csvText: string | null }).__csvText !== null);
  const csv = await page.evaluate(() => (window as unknown as { __csvText: string | null }).__csvText);
  const csvHeader = (csv ?? "").split("\n")[0].split(",");
  expect(csvHeader).toEqual(headers.map((h) => h.trim()));
  expect((csv ?? "").split("\n")).toHaveLength(ROWS.length + 1);
  expect(errors).toEqual([]);
});
