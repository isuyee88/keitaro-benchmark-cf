import { expect, test, type Page } from "@playwright/test";
import { mockBrandingApi, seedLocale } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedLocale(page);
});

const CREATED = "2026-11-10T12:00:00.000Z";
const CSV = "\uFEFFcurrency,date,name\r\nEUR,2026-11-10,报告\r\n";
type Row = { id: string; file_name: string; format: string; size_bytes: number; created_at: string };

async function fixture(page: Page, count = 121) {
  let rows: Row[] = Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    file_name: `report-${String(index + 1).padStart(3, "0")}.csv`,
    format: "csv",
    size_bytes: 120,
    created_at: CREATED,
  }));
  let failOffset: number | null = null;
  let failDelete = false;
  let failDownload = false;
  const requests: URL[] = [];
  const unexpected: string[] = [];
  const deleted: string[] = [];
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/bootstrap")
      return route.fulfill({
        json: {
          ok: true,
          me: { ok: true, sub: "admin", role: "administrator" },
          currency: "USD",
          timezone: "Asia/Shanghai",
          customMetrics: [],
        },
      });
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (path === "/api/admin/auth/me")
      return route.fulfill({ json: { ok: true, sub: "admin", role: "administrator" } });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { currency: "EUR" } });
    if (path === "/api/admin/users" && method === "GET") return route.fulfill({ json: { ok: true, users: [] } });
    if (path === "/api/admin/exports" && method === "POST") {
      const data = route.request().postDataJSON();
      const row = {
        id: String(Math.max(0, ...rows.map((item) => Number(item.id))) + 1),
        file_name: data.fileName,
        format: data.format,
        size_bytes: new TextEncoder().encode(data.content).length,
        created_at: CREATED,
      };
      rows = [...rows, row];
      return route.fulfill({ status: 201, json: { ok: true, row } });
    }
    if (path === "/api/admin/exports" && method === "GET") {
      requests.push(url);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (offset === failOffset)
        return route.fulfill({ status: 503, json: { ok: false, error: "History unavailable" } });
      const snapshot = Number(url.searchParams.get("snapshot_id") ?? Math.max(0, ...rows.map((row) => Number(row.id))));
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const query = (url.searchParams.get("q") ?? "").toLowerCase();
      const matches = rows
        .filter((row) => Number(row.id) <= snapshot && row.file_name.toLowerCase().includes(query))
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || Number(b.id) - Number(a.id));
      return route.fulfill({
        json: {
          ok: true,
          rows: matches.slice(offset, offset + limit),
          limit,
          offset,
          total: matches.length,
          has_more: offset + limit < matches.length,
          snapshot_id: snapshot,
        },
      });
    }
    const item = /^\/api\/admin\/exports\/(\d+)(\/download)?$/.exec(path);
    if (item && method === "DELETE") {
      if (failDelete) return route.fulfill({ status: 503, json: { ok: false, error: "Delete unavailable" } });
      deleted.push(item[1]);
      rows = rows.filter((row) => row.id !== item[1]);
      return route.fulfill({ json: { ok: true, deleted: true } });
    }
    if (item?.[2] && method === "GET") {
      if (failDownload) return route.fulfill({ status: 503, body: "Download unavailable" });
      return route.fulfill({ contentType: "text/csv; charset=utf-8", body: CSV });
    }
    unexpected.push(`${method} ${path}`);
    return route.fulfill({ status: 501, json: { ok: false, error: "Unexpected API request" } });
  });
  await mockBrandingApi(page);
  return {
    requests,
    unexpected,
    deleted,
    setFailOffset: (value: number | null) => (failOffset = value),
    setFailDelete: (value: boolean) => (failDelete = value),
    setFailDownload: (value: boolean) => (failDownload = value),
    insert: () => {
      const id = String(Math.max(0, ...rows.map((row) => Number(row.id))) + 1);
      rows = [...rows, { id, file_name: "fresh-export.csv", format: "csv", size_bytes: 40, created_at: CREATED }];
    },
  };
}

