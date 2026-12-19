import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { mockEditorApi } from "./entity-editor-helpers";

interface Row {
  id: string;
  name: string;
  state: string;
  default_source_id: string;
  group_name: string;
  clicks?: number;
}

const ROWS: Row[] = Array.from({ length: 60 }, (_, index) => ({
  id: String(index + 1),
  name:
    index === 0
      ? "landing-compat-prepare-df72f364b921e7526a9f-inactiveCampaign"
      : `Campaign ${String(index + 1).padStart(2, "0")}`,
  state: index % 2 === 0 ? "active" : "inactive",
  default_source_id: index % 3 === 0 ? "7" : "8",
  group_name: index % 4 === 0 ? "Group A" : "Group B",
}));

const SOURCES = [
  { id: "7", name: "Source Seven" },
  { id: "8", name: "Source Eight" },
];
const GROUPS = [
  { id: "1", name: "Group A" },
  { id: "2", name: "Group B" },
];
// #486：Campaigns 列表随行投影的 flow_count（服务端权威；目录读取已移除）。
const FLOW_PROJECTION = new Map([
  ["1", 1],
  ["2", 300],
]);

async function mockApi(page: Page) {
  const listRequests: URL[] = [];
  const duplicateBodies: unknown[] = [];
  const exportBodies: unknown[] = [];
  const bulkBodies: unknown[] = [];

  // Catch-all first (Playwright routes are LIFO; specifics below win).
  await page.route("**/api/**", (route) =>
    route.fulfill({ json: { ok: true, rows: [], total: 0, settings: {}, assets: { logo: null, favicon: null } } }),
  );
  await page.route("**/api/branding**", (route) => route.fulfill({ json: { ok: true, logo: null, favicon: null } }));
  await page.route("**/api/admin/branding**", (route) =>
    route.fulfill({ json: { ok: true, assets: { logo: null, favicon: null }, limits: {} } }),
  );
  await page.route("**/api/health", (route) =>
    route.fulfill({ json: { ok: true, status: "ok", environment: "test", db: "ok", version: "test" } }),
  );
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator" } }),
  );

  await page.route("**/api/admin/sources?**", (route) =>
    route.fulfill({ json: { ok: true, rows: SOURCES, total: SOURCES.length } }),
  );
  await page.route("**/api/admin/groups?**", (route) =>
    route.fulfill({ json: { ok: true, rows: GROUPS, total: GROUPS.length } }),
  );
  await page.route("**/api/admin/flows?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        total: 3,
        rows: [
          // Membership comes from campaign_ids (associations); campaign_id is only the mirror.
          { id: "f1", campaign_id: "1", campaign_ids: ["1"], name: "Flow 1" },
          { id: "f2", campaign_id: "1", campaign_ids: ["1", "2"], name: "Flow 2" },
          { id: "f3", campaign_id: "2", campaign_ids: ["2"], name: "Flow 3" },
        ],
      },
    }),
  );
  await page.route("**/api/report/over**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        rows: ROWS.slice(0, 3).map((row, index) => ({
          campaignId: row.id,
          clicks: 10 + index,
          uniques: 3 + index,
          conversions: 2,
          revenue: 12.5,
          cost: 5,
          profit: 7.5,
          roi: 1.5,
          cr: 0.2,
          epc: 1.25,
          payout: 12.5,
          sales: 1,
          leads: 1,
          rejected: 0,
        })),
      },
    }),
  );

  await page.route(/\/api\/admin\/campaigns(\?|$)/, (route) => {
    const method = route.request().method();
    if (method === "POST") {
      duplicateBodies.push(route.request().postDataJSON());
      return route.fulfill({
        status: 201,
        json: { ok: true, row: { id: "101", name: "Campaign copy", state: "inactive" } },
      });
    }
    if (method !== "GET") return route.fallback();
    const url = new URL(route.request().url());
    listRequests.push(url);
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const state = url.searchParams.get("state") ?? "";
    const group = url.searchParams.get("group") ?? "";
    const source = url.searchParams.get("source") ?? "";
    const limit = Number(url.searchParams.get("limit") ?? 25);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const filtered = ROWS.filter(
      (row) =>
        (!q || row.name.toLowerCase().includes(q)) &&
        (!state || row.state === state) &&
        (!group || row.group_name === group) &&
        (!source || row.default_source_id === source),
    );
    const pageRows = filtered.slice(offset, offset + limit);
    if (url.searchParams.get("include_flow_counts") === "1") {
      for (const row of pageRows) {
        // 真实 0 也随成功查询下发；本 fixture 只给部分行配计数。
        (row as Row & { flow_count?: number }).flow_count = FLOW_PROJECTION.get(String(row.id)) ?? 0;
      }
    }
    return route.fulfill({
      json: { ok: true, total: filtered.length, rows: pageRows },
    });
  });

  await page.route("**/api/admin/tracking-links", (route) =>
    route.fulfill({
      json: { ok: true, url: "https://t.demo.example/c/1", token: null, campaignId: "1", offerId: "", issuedAt: "" },
    }),
  );
  await page.route("**/api/admin/campaigns/bulk-group", (route) => {
    bulkBodies.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, updated: 1, failed: [] } });
  });
  await page.route("**/api/admin/exports", (route) => {
    if (route.request().method() === "POST") {
      exportBodies.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { ok: true, row: { id: "1", file_name: "campaigns.csv" } } });
    }
    return route.fulfill({ json: { ok: true, rows: [], total: 0 } });
  });

  return { listRequests, duplicateBodies, exportBodies, bulkBodies };
}

