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
    if (path === "/api/admin/auth/me")
      return route.fulfill({ json: { ok: true, sub: "admin", role: "administrator" } });
    if (path === "/api/admin/logs/system") return route.fulfill({ json: { ok: true, logs: [], next_before: null } });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { currency: "USD" } });
    const system = path === "/api/admin/rollup/status";
    const kind = path.endsWith("/clicks") ? "clicks" : "conversions";
    if (system || path === "/api/admin/clicks" || path === "/api/admin/conversions") {
      requests.push(url);
      if (failNext && url.searchParams.has("before")) {
        failNext = false;
        return route.fulfill({ status: 503, json: { error: "Temporary page failure" } });
      }
      const limit = Number(url.searchParams.get("limit") ?? (system ? 100 : 100));
      const before = url.searchParams.get("before");
      const beforeId = url.searchParams.get("before_id");
      // #528：检索已下沉到服务端，桩必须按 q / level / filters 过滤，否则测的是客户端旧行为。
      const rawFilters = url.searchParams.get("filters");
      const rules = rawFilters
        ? (JSON.parse(rawFilters) as Array<{ field: string; operator: string; values: string[] }>)
        : [];
      const needle = (field: "clickId" | "conversionId") =>
        rules.find((r) => r.field === field && r.operator === "CONTAINS")?.values[0];
      const q = url.searchParams.get("q") ?? "";
      const level = url.searchParams.get("level");
      // System 记录数 > 100，保证分页与“跨页命中”都真实可测。
      const records = Array.from({ length: system ? 151 : 103 }, (_, i) => {
        const id = (system ? 151 : 103) - i;
        return {
          id,
          clickId: String(id).padStart(4, "0"),
          conversionId: `conversion-${String(id).padStart(4, "0")}`,
          ts: TS,
          createdAt: TS,
          status: "approved",
          conversionType: "sale",
          revenue: 1,
          country: "US",
          device: "desktop",
          campaignId: "camp",
          offerId: "offer",
          hour: new Date(Date.parse(NOW) - (i + 1) * 3600_000).toISOString(),
          rows: 1,
          ok: i !== 150,
          error: i === 150 ? "old-system-failure" : null,
          updatedAt: TS,
        };
      })
        .filter(
          (r) => !before || (system ? r.hour < before : r.ts < before || (r.ts === before && r.id < Number(beforeId))),
        )
        .filter((r) => {
          if (system) {
            if (level === "ok" && !r.ok) return false;
            if (level === "error" && r.ok) return false;
            if (q && !`${r.hour} ${r.error ?? ""}`.toLowerCase().includes(q.toLowerCase())) return false;
            return true;
          }
          if (kind === "clicks") {
            const hit = q || needle("clickId");
            return !hit || r.clickId.toLowerCase().includes(hit.toLowerCase());
          }
          const hit = q || needle("conversionId");
          return !hit || r.conversionId.toLowerCase().includes(hit.toLowerCase());
        });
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

test("#528 Traffic search runs on the server and finds a click beyond the first page", async ({ page }) => {
  const state = await fixture(page);
  await page.getByRole("button", { name: "Traffic log", exact: true }).click();
  await expect(page.getByRole("button", { name: "Clean log", exact: true })).toHaveAttribute(
    "title",
    "Traffic log is stored in Analytics Engine and cannot be deleted; it expires by retention only",
  );
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  await expect(
    page.getByText(/Search runs on the server and covers every record in the window, not just this page/),
  ).toBeVisible();
  // click 0002 只在第二页；服务端检索应一次命中，无需翻页。
  await page.getByLabel("Log search").fill("0002");
  await expect(page.getByTestId("logs-table")).toContainText("0002");
  await expect(page.getByTestId("logs-table")).not.toContainText("0003");
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–1");
  await expect(page.getByRole("button", { name: "Next log page", exact: true })).toBeDisabled();
  const search = state.requests.filter((r) => r.searchParams.has("q")).at(-1)!;
  expect(search.searchParams.get("q")).toBe("0002");
  expect(search.searchParams.has("filters")).toBe(false);
  expect(search.searchParams.has("before")).toBe(false);
  expect(state.requests.at(-1)!.searchParams.has("q")).toBe(true);
  // 清空检索回到完整第一页。
  await page.getByLabel("Log search").fill("");
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  await expect(page.getByTestId("logs-table")).toContainText("0103");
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

test("#528 Received postbacks search by conversion id on the server", async ({ page }) => {
  const state = await fixture(page);
  await page.getByRole("button", { name: "Received postbacks", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  // conversion-0002 只在第二页。
  await page.getByLabel("Log search").fill("conversion-0002");
  await expect(page.getByTestId("logs-table")).toContainText("conversion-0002");
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–1");
  const search = state.requests.filter((r) => r.searchParams.has("q")).at(-1)!;
  expect(search.searchParams.get("q")).toBe("conversion-0002");
  expect(search.searchParams.has("filters")).toBe(false);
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

test("#528 System search finds an old failure beyond the first page without paging", async ({ page }) => {
  const state = await fixture(page);
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  await page.getByRole("button", { name: "Next log page", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("101–151");
  await expect(page.getByTestId("logs-table")).toContainText("old-system-failure");
  await page
    .getByTestId("maintenance-logs")
    .screenshot({ path: ".gstack/gallery-pagination-20261113/system-page-2.png" });
  // 从第二页发起检索，结果集回到第一页，且请求不再带游标。
  await page.getByLabel("Log search").fill("old-system-failure");
  await expect(page.getByTestId("logs-table")).toContainText("old-system-failure");
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–1");
  const search = state.requests.filter((r) => r.searchParams.has("q")).at(-1)!;
  expect(search.searchParams.get("q")).toBe("old-system-failure");
  expect(search.searchParams.has("before")).toBe(false);
  // 级别过滤同样在服务端执行。
  await page.getByLabel("Log search").fill("");
  await page.getByTestId("logs-level").selectOption("error");
  // 输入去抖 300ms：清空检索后的请求才不带 q。
  await expect
    .poll(
      () =>
        state.requests
          .filter((r) => r.searchParams.get("level") === "error")
          .at(-1)
          ?.searchParams.has("q") ?? null,
    )
    .toBe(false);
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–1");
  await expect(page.getByTestId("logs-table")).toContainText("ERROR");
  // 切 tab 清空检索并开新窗口。
  await page.getByRole("button", { name: "Traffic log", exact: true }).click();
  await expect(page.getByLabel("Log search")).toHaveValue("");
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  expect(state.unexpected).toEqual([]);
});

test("#535 switching tabs clears the first request and the System level", async ({ page }) => {
  const state = await fixture(page);
  await page.getByTestId("logs-level").selectOption("error");
  await page.getByLabel("Log search").fill("old-system-failure");
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–1");
  const start = state.requests.length;
  await page.getByRole("button", { name: "Traffic log", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  const target = state.requests.slice(start).filter((r) => r.pathname.endsWith("/clicks"));
  expect(target.length).toBeGreaterThan(0);
  for (const request of target) {
    expect(request.searchParams.has("q")).toBe(false);
    expect(request.searchParams.has("filters")).toBe(false);
    expect(request.searchParams.has("before")).toBe(false);
  }
  await page.getByRole("button", { name: "System", exact: true }).click();
  await expect(page.getByTestId("logs-level")).toHaveValue("");
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  expect(state.requests.at(-1)!.searchParams.has("level")).toBe(false);
  expect(state.unexpected).toEqual([]);
});

test("#535 a pending search cannot leak into another tab after its debounce expires", async ({ page }) => {
  const state = await fixture(page);
  const start = state.requests.length;
  await page.getByLabel("Log search").fill("stale-search");
  await page.getByRole("button", { name: "Received postbacks", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  await page.waitForTimeout(450);
  const target = state.requests.slice(start).filter((r) => r.pathname.endsWith("/conversions"));
  expect(target.length).toBeGreaterThan(0);
  for (const request of target) {
    expect(request.searchParams.has("q")).toBe(false);
    expect(request.searchParams.has("filters")).toBe(false);
  }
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
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  await page.getByRole("button", { name: "Next log page", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("101–151");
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
  await expect(page.getByTestId("logs-page-range")).toHaveText("101–151");
  fail = false;
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByTestId("clean-result")).toContainText("Deleted 2 row(s) older than 2026-11-01.");
  await expect(dialog).toHaveCount(0);
  expect(cleanRequests).toEqual([
    { scope: "system", before: "2026-11-01T00:00:00.000Z" },
    { scope: "system", before: "2026-11-01T00:00:00.000Z" },
  ]);
  await expect(page.getByTestId("logs-page-range")).toHaveText("101–151");
  expect(state.unexpected).toEqual([]);
});

test("SSL remains read-only and switching back starts a fresh System history window", async ({ page }) => {
  const state = await fixture(page);
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  await page.getByRole("button", { name: "Next log page", exact: true }).click();
  await expect(page.getByTestId("logs-page-range")).toHaveText("101–151");
  await page.getByRole("button", { name: "SSL", exact: true }).click();
  await expect(page.getByTestId("logs-table")).toContainText("TLS certificate and renewal are managed by Cloudflare");
  await expect(page.getByRole("navigation", { name: "Log pages" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reload", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Clean log", exact: true })).toBeDisabled();
  await page.getByLabel("Log search").fill("does-not-match");
  await expect(page.getByTestId("logs-table")).not.toContainText("TLS certificate");
  await page.clock.setFixedTime(new Date(LATER));
  await page.getByRole("button", { name: "System", exact: true }).click();
  await expect(page.getByLabel("Log search")).toHaveValue("");
  await expect(page.getByTestId("logs-page-range")).toHaveText("1–100");
  const latest = state.requests.at(-1)!;
  expect(latest.searchParams.get("until_iso")).toBe(LATER);
  expect(latest.searchParams.has("before")).toBe(false);
  expect(state.unexpected).toEqual([]);
});
