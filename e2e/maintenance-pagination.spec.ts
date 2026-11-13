import { expect, test, type Page } from "@playwright/test";
import { mockBrandingApi } from "./helpers";

const NOW = "2026-11-13T00:00:00.000Z";
const LATER = "2026-11-13T01:00:00.000Z";
const TS = "2026-11-12T00:00:00.000Z";
async function fixture(page: Page) {
  await page.clock.setFixedTime(new Date(NOW));
  const requests: URL[] = [];
  const unexpected: string[] = [];
  let failNext = false;
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/admin/auth/me") return route.fulfill({ json: { ok: true, sub: "admin" } });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { currency: "USD" } });
    const system = path === "/api/admin/rollup/status";
    const kind = path.endsWith("/clicks") ? "clicks" : "conversions";
    if (system || path === "/api/admin/clicks" || path === "/api/admin/conversions") {
      requests.push(url);
      if (failNext && url.searchParams.has("before")) {
        failNext = false;
        return route.fulfill({ status: 503, json: { error: "Temporary page failure" } });
      }
      const limit = Number(url.searchParams.get("limit") ?? (system ? 48 : 100));
      const before = url.searchParams.get("before");
      const beforeId = url.searchParams.get("before_id");
      const records = Array.from({ length: system ? 51 : 103 }, (_, i) => {
        const id = 103 - i;
        return {
          id,
          clickId: String(id).padStart(4, "0"),
          conversionId: `conversion-${id}`,
          ts: TS,
          createdAt: TS,
          status: "approved",
          conversionType: "sale",
          revenue: 1,
          country: "US",
          device: "desktop",
          campaignId: "camp",
          offerId: i === 102 ? "late-needle" : "offer",
          hour: new Date(Date.parse(NOW) - (i + 1) * 3600_000).toISOString(),
          rows: 1,
          ok: i !== 50,
          error: i === 50 ? "old-system-failure" : null,
          updatedAt: TS,
        };
      }).filter(
        (r) =>
          !before ||
          (system
            ? r.hour < before
            : r.ts < before ||
              (r.ts === before && (kind === "clicks" ? r.clickId < beforeId! : r.id < Number(beforeId)))),
      );
      const rows = records.slice(0, limit);
      const hasMore = records.length > limit;
      const tail = rows.at(-1);
      return route.fulfill({
        json: {
          ok: true,
          runs: rows,
          rows,
          limit,
          has_more: hasMore,
          until_iso: url.searchParams.get("until_iso") ?? NOW,
          context_snapshot_iso: url.searchParams.get("context_snapshot_iso") ?? NOW,
          next_before: hasMore ? (system ? tail!.hour : TS) : null,
          next_before_id: hasMore ? (kind === "clicks" ? tail!.clickId : tail!.id) : null,
        },
      });
    }
    unexpected.push(`${route.request().method()} ${path}`);
    return route.fulfill({ status: 501, json: { error: "Unmocked request" } });
  });
  await mockBrandingApi(page);
  await page.goto("/maintenance/logs");
  return {
    requests,
    unexpected,
    failOnePage: () => {
      failNext = true;
    },
  };
}