test.describe("campaigns page", () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page);
  });

  test("Toolbar exposes create, groups, search, filters, date, refresh, columns and export", async ({ page }) => {
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-create")).toHaveAttribute("href", "/campaigns/new");
    await expect(page.getByTestId("campaigns-groups")).toHaveAttribute("href", "/groups");
    await expect(page.getByTestId("campaigns-search")).toBeVisible();
    await expect(page.getByTestId("campaigns-filter-state")).toBeVisible();
    await expect(page.getByTestId("campaigns-filter-group")).toBeVisible();
    await expect(page.getByTestId("campaigns-filter-source")).toBeVisible();
    await expect(page.getByTestId("campaigns-date-range")).toBeVisible();
    await expect(page.getByTestId("campaigns-refresh")).toBeVisible();
    await expect(page.getByTestId("campaigns-columns")).toBeVisible();
    await expect(page.getByTestId("campaigns-export")).toBeVisible();
  });

  test("Search updates the request and survives reload via URL", async ({ page }) => {
    const { listRequests } = await mockApi(page);
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
    await page.getByTestId("campaigns-search").getByRole("textbox").fill("Campaign 12");
    await expect.poll(() => listRequests.some((url) => url.searchParams.get("q") === "Campaign 12")).toBe(true);
    await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("Campaign 12");
    await page.reload();
    await expect(page.getByTestId("campaigns-search").getByRole("textbox")).toHaveValue("Campaign 12");
    await expect(page.getByTestId("campaigns-table")).toContainText("Campaign 12");
  });

  test("State, group and source filters are reflected in the URL", async ({ page }) => {
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-filter-state").getByRole("combobox").click();
    await page.getByRole("option", { name: "启用", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("state")).toBe("active");

    await page.getByTestId("campaigns-filter-group").getByRole("combobox").click();
    await page.getByRole("option", { name: "Group A", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("group")).toBe("Group A");

    await page.getByTestId("campaigns-filter-source").getByRole("combobox").click();
    await page.getByRole("option", { name: "Source Seven", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("source")).toBe("7");
  });
});
test.describe("campaigns page table", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
  });

  test("renders the campaign column catalog and metric values", async ({ page }) => {
    const headers = (await page.getByTestId("campaigns-table").locator("thead th").allTextContents())
      .map((text) => text.trim())
      .filter(Boolean);
    expect(headers).toEqual([
      "Name",
      "ID",
      "Source",
      "Clicks",
      "Conv.",
      "Revenue (confirmed)",
      "Cost",
      "Profit/Loss (confirmed)",
      "ROI (confirmed)",
      "Group",
    ]);
    const firstRow = page.getByTestId("campaigns-table").locator("tbody tr").first();
    await expect(firstRow).toContainText("landing-compat-prepare");
    await expect(firstRow).toContainText("Source Seven");
    await expect(firstRow).toContainText("10");
    await expect(firstRow).toContainText("2");
    await expect(firstRow).toContainText("$12.50");
    await expect(firstRow).toContainText("$5.00");
    await expect(firstRow).toContainText("$7.50");
  });

  test("sorting and pagination send server parameters", async ({ page }) => {
    const { listRequests } = await mockApi(page);
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-table")).toBeVisible();

    await page.getByTestId("campaigns-table").locator("thead th", { hasText: "ID" }).click();
    await expect.poll(() => listRequests.some((url) => url.searchParams.get("sort") === "id")).toBe(true);

    const pagination = page.getByTestId("campaigns-pagination");
    await pagination.getByRole("button", { name: "2", exact: true }).click();
    await expect.poll(() => listRequests.some((url) => url.searchParams.get("offset") === "25")).toBe(true);

    await page.getByTestId("campaigns-page-size").getByRole("combobox").click();
    await page.getByRole("option", { name: "50", exact: true }).click();
    await expect.poll(() => listRequests.some((url) => url.searchParams.get("limit") === "50")).toBe(true);

    expect(await pagination.locator("button").count()).toBeGreaterThanOrEqual(6);
  });

  test("sticky header and pinned name column survive scrolling", async ({ page }) => {
    await expect(page.getByTestId("campaigns-table").locator("tbody tr").first()).toBeVisible();
    const before = await page.evaluate(() => {
      const th = document.querySelector("thead th")!;
      const name = document.querySelector("td[data-pinned=left]")!;
      return { top: Math.round(th.getBoundingClientRect().top), left: Math.round(name.getBoundingClientRect().left) };
    });
    const after = await page.evaluate(() => {
      const viewport = document.querySelector(".mantine-datatable-scroll-area-viewport") as HTMLElement;
      viewport.scrollTop = 400;
      viewport.scrollLeft = 200;
      const th = document.querySelector("thead th")!;
      const name = document.querySelector("td[data-pinned=left]")!;
      return { top: Math.round(th.getBoundingClientRect().top), left: Math.round(name.getBoundingClientRect().left) };
    });
    expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.left - before.left)).toBeLessThanOrEqual(1);
  });

  test("totals strip sums metric rows", async ({ page }) => {
    const totals = page.getByTestId("campaigns-totals");
    await expect(totals).toBeVisible();
    await expect(totals).toContainText("Σ");
    await expect(totals).toContainText("33");
    await expect(totals).toContainText("$37.50");
  });
});

test.describe("campaigns page row actions", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-table").locator("tbody tr").first()).toBeVisible();
  });

  test("long campaign names are fully visible and titled", async ({ page }) => {
    await page.getByTestId("campaigns-columns").click();
    await page.getByRole("checkbox", { name: "Flows", exact: true }).check();
    await page.getByTestId("campaigns-columns").click();
    const name = page.locator(".tc-campaign-name").first();
    const full = await name.innerText();
    expect(full).toBe("landing-compat-prepare-df72f364b921e7526a9f-inactiveCampaign");
    await expect(name).toHaveAttribute("title", full);
    const cell = page.locator("td[data-pinned=left]").first();
    const box = await cell.boundingBox();
    expect(box!.height).toBeGreaterThan(40);
    const flowIndex = await page
      .getByTestId("campaigns-table")
      .locator("thead th")
      .evaluateAll((ths) => ths.findIndex((th) => th.textContent?.trim().startsWith("Flows")));
    expect(flowIndex).toBeGreaterThanOrEqual(0);
    const flowCell = page.getByTestId("campaigns-table").locator("tbody tr").first().locator("td").nth(flowIndex);
    const nameBox = await name.boundingBox();
    const flowBox = await flowCell.boundingBox();
    expect(nameBox).not.toBeNull();
    expect(flowBox).not.toBeNull();
    const textRects = await name.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return Array.from(range.getClientRects(), (rect) => ({ left: rect.left, right: rect.right, top: rect.top }));
    });
    expect(textRects.length).toBeGreaterThan(1);
    expect(textRects.every((rect) => rect.left >= nameBox!.x && rect.right <= flowBox!.x + 1)).toBe(true);
  });

  test("copy link copies the tracking URL and is disabled for inactive campaigns", async ({ page }) => {
    await page.getByTestId("row-link-1").click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("https://t.demo.example/c/1");
    await expect(page.getByTestId("row-link-2")).toBeDisabled();
  });

  test("report action targets the campaign report", async ({ page }) => {
    await expect(page.getByTestId("row-report-1")).toHaveAttribute("href", "/reports/create?dim=campaignId&value=1");
  });

  test("duplicate posts a copied campaign", async ({ page }) => {
    const { duplicateBodies } = await mockApi(page);
    await page.getByTestId("row-duplicate-1").click();
    await expect.poll(() => duplicateBodies.length).toBe(1);
    expect((duplicateBodies[0] as { name?: string }).name).toBe(
      "landing-compat-prepare-df72f364b921e7526a9f-inactiveCampaign (copy)",
    );
  });

  test("row export downloads a CSV and records it", async ({ page }) => {
    const { exportBodies } = await mockApi(page);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("row-export-1").click()]);
    expect(download.suggestedFilename()).toBe("campaigns-1.csv");
    const path = await download.path();
    const content = await readFile(path!, "utf8");
    expect(content).toContain("Name");
    expect(content).toContain("landing-compat-prepare");
    await expect.poll(() => exportBodies.length).toBe(1);
  });
});