test("#194 reaches reports beyond 100 equal-time rows and preserves the selected page on refresh", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/reports/exported");
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–25 of 121");
  for (let index = 0; index < 4; index += 1) await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("101–121 of 121");
  await expect(page.getByTestId("exports-row-1")).toContainText("report-001.csv");
  await expect(page.getByRole("button", { name: "Next page", exact: true })).toBeDisabled();
  const current = page.url();
  await page.reload();
  await expect(page.getByTestId("exports-page-range")).toHaveText("101–121 of 121");
  expect(page.url()).toBe(current);
  await page.getByRole("button", { name: "Previous page", exact: true }).click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("76–100 of 121");
  expect(state.requests.some((url) => url.searchParams.get("offset") === "100")).toBe(true);
  expect(state.unexpected).toEqual([]);
});

test("#194 retries the selected failed page without silently returning to the first page", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/reports/exported");
  await expect(page.getByTestId("exports-row-121")).toBeVisible();
  state.setFailOffset(25);
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  // #497 双语后：QueryErrorNotice 随页语言（本文件固定 en-US），用英文文案断言。
  await expect(page.getByRole("alert")).toContainText("Unable to load the report");
  await expect(page.getByRole("alert")).not.toContainText("History unavailable");
  state.setFailOffset(null);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("26–50 of 121");
  await expect(page.getByTestId("exports-row-96")).toBeVisible();
  expect(state.unexpected).toEqual([]);
});

test("#194 searches all filenames and refresh explicitly includes reports outside the frozen snapshot", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/reports/exported");
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–25 of 121");
  state.insert();
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("26–50 of 121");
  await page.getByRole("searchbox", { name: "Search export history", exact: true }).fill("report-001");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–1 of 1");
  await expect(page.getByTestId("exports-row-1")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search export history", exact: true }).fill("");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–25 of 121");
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–25 of 122");
  await expect(page.getByTestId("exports-row-122")).toContainText("fresh-export.csv");
  expect(state.unexpected).toEqual([]);
});

test("#194 deleting the last report on a later page recovers the previous valid page", async ({ page }) => {
  const state = await fixture(page, 101);
  await page.goto("/reports/exported?page=5&size=25&snapshot=101");
  await expect(page.getByTestId("exports-row-1")).toBeVisible();
  page.on("dialog", (dialog) => dialog.accept());
  await page.getByTestId("exports-delete-1").click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("76–100 of 100");
  await expect(page.getByTestId("exports-row-2")).toBeVisible();
  expect(state.deleted).toEqual(["1"]);
  expect(state.unexpected).toEqual([]);
});

test("#194 changes page size without losing the frozen window and preserves it on reload", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/reports/exported?page=2&snapshot=121");
  await expect(page.getByTestId("exports-page-range")).toHaveText("26–50 of 121");
  state.insert();
  await page.getByRole("combobox", { name: "Reports per page", exact: true }).click();
  await page.getByRole("option", { name: "100", exact: true }).click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–100 of 121");
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("101–121 of 121");
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Reports per page", exact: true })).toHaveValue("100");
  await expect(page.getByTestId("exports-page-range")).toHaveText("101–121 of 121");
  await page.getByRole("combobox", { name: "Reports per page", exact: true }).click();
  await page.getByRole("option", { name: "200", exact: true }).click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–121 of 121");
  await expect(page.getByTestId("exports-row-122")).toHaveCount(0);
  expect(state.unexpected).toEqual([]);
});

test("#194 keeps an empty snapshot frozen until explicit refresh", async ({ page }) => {
  const state = await fixture(page, 0);
  await page.goto("/reports/exported");
  await expect(page.getByTestId("exports-empty")).toContainText("No exported reports yet");
  await expect(page.getByTestId("exports-page-range")).toHaveText("0–0 of 0");
  await expect(page).toHaveURL(/snapshot=0/);
  await expect(page.getByRole("button", { name: "Previous page", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Next page", exact: true })).toBeDisabled();
  state.insert();
  await page.reload();
  await expect(page.getByTestId("exports-empty")).toBeVisible();
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByTestId("exports-row-1")).toContainText("fresh-export.csv");
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–1 of 1");
  expect(state.unexpected).toEqual([]);
});

test("#194 recovers malformed paging URLs and distinguishes an unmatched filename search", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/reports/exported?page=9007199254740992&size=7&snapshot=broken");
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–25 of 121");
  expect(state.requests[0].searchParams.get("offset")).toBe("0");
  expect(state.requests[0].searchParams.has("snapshot_id")).toBe(false);
  await page.getByRole("searchbox", { name: "Search export history", exact: true }).fill("  no-such-report  ");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByTestId("exports-empty")).toContainText("No reports match this file name.");
  await expect(page.getByTestId("exports-page-range")).toHaveText("0–0 of 0");
  await page.getByRole("searchbox", { name: "Search export history", exact: true }).fill("");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–25 of 121");
  expect(state.unexpected).toEqual([]);
});

