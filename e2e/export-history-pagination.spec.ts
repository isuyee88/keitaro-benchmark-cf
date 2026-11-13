import { expect, test, type Page } from "@playwright/test";
import { mockBrandingApi } from "./helpers";

const CREATED = "2026-11-10T12:00:00.000Z";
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
  const requests: URL[] = [];
  const unexpected: string[] = [];
  const deleted: string[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (path === "/api/admin/auth/me") return route.fulfill({ json: { ok: true, sub: "admin" } });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { currency: "EUR" } });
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
      deleted.push(item[1]);
      rows = rows.filter((row) => row.id !== item[1]);
      return route.fulfill({ json: { ok: true, deleted: true } });
    }
    if (item?.[2] && method === "GET") {
      return route.fulfill({ contentType: "text/csv; charset=utf-8", body: "currency,date\r\nEUR,2026-11-10\r\n" });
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
    insert: () => {
      const id = String(Math.max(...rows.map((row) => Number(row.id))) + 1);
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
  await expect(page.getByRole("alert")).toContainText("History unavailable");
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