test.describe("campaigns page bulk and columns", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-table").locator("tbody tr").first()).toBeVisible();
  });

  test("column order moves with the picker and persists across reload", async ({ page }) => {
    const order = () =>
      page
        .getByTestId("campaigns-table")
        .locator("thead th [data-col-key]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-col-key")));
    await expect.poll(order).toContain("name");
    const initial = await order();
    // Name is pinned left, so move an unpinned pair to make the visual order observable.
    expect(initial.indexOf("conversions")).toBeGreaterThan(initial.indexOf("clicks"));

    await page.getByTestId("campaigns-columns").click();
    await page.getByTestId("campaigns-column-left-conversions").click();
    await page.getByTestId("campaigns-columns").click();

    const swapped = [...initial];
    swapped.splice(initial.indexOf("conversions"), 1);
    swapped.splice(initial.indexOf("clicks"), 0, "conversions");
    await expect.poll(order).toEqual(swapped);

    await page.reload();
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
    await expect.poll(order).toEqual(swapped);
  });

  test("legacy stored order and widths load, and a resize persists", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        "entity.columns.campaigns.v1",
        JSON.stringify({
          visible: ["name", "id", "clicks", "conversions"],
          order: ["clicks", "name", "id", "conversions", "source"],
          widths: { clicks: 210 },
        }),
      );
    });
    await page.goto("/campaigns-mantine");
    const order = () =>
      page
        .getByTestId("campaigns-table")
        .locator("thead th [data-col-key]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-col-key")));
    // Stored order is respected by the table and picker.
    await expect.poll(order).toEqual(["clicks", "name", "id", "conversions"]);

    const clicks = page.locator('th[data-accessor="clicks"]');
    const before = (await clicks.boundingBox())!.width;
    expect(before).toBeGreaterThan(180);

    const handle = page.getByTestId("campaigns-col-resize-clicks");
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + 10, { steps: 4 });
    await page.mouse.up();
    const stored = () =>
      page.evaluate(
        () =>
          (
            JSON.parse(localStorage.getItem("entity.columns.campaigns.v1") ?? "{}") as {
              widths?: Record<string, number>;
            }
          ).widths?.clicks,
      );
    await expect.poll(stored).toBeGreaterThan(230);

    await page.reload();
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
    await expect.poll(order).toEqual(["clicks", "name", "id", "conversions"]);
    expect((await page.locator('th[data-accessor="clicks"]').boundingBox())!.width).toBeGreaterThan(230);
  });

  test("dragging a header label reorders columns", async ({ page }) => {
    await page.goto("/campaigns-mantine");
    const order = () =>
      page
        .getByTestId("campaigns-table")
        .locator("thead th [data-col-key]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-col-key")));
    await expect.poll(order).toContain("conversions");
    const initial = await order();
    const source = page.getByTestId("campaigns-col-header-conversions");
    const target = page.getByTestId("campaigns-col-header-clicks");
    const sBox = (await source.boundingBox())!;
    const tBox = (await target.boundingBox())!;
    await page.mouse.move(sBox.x + 12, sBox.y + sBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(tBox.x + tBox.width / 2, tBox.y + tBox.height / 2, { steps: 10 });
    await page.mouse.up();
    const swapped = [...initial];
    swapped.splice(initial.indexOf("conversions"), 1);
    swapped.splice(initial.indexOf("clicks"), 0, "conversions");
    await expect.poll(order).toEqual(swapped);
  });

  test("column picker hides and restores columns across reload", async ({ page }) => {
    const header = page.getByTestId("campaigns-table").locator("thead th", { hasText: "Clicks" });
    await expect(header).toBeVisible();

    await page.getByTestId("campaigns-columns").click();
    await page.getByRole("checkbox", { name: "Clicks", exact: true }).uncheck();
    await expect(header).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
    await expect(page.getByTestId("campaigns-table").locator("thead th", { hasText: "Clicks" })).toHaveCount(0);

    await page.getByTestId("campaigns-columns").click();
    await page.getByTestId("campaigns-columns-reset").click();
    await expect(page.getByTestId("campaigns-table").locator("thead th", { hasText: "Clicks" })).toBeVisible();
  });

  test("bulk selection can select all filtered rows, invert the page and clear", async ({ page }) => {
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await expect(page.getByTestId("campaigns-bulk-bar")).toBeVisible();
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("1 selected");

    await page.getByTestId("campaigns-bulk-select-all").click();
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("60 selected");

    await page.getByTestId("campaigns-bulk-invert-page").click();
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("35 selected");

    await page.getByTestId("campaigns-bulk-clear").click();
    await expect(page.getByTestId("campaigns-bulk-bar")).toHaveCount(0);
  });

  test("changing a filter clears the bulk selection", async ({ page }) => {
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await expect(page.getByTestId("campaigns-bulk-bar")).toBeVisible();
    await page.getByTestId("campaigns-filter-state").getByRole("combobox").click();
    await page.getByRole("option", { name: "启用", exact: true }).click();
    await expect(page.getByTestId("campaigns-bulk-bar")).toHaveCount(0);
  });

  test("bulk assign sends the selected ids and chosen group", async ({ page }) => {
    const { bulkBodies } = await mockApi(page);
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("campaigns-bulk-assign-group").getByRole("combobox").click();
    await page.getByRole("option", { name: "Group A", exact: true }).click();
    await page.getByTestId("campaigns-bulk-assign").click();
    await page.getByTestId("confirm-accept").click();
    await expect.poll(() => bulkBodies.length).toBe(1);
    expect(bulkBodies[0]).toMatchObject({ ids: ["1"], group: "Group A" });
    await expect(page.getByTestId("campaigns-bulk-result")).toContainText("Assigned 1");
  });

  test("export all downloads every filtered row and records the file", async ({ page }) => {
    const { exportBodies } = await mockApi(page);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("campaigns-export").click()]);
    expect(download.suggestedFilename()).toBe("campaigns-24h.csv");
    const content = await readFile((await download.path())!, "utf8");
    expect(content).toContain("Name");
    expect(content).toContain("Campaign 60");
    await expect.poll(() => exportBodies.length).toBe(1);
    expect((exportBodies[0] as { fileName?: string }).fileName).toBe("campaigns-24h.csv");
  });
});

test.describe("campaigns page locale and responsiveness", () => {
  test("zh-CN renders Chinese toolbar and headers", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "zh-CN"));
    await mockApi(page);
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-create")).toHaveText("新建");
    await expect(page.getByTestId("campaigns-groups")).toHaveText("分组");
    await expect(page.getByTestId("campaigns-table").locator("thead th", { hasText: "点击" })).toBeVisible();
    await expect(page.getByTestId("campaigns-table").locator("thead th", { hasText: "名称" })).toBeVisible();
  });

  test("390px viewport has no page overflow and does not pin the name column", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
    const layout = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      docWidth: document.documentElement.scrollWidth,
      pinned: document.querySelectorAll("td[data-pinned=left]").length,
      pinnedRight: document.querySelectorAll("td[data-pinned=right]").length,
      tableWidth: Math.round(document.querySelector("table")?.getBoundingClientRect().width ?? 0),
    }));
    expect(layout.docWidth).toBeLessThanOrEqual(layout.innerWidth);
    expect(layout.pinned).toBe(0);
    expect(layout.tableWidth).toBeGreaterThan(layout.innerWidth);
    // #1541：移动端操作列固定右侧（data-pinned=right），行导出无需横滑即可触达。
    expect(layout.pinnedRight).toBeGreaterThan(0);
    const exportAction = await page.getByTestId("row-export-1").boundingBox();
    expect(exportAction).not.toBeNull();
    expect(exportAction!.x).toBeGreaterThanOrEqual(0);
    expect(exportAction!.x + exportAction!.width).toBeLessThanOrEqual(layout.innerWidth + 1);
  });

  test("dark theme follows the stored theme", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("i18nextLng", "en-US");
      localStorage.setItem("tc-theme", "dark");
    });
    await mockApi(page);
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-mantine-color-scheme")))
      .toBe("dark");
  });
});

test.describe("campaigns page option catalogs", () => {
  test("source filter options are not truncated at 250", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    const many = Array.from({ length: 300 }, (_, index) => ({ id: String(index + 1), name: `Source ${index + 1}` }));
    await page.route("**/api/admin/sources?**", (route) => {
      const url = new URL(route.request().url());
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 250);
      return route.fulfill({ json: { ok: true, total: many.length, rows: many.slice(offset, offset + limit) } });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-filter-source").getByRole("combobox").click();
    await page.getByRole("option", { name: "Source 300", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("source")).toBe("300");
  });

  test("flows column shows per-page server projection counts; hidden column issues zero directory/projection reads", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    const flowsReads: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/admin/flows") flowsReads.push(request.url());
    });
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
    // 隐藏 Flows 列：零全目录读取（旧实现会 GET /api/admin/flows 上限 10_000 行）。
    expect(flowsReads).toEqual([]);
    await page.getByTestId("campaigns-columns").click();
    await page.getByRole("checkbox", { name: "Flows", exact: true }).check();
    await page.getByTestId("campaigns-columns").click();
    // 显示后只读当前页投影计数（flow_count 随列表返回），仍无目录读取。
    await expect(page.getByTestId("flows-1")).toHaveText("1");
    await expect(page.getByTestId("flows-2")).toHaveText("300");
    await expect(page.getByTestId("flows-3")).toHaveText("0"); // 真实 0 来自成功查询
    expect(flowsReads).toEqual([]);
  });
});

test.describe("campaigns page zh bulk", () => {
  test("zh-CN bulk bar is translated", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "zh-CN"));
    await mockApi(page);
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("1 已选");
    await expect(page.getByTestId("campaigns-bulk-invert-page")).toHaveText("反选本页");
    await expect(page.getByTestId("campaigns-bulk-clear")).toHaveText("清空");
  });
});

