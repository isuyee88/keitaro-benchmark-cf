import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";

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
  await page.route("**/api/admin/auth/me**", (route) => route.fulfill({ json: { ok: true, sub: "admin" } }));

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
    return route.fulfill({
      json: { ok: true, total: filtered.length, rows: filtered.slice(offset, offset + limit) },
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
    await page.getByRole("option", { name: "active", exact: true }).click();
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
    expect(after.top).toBe(before.top);
    expect(after.left).toBe(before.left);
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
    // Name stays pinned first; the remaining columns follow the stored order.
    await expect.poll(order).toEqual(["name", "clicks", "id", "conversions"]);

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
    await expect.poll(order).toEqual(["name", "clicks", "id", "conversions"]);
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
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    const source = page.getByTestId("campaigns-col-header-conversions");
    const target = page.getByTestId("campaigns-col-header-clicks");
    await source.dispatchEvent("dragstart", { dataTransfer });
    await target.dispatchEvent("dragover", { dataTransfer });
    await target.dispatchEvent("drop", { dataTransfer });
    await source.dispatchEvent("dragend", { dataTransfer });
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
    await page.getByRole("option", { name: "active", exact: true }).click();
    await expect(page.getByTestId("campaigns-bulk-bar")).toHaveCount(0);
  });

  test("bulk assign sends the selected ids and chosen group", async ({ page }) => {
    const { bulkBodies } = await mockApi(page);
    await page.getByTestId("campaigns-table").locator("tbody input[type=checkbox]").first().check();
    await page.getByTestId("campaigns-bulk-assign-group").getByRole("combobox").click();
    await page.getByRole("option", { name: "Group A", exact: true }).click();
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByTestId("campaigns-bulk-assign").click();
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
      tableWidth: Math.round(document.querySelector("table")?.getBoundingClientRect().width ?? 0),
    }));
    expect(layout.docWidth).toBeLessThanOrEqual(layout.innerWidth);
    expect(layout.pinned).toBe(0);
    expect(layout.tableWidth).toBeGreaterThan(layout.innerWidth);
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

  test("flows column counts flows beyond the first 250", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    // Campaign membership comes from the server-derived `campaign_ids` (campaign_flows associations).
    // `campaign_id` is only a mirror naming one of them, so a shared Flow must still count under both.
    const flows = [
      { id: "f1", campaign_id: "1", campaign_ids: ["1", "2"], name: "Flow 1" },
      ...Array.from({ length: 299 }, (_, index) => ({
        id: `f${index + 2}`,
        campaign_id: "2",
        campaign_ids: ["2"],
        name: `Flow ${index + 2}`,
      })),
    ];
    await page.route("**/api/admin/flows?**", (route) => {
      const url = new URL(route.request().url());
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 250);
      return route.fulfill({ json: { ok: true, total: flows.length, rows: flows.slice(offset, offset + limit) } });
    });
    await page.goto("/campaigns-mantine");
    await page.getByTestId("campaigns-columns").click();
    await page.getByRole("checkbox", { name: "Flows", exact: true }).check();
    await expect(page.getByTestId("flows-1")).toHaveText("1");
    await expect(page.getByTestId("flows-2")).toHaveText("300");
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
  test("default /campaigns is Mantine and ?ui=legacy falls back to ObjectList", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/campaigns");
    await expect(page.getByTestId("campaigns-table")).toBeVisible();
    await expect(page.getByTestId("object-list-campaigns")).toBeVisible();

    await page.goto("/campaigns?ui=legacy");
    await expect(page.getByTestId("entity-table")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("object-list-campaigns")).toBeVisible();
  });
});