test("#193 Traffic search explicitly covers the current page and can find record 103", async ({ page }) => {
  const state = await fixture(page);
  await page.getByRole("button", { name: "Traffic log", exact: true }).click();
  await expect(page.getByRole("button", { name: "Clean log", exact: true })).toHaveAttribute(
    "title",
    "Traffic log is stored in Analytics Engine and cannot be deleted; it expires by retention only",
  );
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  await expect(page.getByText(/Search and summary apply to the current page only/)).toBeVisible();
  await page.getByLabel("日志搜索").fill("late-needle");
  await expect(page.getByTestId("logs-table")).not.toContainText("late-needle");
  await page.getByRole("button", { name: "Next log page", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("101–103");
  await expect(page.getByTestId("logs-table")).toContainText("late-needle");
  await page
    .getByTestId("maintenance-logs")
    .screenshot({ path: ".gstack/gallery-pagination-20261113/traffic-page-2.png" });
  const request = state.requests.at(-1)!;
  expect(request.searchParams.get("before")).toBe(TS);
  expect(request.searchParams.get("before_id")).toBe("0004");
  await expect(page.getByRole("button", { name: "Next log page", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Previous log page", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  expect(state.unexpected).toEqual([]);
});

test("#193 Received postbacks retry the failed page with both cursor fields and preserve context snapshot", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.getByRole("button", { name: "Received postbacks", exact: true }).click();
  await expect(page.getByRole("button", { name: "Clean log", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Clean log", exact: true })).toHaveAttribute(
    "title",
    "Received conversion history has no clean API",
  );
  await expect(page.getByTestId("logs-summary-total")).toHaveText(/100/);
  state.failOnePage();
  await page.getByRole("button", { name: "Next log page", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Temporary page failure");
  await expect(page.getByTestId("logs-summary")).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "No data", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Retry page", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("101–103");
  await expect(page.getByTestId("logs-summary-total")).toHaveText(/3/);
  const last = state.requests.at(-1)!;
  expect(last.searchParams.get("before_id")).toBe("4");
  expect(last.searchParams.get("context_snapshot_iso")).toBe(NOW);
  expect(state.requests.at(-2)!.search).toBe(last.search);
  expect(state.unexpected).toEqual([]);
});

test("#193 browsing freezes the seven-day window and Reload advances it while resetting cursors", async ({ page }) => {
  const state = await fixture(page);
  await page.getByRole("button", { name: "Traffic log", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  await page.clock.setFixedTime(new Date(LATER));
  await page.getByRole("button", { name: "Next log page", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("101–103");
  expect(state.requests.at(-1)!.searchParams.get("until_iso")).toBe(NOW);
  await page.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  const latest = state.requests.at(-1)!;
  expect(latest.searchParams.get("until_iso")).toBe(LATER);
  expect(latest.searchParams.get("since_iso")).toBe("2026-11-06T01:00:00.000Z");
  expect(latest.searchParams.has("before")).toBe(false);
  expect(state.unexpected).toEqual([]);
});

test("System history exposes old failures beyond 48 records and resets when switching tabs", async ({ page }) => {
  const state = await fixture(page);
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–48");
  await page.getByRole("button", { name: "Next log page", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("49–51");
  await expect(page.getByTestId("logs-table")).toContainText("old-system-failure");
  await page
    .getByTestId("maintenance-logs")
    .screenshot({ path: ".gstack/gallery-pagination-20261113/system-page-2.png" });
  await page.getByLabel("日志搜索").fill("old-system-failure");
  await page.getByRole("button", { name: "Traffic log", exact: true }).click();
  await expect(page.getByLabel("日志搜索")).toHaveValue("");
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  expect(state.requests.at(-1)!.searchParams.has("before")).toBe(false);
  expect(state.unexpected).toEqual([]);
});

test("empty history and a failed first load remain distinct and recoverable", async ({ page }) => {
  const state = await fixture(page);
  let fail = true;
  await page.route("**/api/admin/clicks?**", (route) =>
    route.fulfill(
      fail
        ? { status: 503, json: { error: "History unavailable" } }
        : { json: { ok: true, rows: [], next_before: null } },
    ),
  );
  await page.getByRole("button", { name: "Traffic log", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("History unavailable");
  await expect(page.getByRole("cell", { name: "No data", exact: true })).toHaveCount(0);
  fail = false;
  await page.getByRole("button", { name: "Retry page", exact: true }).click();
  await expect(page.getByRole("cell", { name: "No data", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Next log page", exact: true })).toBeDisabled();
  await expect(page.getByTestId("logs-page-range")).toHaveText("");
  expect(state.unexpected).toEqual([]);
});

test("System cleanup cancellation, failure, and retry preserve the chosen cutoff and history page", async ({
  page,
}) => {
  const state = await fixture(page);
  const cleanRequests: Array<{ scope: string; before: string }> = [];
  let fail = true;
  await page.route("**/api/admin/logs/clean", (route) => {
    cleanRequests.push(route.request().postDataJSON());
    return route.fulfill(
      fail ? { status: 503, json: { error: "Cleanup unavailable" } } : { json: { ok: true, deleted: 2 } },
    );
  });
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–48");
  await page.getByRole("button", { name: "Next log page", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("49–51");
  const clean = page.getByRole("button", { name: "Clean log", exact: true });
  const dialog = page.getByRole("dialog", { name: "Clean log", exact: true });
  await clean.click();
  await expect(dialog.getByLabel("Delete entries before")).toHaveValue("2026-11-06");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(cleanRequests).toEqual([]);
  await clean.click();
  await dialog.getByLabel("Delete entries before").fill("");
  await expect(dialog.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
  await dialog.getByLabel("Delete entries before").fill("2026-11-01");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByTestId("clean-result")).toContainText("Clean failed: Cleanup unavailable");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Delete entries before")).toHaveValue("2026-11-01");
  await expect(page.getByTestId("logs-page-range")).toHaveText("49–51");
  fail = false;
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByTestId("clean-result")).toContainText("Deleted 2 row(s) older than 2026-11-01.");
  await expect(dialog).toHaveCount(0);
  expect(cleanRequests).toEqual([
    { scope: "system", before: "2026-11-01T00:00:00.000Z" },
    { scope: "system", before: "2026-11-01T00:00:00.000Z" },
  ]);
  await expect(page.getByTestId("logs-page-range")).toHaveText("49–51");
  expect(state.unexpected).toEqual([]);
});

test("SSL remains read-only and switching back starts a fresh System history window", async ({ page }) => {
  const state = await fixture(page);
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–48");
  await page.getByRole("button", { name: "Next log page", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("49–51");
  await page.getByRole("button", { name: "SSL", exact: true }).click();
  await expect(page.getByTestId("logs-table")).toContainText("TLS certificate and renewal are managed by Cloudflare");
  await expect(page.getByRole("navigation", { name: "Log pages" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reload", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Clean log", exact: true })).toBeDisabled();
  await page.getByLabel("日志搜索").fill("does-not-match");
  await expect(page.getByTestId("logs-table")).not.toContainText("TLS certificate");
  await page.clock.setFixedTime(new Date(LATER));
  await page.getByRole("button", { name: "System", exact: true }).click();
  await expect(page.getByLabel("日志搜索")).toHaveValue("");
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–48");
  const latest = state.requests.at(-1)!;
  expect(latest.searchParams.get("until_iso")).toBe(LATER);
  expect(latest.searchParams.has("before")).toBe(false);
  expect(state.unexpected).toEqual([]);
});