test.describe("campaigns page accessibility", () => {
  test("no critical or serious axe violations in the migrated page", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-table").locator("tbody tr").first()).toBeVisible();
    const result = await new AxeBuilder({ page })
      .include('[data-testid="object-list-campaigns"]')
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    const blocking = result.violations
      .filter((violation) => violation.impact === "critical" || violation.impact === "serious")
      .map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.length,
        targets: violation.nodes
          .slice(0, 6)
          .map((node) => ({ target: node.target.join(" "), html: node.html.slice(0, 160) })),
      }));
    expect(blocking).toEqual([]);
  });
});

test.describe("campaigns route cutover", () => {
  test("default /campaigns and ?ui=legacy both render MantineEntityList (ObjectList retired)", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/campaigns");
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
    await expect(page.getByTestId("object-list-campaigns")).toBeVisible();

    await page.goto("/campaigns?ui=legacy");
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
    await expect(page.getByTestId("object-list-campaigns")).toBeVisible();
  });
});

test.describe("campaigns workbench #486/#538", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
  });

  test("#486 projection follows the current page (limit/offset carry include_flow_counts)", async ({ page }) => {
    const reads: Array<{ offset: number; include: boolean }> = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname !== "/api/admin/campaigns") return;
      reads.push({
        offset: Number(url.searchParams.get("offset") ?? 0),
        include: url.searchParams.get("include_flow_counts") === "1",
      });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-columns").click();
    await page.getByRole("checkbox", { name: "Flows", exact: true }).check();
    await page.getByTestId("campaigns-columns").click();
    await expect(page.getByTestId("flows-1")).toHaveText("1");
    await page.getByTestId("campaigns-pagination").getByRole("button", { name: "2", exact: true }).click();
    await expect(page.getByTestId("campaigns-table")).toContainText("Campaign 26");
    await expect.poll(() => reads.some((read) => read.offset === 25 && read.include)).toBe(true);
  });

  test("#486 count failure is distinguishable from a real zero and recovers via Refresh", async ({ page }) => {
    let unavailable = true;
    await page.route("**/api/admin/campaigns?**", (route) => {
      const url = new URL(route.request().url());
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (url.searchParams.get("include_flow_counts") !== "1") {
        return route.fulfill({ json: { ok: true, total: ROWS.length, rows: ROWS.slice(offset, offset + limit) } });
      }
      const rows = ROWS.slice(offset, offset + limit).map((row) =>
        row.id === "1"
          ? { ...row, ...(unavailable ? { flow_count_status: "unavailable" } : { flow_count: 5 }) }
          : { ...row, flow_count: Number(row.id) },
      );
      return route.fulfill({ json: { ok: true, total: ROWS.length, rows } });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-columns").click();
    await page.getByRole("checkbox", { name: "Flows", exact: true }).check();
    await page.getByTestId("campaigns-columns").click();
    await expect(page.getByTestId("campaigns-count-unavailable-1")).toHaveText("Count temporarily unavailable");
    await expect(page.getByTestId("flows-2")).toHaveText("2"); // 其余行数值不受影响
    unavailable = false;
    await page.getByTestId("campaigns-refresh").click();
    await expect(page.getByTestId("campaigns-count-unavailable-1")).toHaveCount(0);
    await expect(page.getByTestId("flows-1")).toHaveText("5");
  });

  test("#486 denied (no Flows read permission) stays a distinct state", async ({ page }) => {
    await page.route("**/api/admin/campaigns?**", (route) => {
      const url = new URL(route.request().url());
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (url.searchParams.get("include_flow_counts") !== "1") {
        return route.fulfill({ json: { ok: true, total: ROWS.length, rows: ROWS.slice(offset, offset + limit) } });
      }
      const rows = ROWS.slice(offset, offset + limit).map((row) =>
        row.id === "1" ? { ...row, flow_count_status: "denied" } : { ...row, flow_count: Number(row.id) },
      );
      return route.fulfill({ json: { ok: true, total: ROWS.length, rows } });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-columns").click();
    await page.getByRole("checkbox", { name: "Flows", exact: true }).check();
    await page.getByTestId("campaigns-columns").click();
    await expect(page.getByTestId("campaigns-count-denied-1")).toHaveText("Flows access required");
    await expect(page.getByTestId("flows-2")).toHaveText("2");
  });

  test("#538 same-scope page changes keep the selection", async ({ page }) => {
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("1 selected");
    await page.getByTestId("campaigns-pagination").getByRole("button", { name: "2", exact: true }).click();
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("1 selected");
    await page.getByTestId("campaigns-pagination").getByRole("button", { name: "1", exact: true }).click();
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("1 selected");
  });

  test("#538 keyboard completes select-all of the matching set without duplicates", async ({ page }) => {
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("campaigns-bulk-select-all").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("60 selected");
  });

  test("#538 a late select-all response never refills the selection after the filter changes", async ({ page }) => {
    const { bulkBodies } = await mockApi(page);
    const ids = Array.from({ length: 300 }, (_, index) => String(index + 1));
    const row = (id: string) => ({ id, name: `Campaign ${id}`, state: "active", created_at: "" });
    let gateSecondPage = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let secondPageSeen!: () => void;
    const sawSecond = new Promise<void>((resolve) => (secondPageSeen = resolve));
    await page.route("**/api/admin/campaigns?**", async (route) => {
      const url = new URL(route.request().url());
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const q = url.searchParams.get("q") ?? "";
      if (url.searchParams.get("include_flow_counts") === "1" || q) {
        return route.fulfill({ json: { ok: true, total: ids.length, rows: [], limit, offset } });
      }
      if (gateSecondPage && offset === 250) {
        secondPageSeen();
        await gate;
      }
      return route.fulfill({
        json: { ok: true, total: ids.length, rows: ids.slice(offset, offset + limit).map(row), limit, offset },
      });
    });
    await page.route("**/api/admin/campaigns/bulk-group", (route) => {
      const body = (route.request().postDataJSON() ?? {}) as { ids?: string[] };
      bulkBodies.push(body.ids ?? []);
      return route.fulfill({ json: { ok: true, updated: body.ids?.length ?? 0, failed: [] } });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    gateSecondPage = true;
    await page.getByTestId("campaigns-bulk-select-all").click();
    await sawSecond; // select-all 的第二页请求已被闸住
    await page.getByTestId("campaigns-filter-state").getByRole("combobox").click();
    await page.getByRole("option", { name: "启用", exact: true }).click();
    await expect(page.getByTestId("campaigns-bulk-bar")).toHaveCount(0);
    release();
    // 旧响应到达后不得回填选择，也不得产生任何 PATCH。
    await expect(page.getByTestId("campaigns-bulk-bar")).toHaveCount(0);
    await expect.poll(() => bulkBodies.length).toBe(0);
  });

  test("#538 confirmed failures keep masked reasons and retry only the failed ids", async ({ page }) => {
    const { bulkBodies } = await mockApi(page);
    await page.route("**/api/admin/campaigns/bulk-group", (route) => {
      const body = (route.request().postDataJSON() ?? {}) as { ids?: string[] };
      bulkBodies.push(body.ids ?? []);
      const failed = (body.ids ?? []).filter((id) => id === "2");
      return route.fulfill({
        json: {
          ok: true,
          updated: (body.ids?.length ?? 0) - failed.length,
          failed: failed.map((id) => ({ id, reason: "not found" })),
        },
      });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").nth(0).check();
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").nth(1).check();
    await page.getByTestId("campaigns-bulk-assign-group").getByRole("combobox").click();
    await page.getByRole("option", { name: "Group A", exact: true }).click();
    await page.getByTestId("campaigns-bulk-assign").click();
    await page.getByTestId("confirm-accept").click();
    await expect(page.getByTestId("campaigns-bulk-result")).toContainText("Assigned 1 of 2");
    await expect(page.getByTestId("campaigns-bulk-failed-details")).toContainText("2 (not found)");
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("1 selected"); // 只保留已确认失败
    // 重试只发失败 ID，已成功的不重复提交。
    await page.getByTestId("campaigns-bulk-assign").click();
    await page.getByTestId("confirm-accept").click();
    await expect.poll(() => bulkBodies.length).toBe(2);
    expect(bulkBodies[0]).toEqual(["1", "2"]);
    expect(bulkBodies[1]).toEqual(["2"]);
  });

  test("#538 interrupted bulk separates unknown from untried, never auto-resends, and reconciles read-only", async ({
    page,
  }) => {
    const { bulkBodies } = await mockApi(page);
    const ids = Array.from({ length: 300 }, (_, index) => String(index + 1));
    const row = (id: string) => ({ id, name: `Campaign ${id}`, state: "active", created_at: "" });
    await page.route("**/api/admin/campaigns?**", (route) => {
      const url = new URL(route.request().url());
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (url.searchParams.get("include_flow_counts") === "1" || url.searchParams.get("q")) {
        return route.fulfill({ json: { ok: true, total: ids.length, rows: [], limit, offset } });
      }
      return route.fulfill({
        json: { ok: true, total: ids.length, rows: ids.slice(offset, offset + limit).map(row), limit, offset },
      });
    });
    let chunks = 0;
    await page.route("**/api/admin/campaigns/*", (route) => {
      // 对账读取：返回“已在目标组”的实际归属。
      const id = new URL(route.request().url()).pathname.split("/").pop() ?? "";
      return route.fulfill({ json: { ok: true, row: { id, name: `Campaign ${id}`, group_name: "Group A" } } });
    });
    await page.route("**/api/admin/campaigns/bulk-group", (route) => {
      const body = (route.request().postDataJSON() ?? {}) as { ids?: string[] };
      const idsChunk = body.ids ?? [];
      chunks += 1;
      bulkBodies.push(idsChunk);
      if (chunks === 2) return route.fulfill({ status: 502, json: { ok: false, error: "connection reset" } });
      // 第一片：1 个已确认失败（保留在选项中验证重试不重复），其余成功。
      const failed = idsChunk.length ? [{ id: idsChunk[0], reason: "update failed" }] : [];
      return route.fulfill({ json: { ok: true, updated: idsChunk.length - failed.length, failed } });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("campaigns-bulk-select-all").click();
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("300 selected");
    await page.getByTestId("campaigns-bulk-assign-group").getByRole("combobox").click();
    await page.getByRole("option", { name: "Group A", exact: true }).click();
    await page.getByTestId("campaigns-bulk-assign").click();
    await page.getByTestId("confirm-accept").click();
    // 第二分片（100 个）传输中断：结果未知、无自动重发（恰好两次分片请求）。
    await expect(page.getByTestId("campaigns-bulk-unknown")).toContainText("Interrupted");
    await expect(page.getByTestId("campaigns-bulk-unknown")).toContainText("100 results unknown");
    await expect.poll(() => bulkBodies.length).toBe(2);
    // unknown 未对账：保留已确认失败的选择，但 Assign 必须被阻断（禁止对账前重发）。
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("1 selected");
    await expect(page.getByTestId("campaigns-bulk-assign")).toBeDisabled();
    // 清空选择再重选同一 ID：unknown 证据（对账集合）不被抹掉，Assign 仍禁用。
    await page.getByTestId("campaigns-bulk-clear").click();
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await expect(page.getByTestId("campaigns-bulk-assign")).toBeDisabled();
    await expect(page.getByTestId("campaigns-bulk-unknown-pending")).toBeVisible();
    // 只读对账：读实际归属，已在目标组的计入已应用，不发任何新 PATCH；对账后 Assign 恢复可用。
    await page.getByTestId("campaigns-bulk-reconcile").click();
    await expect(page.getByTestId("campaigns-bulk-reconciled")).toContainText("100 already in group");
    // 对账完成 → pending 证据收起；Clear 已清掉目标组，需手动重选组后 Assign 才恢复可用。
    await expect(page.getByTestId("campaigns-bulk-unknown-pending")).toHaveCount(0);
    await page.getByTestId("campaigns-bulk-assign-group").getByRole("combobox").click();
    await page.getByRole("option", { name: "Group A", exact: true }).click();
    await expect(page.getByTestId("campaigns-bulk-assign")).toBeEnabled();
    await expect.poll(() => bulkBodies.length).toBe(2); // 全程仍只允许原来两个 PATCH
  });

  test("#538 clearing the selection during an in-flight PATCH still registers unknown (no re-dispatch)", async ({
    page,
  }) => {
    const { bulkBodies } = await mockApi(page);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let firstSeen!: () => void;
    const sawFirst = new Promise<void>((resolve) => (firstSeen = resolve));
    await page.route("**/api/admin/campaigns/bulk-group", async (route) => {
      const body = (route.request().postDataJSON() ?? {}) as { ids?: string[] };
      bulkBodies.push(body.ids ?? []);
      if (bulkBodies.length === 1) {
        firstSeen();
        await gate;
        return route.fulfill({ status: 502, json: { ok: false, error: "synthetic interruption" } });
      }
      return route.fulfill({ json: { ok: true, updated: (body.ids ?? []).length, failed: [] } });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").nth(0).check();
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").nth(1).check();
    await page.getByTestId("campaigns-bulk-assign-group").getByRole("combobox").click();
    await page.getByRole("option", { name: "Group A", exact: true }).click();
    await page.getByTestId("campaigns-bulk-assign").click();
    await page.getByTestId("confirm-accept").click();
    await sawFirst; // 第一分片 PATCH 已在飞
    await page.getByTestId("campaigns-bulk-clear").click(); // PATCH 期间清空选择（epoch 变化）
    release(); // 502 回执
    // 未知写入账本独立于选择代次：pending 提示出现；重选同 ID 后 Assign 仍禁用且无第二次 PATCH。
    await expect(page.getByTestId("campaigns-bulk-unknown-pending")).toBeVisible();
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await expect(page.getByTestId("campaigns-bulk-assign")).toBeDisabled();
    // 分组下拉同样被未对账账本锁住（排除“仅因目标组为空而禁用”的歧义）。
    await expect(page.getByTestId("campaigns-bulk-assign-group").getByRole("combobox")).toBeDisabled();
    await expect.poll(() => bulkBodies.length).toBe(1);
  });

  test("#538/#486 account switch: the new session never renders the previous account's cached Flow counts", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    let role: "administrator" | "member" = "administrator";
    await mockApi(page);
    // auth/me 必须后于 mockApi 注册（LIFO 优先），否则默认 admin fixture 覆盖测试角色（复评发现）。
    await page.route("**/api/admin/auth/me**", (route) =>
      route.fulfill({
        json: {
          ok: true,
          sub: role === "administrator" ? "admin-a" : "member-b",
          role,
          ...(role === "member" ? { permissions: { campaigns: ["read"] } } : {}),
        },
      }),
    );
    // 账号 A（administrator）：显示 Flows 列并读到计数（进查询缓存）。
    await page.route("**/api/admin/campaigns?**", (route) => {
      const url = new URL(route.request().url());
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const pageRows = ROWS.slice(offset, offset + limit);
      if (url.searchParams.get("include_flow_counts") === "1") {
        const served = pageRows.map((row) =>
          role === "member"
            ? { ...row, flow_count_status: "denied" }
            : { ...row, flow_count: FLOW_PROJECTION.get(String(row.id)) ?? 0 },
        );
        return route.fulfill({ json: { ok: true, total: ROWS.length, rows: served } });
      }
      return route.fulfill({ json: { ok: true, total: ROWS.length, rows: pageRows } });
    });
    await page.goto("/campaigns");
    await page.getByTestId("campaigns-columns").click();
    await page.getByRole("checkbox", { name: "Flows", exact: true }).check();
    await page.getByTestId("campaigns-columns").click();
    await expect(page.getByTestId("flows-1")).toHaveText("1");
    // 同一文档切成账号 B（无 Flows 读取权）：列偏好仍可见，但 B 不得命中 A 的缓存计数，只能见 denied。
    role = "member";
    await page.evaluate(() => localStorage.setItem("admin.token", "token-b"));
    // Groups 在 main 内容区（campaigns 工具条的 groups-link），Campaigns 在 sidebar；同文档 SPA 往返。
    await page.getByTestId("groups-link").locator('a[href="/groups"]').click();
    await page.getByTestId("app-sidebar").locator('a[href="/campaigns"]').click();
    await expect(page.getByTestId("campaigns-count-denied-1")).toHaveText("Flows access required");
    await expect(page.getByTestId("flows-1")).toHaveCount(0);
    await expect(page.getByTestId("flows-2")).toHaveCount(0);
  });

  test("#486 campaign export aborts when the session changes mid-flight (zero further pages/download/history)", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    const { exportBodies } = await mockApi(page);
    let role: "administrator" | "member" = "administrator";
    await page.route("**/api/admin/auth/me**", (route) =>
      route.fulfill({
        json: {
          ok: true,
          sub: role === "administrator" ? "admin-a" : "member-b",
          role,
          ...(role === "member" ? { permissions: { campaigns: ["read"] } } : {}),
        },
      }),
    );
    const rows = Array.from({ length: 600 }, (_, index) => ({
      id: String(index + 1),
      name: `Campaign ${index + 1}`,
      state: "active",
      created_at: "",
    }));
    // 请求同步 barrier：导出分页请求（limit=250）到达才换账号，取代固定 sleep。
    const exportOffsets: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let secondPageSeen!: () => void;
    const sawSecondPage = new Promise<void>((resolve) => (secondPageSeen = resolve));
    await page.route("**/api/admin/campaigns?**", async (route) => {
      const url = new URL(route.request().url());
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (limit === 250) exportOffsets.push(offset);
      if (limit === 250 && offset >= 250) {
        secondPageSeen(); // 已收到 A 账号的第二页请求 → 才允许换号
        await gate;
      }
      return route.fulfill({
        json: { ok: true, total: rows.length, rows: rows.slice(offset, offset + limit), limit, offset },
      });
    });
    await page.goto("/campaigns");
    const exportClick = page.getByTestId("campaigns-export").click();
    await sawSecondPage;
    role = "member";
    await page.evaluate(() => localStorage.setItem("admin.token", "token-b"));
    release();
    // 旧任务必须中止：仅 A 的 offset 0/250 分页发出；零后续分页、零下载、零导出历史；具体会话拒绝提示。
    await expect(page.getByTestId("campaigns-export-error")).toContainText("campaign session changed");
    await expect.poll(() => exportBodies.length).toBe(0);
    await expect(page.waitForEvent("download", { timeout: 2000 })).rejects.toThrow();
    expect(exportOffsets).toEqual([0, 250]);
    await exportClick;
  });

  test("#486 full CSV carries the projected Flow counts when the Flows column is shown", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    const projectedReads: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/admin/campaigns" && url.searchParams.get("include_flow_counts") === "1") {
        projectedReads.push(url.searchParams.get("offset") ?? "0");
      }
    });
    await page.route("**/api/admin/campaigns?**", (route) => {
      const url = new URL(route.request().url());
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const pageRows = ROWS.slice(offset, offset + limit);
      if (url.searchParams.get("include_flow_counts") === "1") {
        const served = pageRows.map((row) => ({
          ...row,
          flow_count: String(row.id) === "1" ? 7 : Number(row.id),
        }));
        return route.fulfill({ json: { ok: true, total: ROWS.length, rows: served } });
      }
      return route.fulfill({ json: { ok: true, total: ROWS.length, rows: pageRows } });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-columns").click();
    await page.getByRole("checkbox", { name: "Flows", exact: true }).check();
    await page.getByTestId("campaigns-columns").click();
    await expect(page.getByTestId("flows-1")).toHaveText("7");
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("campaigns-export").click()]);
    const content = await readFile((await download.path())!, "utf8");
    const lines = content.split("\r\n");
    const header = lines[0].split(",").map((cell) => cell.replaceAll('"', ""));
    const flowsIndex = header.indexOf("Flows");
    const idIndex = header.indexOf("ID");
    expect(flowsIndex).toBeGreaterThanOrEqual(0);
    expect(idIndex).toBeGreaterThanOrEqual(0);
    const row1 = lines.slice(1).find((line) => line.split(",")[idIndex]?.replaceAll('"', "") === "1");
    expect(row1).toBeTruthy();
    expect((row1 ?? "").split(",")[flowsIndex]).toBe("7");
    // 全量导出的分页请求确实带了受权限的投影（否则会把正数导成假 0）。
    expect(projectedReads.length).toBeGreaterThan(0);
  });

  test("#538 zh keyboard cancel of the assign confirmation sends zero PATCHes", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "zh-CN"));
    const { bulkBodies } = await mockApi(page);
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("campaigns-bulk-assign-group").getByRole("combobox").click();
    await page.getByRole("option", { name: "Group A", exact: true }).click();
    page.once("dialog", async (dialog) => {
      expect(dialog.message()).toContain("Group A");
      await dialog.dismiss(); // 键盘取消（Esc）→ 零 PATCH
    });
    await page.getByTestId("campaigns-bulk-assign").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => bulkBodies.length).toBe(0);
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("1 已选"); // 取消后选择保留，可再发起
  });
});