test("#194 downloads original history bytes and surfaces a failed download without changing the page", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/reports/exported?page=5&snapshot=121");
  await expect(page.getByTestId("exports-row-1")).toBeVisible();
  const pendingDownload = page.waitForEvent("download");
  await page.getByTestId("exports-download-1").click();
  const download = await pendingDownload;
  expect(download.suggestedFilename()).toBe("report-001.csv");
  const stream = await download.createReadStream();
  if (!stream) throw new Error("The download did not produce a readable CSV");
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(CSV, "utf8"));
  state.setFailDownload(true);
  await page.getByTestId("exports-download-1").click();
  await expect(page.getByRole("alert")).toHaveText("Download unavailable");
  await expect(page.getByTestId("exports-page-range")).toHaveText("101–121 of 121");
  expect(state.unexpected).toEqual([]);
});

test("#194 preserves a later page when deletion is canceled or rejected", async ({ page }) => {
  const state = await fixture(page, 101);
  await page.goto("/reports/exported?page=5&snapshot=101");
  await expect(page.getByTestId("exports-row-1")).toBeVisible();
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByTestId("exports-delete-1").click();
  expect(state.deleted).toEqual([]);
  state.setFailDelete(true);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByTestId("exports-delete-1").click();
  await expect(page.getByRole("alert")).toHaveText("Delete unavailable");
  await expect(page.getByTestId("exports-page-range")).toHaveText("101–101 of 101");
  await expect(page.getByTestId("exports-row-1")).toBeVisible();
  expect(state.deleted).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test("#194 returning through the sidebar opens a fresh window within the cache lifetime", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/reports/exported");
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–25 of 121");
  await expect(page).toHaveURL(/snapshot=121/);
  await page.getByTestId("app-sidebar").locator('a[href="/users"]').click();
  await expect(page.getByRole("heading", { name: "Users", exact: true })).toBeVisible();
  state.insert();
  const link = page.getByTestId("app-sidebar").locator('a[href="/reports/exported"]');
  if (!(await link.isVisible())) await page.getByTestId("app-nav-reports").click();
  await link.click();
  await expect(page.getByTestId("exports-page-range")).toHaveText("1–25 of 122");
  await expect(page.getByTestId("exports-row-122")).toContainText("fresh-export.csv");
  await expect(page).toHaveURL(/snapshot=122/);
  expect(state.unexpected).toEqual([]);
});

// 写操作触发缓存失效后，当前页与冻结窗口不得被重置。
// 触发方式用页内真实控件（删除一行）：本页没有导出入口，新导出只能发生在别的页面，
// 而「新导出后回到本页可见」已由上面的 sidebar 用例覆盖；此前这里 import 源码模块
// (/web/src/lib/exports.ts) 在 preview 产物下根本不存在，属于用例自身不可达。
test("#194 invalidating export history from a page write retains the active page and snapshot", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/reports/exported?page=2&snapshot=121");
  await expect(page.getByTestId("exports-page-range")).toHaveText("26–50 of 121");
  const readsBeforeWrite = state.requests.length;
  page.on("dialog", (dialog) => dialog.accept());
  await page.getByTestId("exports-delete-90").click();
  await expect.poll(() => state.deleted.includes("90")).toBe(true);
  // 失效后的重读是异步的：等它发生，再断言它仍带着冻结窗口。
  await expect.poll(() => state.requests.length).toBeGreaterThan(readsBeforeWrite);
  expect(state.requests.at(-1)?.searchParams.get("snapshot_id")).toBe("121");
  expect(new URL(page.url()).searchParams.get("page")).toBe("2");
  await expect(page.getByTestId("exports-page-range")).toHaveText("26–50 of 120");
  await expect(page.getByTestId("exports-row-96")).toBeVisible();
  await expect(page.getByTestId("exports-row-90")).toHaveCount(0);
  expect(state.unexpected).toEqual([]);
});

test("#194 export history renders in the shared Mantine table", async ({ page }) => {
  await fixture(page);
  await page.goto("/reports/exported");
  await expect(page.getByTestId("exports-table")).toHaveAttribute("data-mantine-table", "exports");
  await expect(page.getByTestId("exports-row-121")).toContainText("report-121.csv");
});