test.describe("campaigns page #538 bulk actions and #539 pager", () => {
  test("#538 bulk enable/disable/clone/delete each send one request after confirm (capability matrix)", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    const stateBodies: unknown[] = [];
    const cloneBodies: unknown[] = [];
    const deleteBodies: unknown[] = [];
    await page.route("**/api/admin/campaigns/bulk-state", (route) => {
      stateBodies.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, updated: 1, failed: [] } });
    });
    await page.route("**/api/admin/campaigns/bulk-clone", (route) => {
      cloneBodies.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, updated: 1, failed: [] } });
    });
    await page.route("**/api/admin/campaigns/bulk-delete", (route) => {
      deleteBodies.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, updated: 1, failed: [] } });
    });
    await page.goto("/campaigns-mantine");
    const selectFirst = () => page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await selectFirst();
    // Campaigns 能力矩阵：Enable / Disable / Clone / Delete。
    await expect(page.getByTestId("campaigns-bulk-enable")).toBeVisible();
    await expect(page.getByTestId("campaigns-bulk-disable")).toBeVisible();
    await expect(page.getByTestId("campaigns-bulk-clone")).toBeVisible();
    await expect(page.getByTestId("campaigns-bulk-delete")).toBeVisible();

    // #538：状态/复制类直接调端点（无 confirm）；Delete 走 ConfirmDialog。
    await page.getByTestId("campaigns-bulk-disable").click();
    await expect.poll(() => stateBodies.length).toBe(1);
    expect(stateBodies[0]).toEqual({ ids: ["1"], state: "inactive" });
    await expect(page.getByTestId("campaigns-bulk-result")).toContainText("State updated on 1 of 1");

    // 成功后清空选择 → 再执行下一动作需重新勾选。
    await expect(page.getByTestId("campaigns-bulk-bar")).toHaveCount(0);
    await selectFirst();
    await page.getByTestId("campaigns-bulk-enable").click();
    await expect.poll(() => stateBodies.length).toBe(2);
    expect(stateBodies[1]).toMatchObject({ ids: ["1"], state: "active" });

    await expect(page.getByTestId("campaigns-bulk-bar")).toHaveCount(0);
    await selectFirst();
    await page.getByTestId("campaigns-bulk-clone").click();
    await expect.poll(() => cloneBodies.length).toBe(1);
    expect(cloneBodies[0]).toEqual({ ids: ["1"] });
    await expect(page.getByTestId("campaigns-bulk-result")).toContainText("Cloned 1 of 1");

    await expect(page.getByTestId("campaigns-bulk-bar")).toHaveCount(0);
    await selectFirst();
    await page.getByTestId("campaigns-bulk-delete").click();
    // #753：Delete 走 ConfirmDialog 二次确认。
    await expect(page.getByTestId("confirm-accept")).toBeVisible();
    await page.getByTestId("confirm-accept").click();
    await expect.poll(() => deleteBodies.length).toBe(1);
    expect(deleteBodies[0]).toEqual({ ids: ["1"] });
    await expect(page.getByTestId("campaigns-bulk-result")).toContainText("Deleted 1 of 1");
  });

  test("#538 cancelling the delete confirmation sends zero requests and keeps the selection", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    const deleteBodies: unknown[] = [];
    await page.route("**/api/admin/campaigns/bulk-delete", (route) => {
      deleteBodies.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, updated: 1, failed: [] } });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("campaigns-bulk-delete").click();
    // #753：取消 ConfirmDialog → 零次请求、选择保留。
    await expect(page.getByTestId("confirm-cancel")).toBeVisible();
    await page.getByTestId("confirm-cancel").click();
    await expect.poll(() => deleteBodies.length).toBe(0);
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("1 selected");
  });

  test("#538 bulk Report opens the shared report URL with the selected ids as an in-list filter", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/campaigns-mantine");
    const selectFirst = () => page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await selectFirst();
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").nth(1).check();
    await page.getByTestId("campaigns-bulk-report").click();
    await page.getByTestId("confirm-accept").click();
    await expect.poll(() => new URL(page.url()).searchParams.get("filter_campaignId")).toMatch(/^in:1,/);
    await expect.poll(() => new URL(page.url()).searchParams.get("dims")).toBe("campaignId");
  });

  test("#554 keyboard column resize steps by 16px, clamps and persists", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/campaigns-mantine");
    const separator = page.getByTestId("campaigns-col-resize-clicks");
    await separator.focus();
    const before = await separator.getAttribute("aria-valuenow");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(separator).toHaveAttribute("aria-valuenow", String(Number(before) + 32));
    await page.keyboard.press("ArrowLeft");
    await expect(separator).toHaveAttribute("aria-valuenow", String(Number(before) + 16));
    const stored = await page.evaluate(() => localStorage.getItem("entity.columns.campaigns.v1"));
    expect(stored).toContain('"clicks":' + (Number(before) + 16));
  });

  test("#554 table scroll viewport is keyboard-focusable", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/campaigns-mantine");
    const viewport = page.locator(".mantine-datatable-scroll-area-viewport").first();
    await viewport.focus();
    await expect(viewport).toBeFocused();
    await expect(viewport).toHaveAttribute("tabindex", "0");
  });

  test("#538 bulk delete failures keep masked reasons, stay selected and block nothing else", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    const deleteBodies: unknown[] = [];
    await page.route("**/api/admin/campaigns/bulk-delete", (route) => {
      deleteBodies.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          ok: true,
          updated: 0,
          failed: [{ id: "1", reason: "Offer is used by active delivery; replace it first" }],
        },
      });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("campaigns-bulk-delete").click();
    await expect(page.getByTestId("confirm-accept")).toBeVisible();
    await page.getByTestId("confirm-accept").click();
    await expect(page.getByTestId("campaigns-bulk-result")).toContainText("Deleted 0 of 1");
    await expect(page.getByTestId("campaigns-bulk-failed-details")).toContainText(
      "1 (Offer is used by active delivery; replace it first)",
    );
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("1 selected"); // 失败行保留可重试
  });

  test("#539 jump-to-page Go button and total-pages expression navigate exactly", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    const { listRequests } = await mockApi(page);
    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("page-total")).toHaveText("1 / 3"); // 60 rows / 25
    await page.getByTestId("page-jump-input").fill("3");
    const request = page.waitForRequest((candidate) => {
      const url = new URL(candidate.url());
      return url.pathname === "/api/admin/campaigns" && url.searchParams.get("offset") === "50";
    });
    await page.getByTestId("page-jump-go").click();
    await request;
    await expect.poll(() => listRequests.some((url) => url.searchParams.get("offset") === "50")).toBe(true);
    await expect(page.getByTestId("page-total")).toHaveText("3 / 3");
    await expect(page.getByTestId("campaigns-table").locator("tbody tr").last()).toContainText("Campaign 60");
  });

  test("#46 campaigns Σ collapses to zero on a no-match search (scope-aware totals)", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    // 报表 mock 按 q 过滤（服务端 entity_scope 语义）：无匹配 → 空行 → Σ 归零。
    await page.route("**/api/report/over**", (route) => {
      const url = new URL(route.request().url());
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const matching = ROWS.filter((row) => !q || row.name.toLowerCase().includes(q)).slice(0, 3);
      const rows = matching.map((row, index) => ({
        campaignId: row.id,
        clicks: 10 + index,
        uniques: 3 + index,
        conversions: 2,
        revenue: 12.5,
        cost: 5,
        profit: 7.5,
        roi: 1.5,
        cr: 0.2,
        epc: 1.25,
        payout: 12.5,
        sales: 1,
        leads: 1,
        rejected: 0,
      }));
      return route.fulfill({ json: { ok: true, rows } });
    });
    await page.goto("/campaigns-mantine");
    const totals = page.getByTestId("campaigns-totals");
    await expect(totals).toContainText("Clicks: 33"); // 10+11+12
    await page.getByRole("textbox", { name: "Search", exact: true }).fill("__audit_no_match_46__");
    await expect(page.getByTestId("campaigns-mantine-empty")).toBeVisible();
    await expect(totals).toContainText("Clicks: 0");
    await expect(totals).toContainText("Revenue (confirmed): $0.00");
  });
});

test.describe("campaigns page #1539 URL state and bulk reconciliation", () => {
  test("same-route group filter link, browser back/forward and external params stay in sync", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    const { listRequests } = await mockApi(page);
    await page.goto("/campaigns");
    const rows = page.getByTestId("campaigns-table").locator("tbody tr");
    await expect(rows).toHaveCount(25);

    // 点击组列链接（同路由 <Link>）：URL 改变后列表必须按该组过滤，而不是被旧本地 state 覆盖。
    await rows.first().getByRole("link", { name: "Group A" }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("group")).toBe("Group A");
    await expect(page.getByTestId("campaigns-filter-group").getByRole("combobox")).toHaveValue("Group A");
    await expect.poll(() => listRequests.some((url) => url.searchParams.get("group") === "Group A")).toBe(true);
    await expect(rows).toHaveCount(15);

    // 浏览器后退恢复未筛选列表，前进恢复 Group A。
    await page.goBack();
    await expect.poll(() => new URL(page.url()).searchParams.get("group")).toBeNull();
    await expect(rows).toHaveCount(25);
    await expect(page.getByTestId("campaigns-filter-group").getByRole("combobox")).toHaveValue("");
    await page.goForward();
    await expect.poll(() => new URL(page.url()).searchParams.get("group")).toBe("Group A");
    await expect(rows).toHaveCount(15);
  });

  test("explicit filters push history while search replaces; back/forward restores the list", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    const { listRequests } = await mockApi(page);
    await page.goto("/campaigns-mantine");
    const rows = page.getByTestId("campaigns-table").locator("tbody tr");
    await expect(rows.first()).toBeVisible();

    await page.getByTestId("campaigns-filter-state").getByRole("combobox").click();
    await page.getByRole("option", { name: "Active", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("state")).toBe("active");
    await expect(page.getByTestId("campaigns-filter-state").getByRole("combobox")).toHaveValue("active");

    // 连续输入搜索使用 replace：不额外堆历史，返回时回到筛选前。
    await page.getByTestId("campaigns-search").getByRole("textbox").fill("Campaign 11");
    await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("Campaign 11");
    await expect.poll(() => listRequests.some((url) => url.searchParams.get("q") === "Campaign 11")).toBe(true);
    await expect(rows).toHaveCount(1);

    await page.goBack();
    await expect.poll(() => new URL(page.url()).searchParams.get("state")).toBeNull();
    await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBeNull();
    await expect(page.getByTestId("campaigns-search").getByRole("textbox")).toHaveValue("");
    await expect(rows).toHaveCount(25);

    await page.goForward();
    await expect.poll(() => new URL(page.url()).searchParams.get("state")).toBe("active");
    await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("Campaign 11");
    await expect(page.getByTestId("campaigns-search").getByRole("textbox")).toHaveValue("Campaign 11");
    await expect(rows).toHaveCount(1);
  });

  test("empty state offers clear filters and a create entry", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/campaigns-mantine?q=__no_match__");
    await expect(page.getByTestId("campaigns-mantine-empty")).toBeVisible();
    await expect(page.getByTestId("campaigns-empty-create")).toHaveAttribute("href", "/campaigns/new");
    const clear = page.getByTestId("campaigns-empty-clear-filters");
    await expect(clear).toBeVisible();
    await clear.click();
    await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBeNull();
    await expect(page.getByTestId("campaigns-table").locator("tbody tr").first()).toBeVisible();
    await expect(clear).toHaveCount(0);
  });

  test("interrupted clone stays unresolved after dismissing the result and blocks re-dispatch until reconciled", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    const ids = Array.from({ length: 300 }, (_, index) => String(index + 1));
    const row = (id: string) => ({ id, name: `Campaign ${id}`, state: "active", created_at: "" });
    await page.route("**/api/admin/campaigns?**", (route) => {
      const url = new URL(route.request().url());
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (url.searchParams.get("include_flow_counts") === "1" || url.searchParams.get("q")) {
        return route.fulfill({ json: { ok: true, total: ids.length, rows: [], limit, offset } });
      }
      return route.fulfill({
        json: { ok: true, total: ids.length, rows: ids.slice(offset, offset + limit).map(row), limit, offset },
      });
    });
    const cloneBodies: string[][] = [];
    await page.route("**/api/admin/campaigns/bulk-clone", (route) => {
      const body = (route.request().postDataJSON() ?? {}) as { ids?: string[] };
      cloneBodies.push(body.ids ?? []);
      if (cloneBodies.length === 2)
        return route.fulfill({ status: 502, json: { ok: false, error: "connection reset" } });
      return route.fulfill({ json: { ok: true, updated: (body.ids ?? []).length, failed: [] } });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("campaigns-bulk-select-all").click();
    await expect(page.getByTestId("campaigns-bulk-count")).toHaveText("300 selected");
    await page.getByTestId("campaigns-bulk-clone").click();
    await expect(page.getByTestId("campaigns-bulk-unknown")).toContainText("100 results unknown");
    await expect(page.getByTestId("campaigns-bulk-unknown-pending")).toBeVisible();
    await expect.poll(() => cloneBodies.length).toBe(2);

    // 关闭结果 Alert 后，未对账的 unknown 证据与阻断仍在。
    await page.getByTestId("campaigns-bulk-result").locator("button").first().click();
    await expect(page.getByTestId("campaigns-bulk-result")).toHaveCount(0);
    await expect(page.getByTestId("campaigns-bulk-unknown-pending")).toBeVisible();
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await expect(page.getByTestId("campaigns-bulk-clone")).toBeDisabled();
    await expect.poll(() => cloneBodies.length).toBe(2);

    // 克隆结果无法只读映射（新 ID 不可推导）：刷新列表后由用户显式对账确认，之后才恢复提交。
    await page.getByTestId("campaigns-bulk-reconcile").click();
    await expect(page.getByTestId("campaigns-bulk-unknown-pending")).toHaveCount(0);
    await expect(page.getByTestId("campaigns-bulk-result")).toContainText("cannot be verified automatically");
    await expect(page.getByTestId("campaigns-bulk-clone")).toBeEnabled();
  });
});

test.describe("#1539 campaign lists row identity", () => {
  test("sorted rules edit and delete the intended row and save the correct payload", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    const { saveRequests } = await mockEditorApi(page, {
      campaigns: [
        {
          id: "1",
          name: "Campaign One",
          state: "active",
          blacklist: JSON.stringify([
            { type: "ip", value: "9.9.9.9" },
            { type: "ip", value: "1.1.1.1" },
          ]),
        },
      ],
    });
    // Campaign 编辑器会拉 Flow 分组报表；未桩时真实 401 会触发登录跳转（mockEditorApi 不覆盖报表接口）。
    await page.route("**/api/report/group**", (route) =>
      route.fulfill({ json: { ok: true, dims: ["flowId"], rows: [], has_more: false } }),
    );
    await page.goto("/campaigns/1");
    await page.getByRole("button", { name: "Lists", exact: true }).first().click();
    await expect(page.getByTestId("blacklist-section")).toBeVisible();

    // 按 Value 升序：原始索引 1 的 1.1.1.1 排到显示第 1 行。
    await page.getByTestId("blacklist-rules").locator("thead th", { hasText: "Value" }).click();
    await expect(page.getByLabel("Blacklist rule 1 value")).toHaveValue("1.1.1.1");
    await page.getByLabel("Blacklist rule 1 value").fill("2.2.2.2");
    await page.getByTestId("entity-form-submit").click();
    await expect.poll(() => saveRequests.length).toBe(1);
    expect(JSON.parse((saveRequests[0].body as { blacklist?: string }).blacklist ?? "[]")).toEqual([
      { type: "ip", value: "9.9.9.9" },
      { type: "ip", value: "2.2.2.2" },
    ]);

    // 删除显示第 1 行（2.2.2.2，原始索引 1）后只剩 9.9.9.9。
    await page.getByLabel("Remove Blacklist rule 1").click();
    await page.getByTestId("entity-form-submit").click();
    await expect.poll(() => saveRequests.length).toBe(2);
    expect(JSON.parse((saveRequests[1].body as { blacklist?: string }).blacklist ?? "[]")).toEqual([
      { type: "ip", value: "9.9.9.9" },
    ]);
  });

  test("#1542 TcDataTable headers keep scope/aria-sort and directional sort control names", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockEditorApi(page, {
      campaigns: [
        {
          id: "1",
          name: "Campaign One",
          state: "active",
          blacklist: JSON.stringify([
            { type: "ip", value: "9.9.9.9" },
            { type: "ip", value: "1.1.1.1" },
          ]),
        },
      ],
    });
    await page.route("**/api/report/group**", (route) =>
      route.fulfill({ json: { ok: true, dims: ["flowId"], rows: [], has_more: false } }),
    );
    await page.goto("/campaigns/1");
    await page.getByRole("button", { name: "Lists", exact: true }).first().click();
    const table = page.getByTestId("blacklist-rules");
    const headers = table.locator("thead th");
    await expect(headers.first()).toBeVisible();
    const scopes = await headers.evaluateAll((ths) => ths.map((th) => th.getAttribute("scope")));
    expect(scopes.length).toBeGreaterThan(1);
    expect(scopes.every((scope) => scope === "col")).toBe(true);

    // 排序触发放在 th 内的 button，th 保持 columnheader 语义；未排序时名称仍是列标题本身。
    const valueHeader = headers.filter({ hasText: "Value" });
    await expect(table.getByRole("columnheader", { name: "Value", exact: true })).toBeVisible();
    await expect(valueHeader).toHaveAttribute("aria-sort", "none");
    const sortButton = valueHeader.getByRole("button");
    await expect(sortButton).toHaveAccessibleName("Value");

    await sortButton.click();
    await expect(valueHeader).toHaveAttribute("aria-sort", "ascending");
    await expect(sortButton).toHaveAccessibleName("Sort by Value (ascending)");
    await sortButton.click();
    await expect(valueHeader).toHaveAttribute("aria-sort", "descending");
    await expect(sortButton).toHaveAccessibleName("Sort by Value (descending)");

    // 非排序列（操作列）没有 aria-sort。
    await expect(headers.last()).not.toHaveAttribute("aria-sort", /.*/);
  });
});
