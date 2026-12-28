import { expect, test, type Page } from "@playwright/test";

import { mockEntityFallbackLists, mockNotificationsApi, seedLocale } from "./helpers";

const INITIAL = "2026-11-10T20:30:51.310Z";
const REFRESHED = "2026-11-10T20:36:12.345Z";
type LogKind = "clicks" | "conversions";

async function mockLog(page: Page, kind: LogKind, rowCount = 31) {
  await seedLocale(page);
  // Shell 与日志页首屏会请求通知/bootstrap、campaigns/offers 下拉；缺桩会 401 清 token 并跳登录。
  await mockNotificationsApi(page);
  await mockEntityFallbackLists(page);
  // URL 携带 filters 时，筛选值会按实体 id 解析展示名（如 campaign-a）；缺详情桩同样会 401 跳登录。
  await page.route(
    /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)\/[^/?]+$/,
    (route) => {
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
      return route.fulfill({ json: { ok: true, row: { id, name: `Entity ${id}` } } });
    },
  );
  await page.route("**/api/rum", (route) => route.fulfill({ json: { ok: true } }));
  const requests: URL[] = [];
  const rows = Array.from({ length: rowCount }, (_, index) => {
    const timestamp = new Date(Date.parse(INITIAL) - (index + 1) * 1000).toISOString();
    return {
      id: rowCount - index,
      clickId: `click-${rowCount - index}`,
      conversionId: `conversion-${rowCount - index}`,
      ts: timestamp,
      createdAt: timestamp,
      campaignId: "campaign-a",
      offerId: "offer-a",
      flowId: null,
      landingId: null,
      sourceId: null,
      status: "approved",
      conversionType: "sale",
      statusRaw: "sale",
      revenue: 1 + ((rowCount - index) % 7),
      payout: 0.5,
      cost: 1 + ((rowCount - index) % 7),
      currency: "USD",
      isUnique: false,
      attributed: false,
    };
  });
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { ok: true, currency: "USD" } }));
  await page.route(`**/api/admin/${kind}?**`, (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const since = Date.parse(url.searchParams.get("since_iso")!);
    const until = Date.parse(url.searchParams.get("until_iso")!);
    const before = url.searchParams.get("before");
    const size = Number(url.searchParams.get("limit") ?? 25);
    const matching = rows.filter(
      (row) => Date.parse(row.ts) >= since && Date.parse(row.ts) < until && (!before || row.ts < before),
    );
    const sort = url.searchParams.get("sort");
    const order = url.searchParams.get("order") === "desc" ? -1 : 1;
    const ordered = sort
      ? [...matching].sort((a, b) => (a.cost - b.cost || a.ts.localeCompare(b.ts) || a.id - b.id) * order)
      : matching;
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const pageRows = ordered.slice(offset, offset + size);
    const hasMore = ordered.length > offset + size;
    const tail = pageRows.at(-1);
    return route.fulfill({
      json: {
        ok: true,
        context_snapshot_iso: url.searchParams.get("context_snapshot_iso") ?? "2026-11-10T20:31:00.000Z",
        rows: pageRows,
        has_more: hasMore,
        next_before: hasMore ? tail!.ts : null,
        next_before_id: hasMore ? (kind === "clicks" ? tail!.clickId : tail!.id) : null,
      },
    });
  });
  return { requests, rows };
}

test("conversions: legacy cursor times reopen the same page and preserve the context snapshot", async ({ page }) => {
  await page.clock.setFixedTime(new Date(INITIAL));
  const { requests, rows } = await mockLog(page, "conversions");
  const cutoff = rows[24];
  const contextSnapshotIso = "2026-11-10T20:30:45.000Z";
  for (const before of [
    cutoff.ts.replace("20:", "21:").replace("Z", "+01:00"),
    cutoff.ts.replace("T", " ").replace("Z", ""),
  ]) {
    const params = new URLSearchParams({
      cols: "conversionId",
      snapshot: INITIAL,
      page: "1",
      cursors: JSON.stringify([null, { before, beforeId: cutoff.id, contextSnapshotIso }]),
    });
    await page.goto(`/reports/conversions?${params}`);
    await expect(page.getByTestId("page-range")).toHaveText("26–31");
    await expect(
      page.getByRole("button", { name: `View conversion details ${rows[25].conversionId}`, exact: true }),
    ).toBeVisible();
    expect(requests.at(-1)!.searchParams.get("before")).toBe(cutoff.ts);
    expect(requests.at(-1)!.searchParams.get("before_id")).toBe(String(cutoff.id));
    expect(requests.at(-1)!.searchParams.get("context_snapshot_iso")).toBe(contextSnapshotIso);
    expect(new URL(page.url()).searchParams.get("page")).toBe("1");
  }
});

test("conversions: legacy context snapshot survives paging, browser history and export", async ({ page }) => {
  await page.clock.setFixedTime(new Date(INITIAL));
  const { requests, rows } = await mockLog(page, "conversions");
  await page.route("**/api/admin/exports**", (route) => route.fulfill({ json: { ok: true } }));
  const contextSnapshotIso = "2026-11-10T20:30:45.000Z";
  const params = new URLSearchParams({
    snapshot: INITIAL,
    page: "1",
    cursors: JSON.stringify([null, { before: rows[24].ts, beforeId: rows[24].id, contextSnapshotIso }]),
  });
  await page.goto(`/reports/conversions?${params}`);
  await expect(page.getByTestId("page-range")).toHaveText("26–31");
  const expectSnapshot = () => {
    expect(requests.at(-1)!.searchParams.get("context_snapshot_iso")).toBe(contextSnapshotIso);
    expect(new URL(page.url()).searchParams.get("snapshot")).toBe(INITIAL);
  };
  expectSnapshot();
  await page.getByRole("button", { name: /上一页|Previous page/ }).click();
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  expectSnapshot();
  await page.goBack();
  await expect(page.getByTestId("page-range")).toHaveText("26–31");
  expectSnapshot();
  await page.goForward();
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  const download = page.waitForEvent("download");
  const requestCount = requests.length;
  await page.getByRole("button", { name: "Export matching rows" }).click();
  await download;
  expect(requests.length).toBeGreaterThan(requestCount);
  expectSnapshot();
  expect(requests.every((request) => request.searchParams.get("context_snapshot_iso") === contextSnapshotIso)).toBe(
    true,
  );
});

for (const kind of ["clicks", "conversions"] as const) {
  for (const expired of [false, true]) {
    test(`${kind}: deep bookmark survives ${expired ? "expired session" : "signed out"} login`, async ({ page }) => {
      await page.clock.setFixedTime(new Date(INITIAL));
      if (!expired) await page.addInitScript(() => localStorage.removeItem("admin.token"));
      const { requests, rows } = await mockLog(page, kind, 25026);
      if (expired) {
        await page.route(`**/api/admin/${kind}?**`, (route) => route.fulfill({ status: 401, json: { ok: false } }), {
          times: 1,
        });
      }
      await page.route("**/api/admin/auth/login", (route) =>
        route.fulfill({ json: { ok: true, token: "e2e-restored" } }),
      );
      const documents: string[] = [];
      page.on("request", (request) => {
        if (request.resourceType() === "document") documents.push(request.url());
      });
      const chain = Array.from({ length: 999 }, (_, index) => {
        const row = rows[(index + 1) * 25 - 1];
        return { before: row.ts, beforeId: kind === "clicks" ? row.clickId : row.id };
      });
      const fragment = new URLSearchParams({ cursors: JSON.stringify([null, ...chain]) });
      const params = new URLSearchParams({
        cols: kind === "clicks" ? "clickId" : "conversionId",
        snapshot: INITIAL,
        since: "2026-11-10T00:00:00.000Z",
        until: INITIAL,
        page: "999",
      });
      await page.goto(`/reports/${kind}?${params}#${fragment}`);
      await expect(page.getByLabel("Username")).toBeVisible();
      const loginUrl = new URL(page.url());
      expect(loginUrl.pathname).toBe("/login");
      expect(loginUrl.search.length).toBeLessThan(600);
      expect(loginUrl.hash.length).toBeGreaterThan(65_536);
      await page.getByLabel("Username").fill("admin");
      await page.getByLabel("Password", { exact: true }).fill("e2e-mock-password");
      await page.getByRole("button", { name: "Login", exact: true }).click();
      await expect(page.getByTestId("page-range")).toHaveText("24976–25000");
      const first = rows[24975];
      await expect(
        page.getByRole("button", {
          name: `View ${kind === "clicks" ? "click" : "conversion"} details ${kind === "clicks" ? first.clickId : first.conversionId}`,
          exact: true,
        }),
      ).toBeVisible();
      expect(requests.at(-1)?.searchParams.get("before")).toBe(rows[24974].ts);
      expect(
        documents.every((value) => {
          const url = new URL(value);
          return (url.pathname + url.search).length < 600;
        }),
      ).toBe(true);
    });
  }
  test(`${kind}: deep default cursor link reopens through the document server and preserves navigation`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(INITIAL));
    const { requests, rows } = await mockLog(page, kind, 25026);
    const chain = Array.from({ length: 999 }, (_, index) => {
      const row = rows[(index + 1) * 25 - 1];
      return { before: row.ts, beforeId: kind === "clicks" ? row.clickId : row.id };
    });
    const fragment = new URLSearchParams({ cursors: JSON.stringify([null, ...chain]) });
    const params = new URLSearchParams({
      cols: kind === "clicks" ? "clickId" : "conversionId",
      snapshot: INITIAL,
      since: "2026-11-10T00:00:00.000Z",
      until: INITIAL,
      page: "999",
    });
    const document = await page.goto(`/reports/${kind}?${params}#${fragment}`);
    expect(document?.status()).toBe(200);
    await expect(page.getByTestId("page-range")).toHaveText("24976–25000");
    const next = page.getByRole("button", { name: /下一页|Next page/ });
    await next.click();
    await expect(page.getByTestId("page-range")).toHaveText("25001–25025");
    await expect(next).toBeDisabled();
    const link = new URL(page.url());
    expect(link.search.length).toBeLessThan(500);
    expect(link.hash.length).toBeGreaterThan(65_536);
    const reopened = await page.reload();
    expect(reopened?.status()).toBe(200);
    await expect(page.getByTestId("page-range")).toHaveText("25001–25025");
    expect(requests.at(-1)?.searchParams.get("before")).toBe(rows[24999].ts);
    await page.getByRole("button", { name: /上一页|Previous page/ }).click();
    await expect(page.getByTestId("page-range")).toHaveText("24976–25000");
    await page.goBack();
    await expect(page.getByTestId("page-range")).toHaveText("25001–25025");
    await page.goForward();
    await expect(page.getByTestId("page-range")).toHaveText("24976–25000");
  });

  test(`${kind}: the last supported page keeps its rows and only allows going back`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(INITIAL));
    const { requests } = await mockLog(page, kind, 25026);
    const params = new URLSearchParams({
      cols: kind === "clicks" ? "clickId" : "conversionId",
      sort: kind === "clicks" ? "cost" : "revenue",
      order: "asc",
      snapshot: INITIAL,
      since: "2026-11-10T00:00:00.000Z",
      until: INITIAL,
      page: "1000",
      cursors: JSON.stringify(Array(1001).fill(null)),
    });
    await page.goto(`/reports/${kind}?${params}`);
    await expect(page.getByTestId("page-range")).toHaveText("25001–25025");
    expect(requests.at(-1)!.searchParams.get("offset")).toBe("25000");
    expect(new URL(page.url()).searchParams.get("page")).toBe("1000");
    await expect(page.getByRole("button", { name: /下一页|Next page/ })).toBeDisabled();
    const previous = page.getByRole("button", { name: /上一页|Previous page/ });
    await expect(previous).toBeEnabled();
    await previous.click();
    await expect(page.getByTestId("page-range")).toHaveText("24976–25000");
    await expect(page.getByRole("button", { name: /下一页|Next page/ })).toBeEnabled();
  });

  for (const invalidSnapshot of [false, true]) {
    test(`${kind}: ${invalidSnapshot ? "invalid snapshot resets" : "legacy URL restores"} a complete cursor page`, async ({
      page,
    }) => {
      await page.clock.setFixedTime(new Date(INITIAL));
      const { requests, rows } = await mockLog(page, kind);
      const cursor = { before: rows[24].ts, beforeId: kind === "clicks" ? rows[24].clickId : rows[24].id };
      const params = new URLSearchParams({
        since: "2026-11-10T20:00:00.000Z",
        until: INITIAL,
        page: "1",
        cursors: JSON.stringify([null, cursor]),
      });
      if (invalidSnapshot) params.set("snapshot", "invalid");
      await page.goto(`/reports/${kind}?${params}`);
      await expect(page.getByTestId("page-range")).toHaveText(invalidSnapshot ? "1–25" : "26–31");
      const expectedRow = rows[invalidSnapshot ? 0 : 25];
      await expect(
        page.getByRole("button", {
          name: `View ${kind === "clicks" ? "click" : "conversion"} details ${kind === "clicks" ? expectedRow.clickId : expectedRow.conversionId}`,
          exact: true,
        }),
      ).toBeVisible();
      expect(requests.at(-1)!.searchParams.get("before_id")).toBe(invalidSnapshot ? null : String(cursor.beforeId));
      expect(requests.at(-1)!.searchParams.get("since_iso")).toBe("2026-11-10T20:00:00.000Z");
    });
  }
  test(`${kind}: browser history restores column contents without resetting the cursor page`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(INITIAL));
    const { requests } = await mockLog(page, kind);
    const identity = kind === "clicks" ? "clickId" : "conversionId";
    const table = page.getByTestId(kind === "clicks" ? "click-table" : "conversion-table");
    await page.goto(`/reports/${kind}?cols=${identity}`);
    await expect(page.getByTestId("page-range")).toHaveText("1–25");
    await page.getByRole("button", { name: /下一页|Next page/ }).click();
    await expect(page.getByTestId("page-range")).toHaveText("26–31");
    const count = requests.length;
    await page.getByTestId("column-picker").click();
    await page.getByTestId("column-search").fill("Cost");
    await page.getByTestId("col-toggle-cost").check();
    await expect(table.locator('[data-col-key="cost"]')).toBeVisible();
    await expect(table.locator("tbody tr").first()).toContainText("$7.00");
    await expect.poll(() => new URL(page.url()).searchParams.get("cols")).toContain("cost");
    await page.goBack();
    await expect(table.locator('[data-col-key="cost"]')).toHaveCount(0);
    await expect(page.getByTestId("page-range")).toHaveText("26–31");
    await page.goForward();
    await expect(table.locator("tbody tr").first()).toContainText("$7.00");
    expect(requests.length).toBe(count);
  });
  for (const sorted of [false, true]) {
    test(`${kind}: ${sorted ? "sorted" : "cursor"} page restores its rows and observation window across reload and history`, async ({
      page,
    }) => {
      await page.clock.setFixedTime(new Date(INITIAL));
      const { requests, rows } = await mockLog(page, kind);
      const sort = kind === "clicks" ? "cost" : "revenue";
      await page.goto(`/reports/${kind}?range=3d${sorted ? `&sort=${sort}&order=asc` : ""}`);
      const ordered = sorted
        ? [...rows].sort((a, b) => a.cost - b.cost || a.ts.localeCompare(b.ts) || a.id - b.id)
        : rows;
      const record = (index: number) =>
        page.getByRole("button", {
          name: `View ${kind === "clicks" ? "click" : "conversion"} details ${kind === "clicks" ? ordered[index].clickId : ordered[index].conversionId}`,
          exact: true,
        });
      await expect(record(0)).toBeVisible();
      const initialSince = requests.at(-1)!.searchParams.get("since_iso");
      await page.getByRole("button", { name: /下一页|Next page/ }).click();
      await expect(page.getByTestId("page-range")).toHaveText("26–31");
      await expect(record(25)).toBeVisible();
      await expect(record(0)).toHaveCount(0);
      const contextSnapshot = requests.at(-1)!.searchParams.get("context_snapshot_iso");

      await page.clock.setFixedTime(new Date("2026-11-14T20:30:00Z"));
      await page.reload();
      await expect(page.getByTestId("page-range")).toHaveText("26–31");
      await expect(record(25)).toBeVisible();
      expect(requests.at(-1)!.searchParams.get("since_iso")).toBe(initialSince);
      expect(requests.at(-1)!.searchParams.get("until_iso")).toBe(INITIAL);
      if (kind === "conversions")
        expect(requests.at(-1)!.searchParams.get("context_snapshot_iso")).toBe(contextSnapshot);

      await page.goBack();
      await expect(record(0)).toBeVisible();
      await expect(record(25)).toHaveCount(0);
      await expect(page.getByTestId("page-range")).toHaveText("1–25");
      await page.goForward();
      await expect(record(25)).toBeVisible();
      await expect(record(0)).toHaveCount(0);
      await expect(page.getByTestId("page-range")).toHaveText("26–31");
    });
  }
  test(`${kind}: applying filters never refreshes the superseded query`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(INITIAL));
    const { requests } = await mockLog(page, kind);
    await page.goto(`/reports/${kind}`);
    await expect(page.getByTestId("page-range")).toHaveText("1–25");
    await page.getByRole("button", { name: /下一页|Next page/ }).click();
    await expect(page.getByTestId("page-range")).toHaveText("26–31");
    await page.getByTestId("filters").click();
    const dialog = page.getByRole("dialog", { name: "Filters", exact: true });
    await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
    await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("country");
    await dialog.getByLabel("Filter value 1", { exact: true }).fill("JP");
    const before = requests.length;
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await expect.poll(() => requests.at(-1)?.searchParams.get("filters")).toContain('"JP"');
    await expect(page.getByTestId("page-range")).toHaveText("1–25");
    expect(requests.slice(before).every((url) => url.searchParams.get("filters")?.includes('"JP"'))).toBe(true);
  });

  test(`${kind}: refreshing after Back to a historical query always requests fresh data`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(INITIAL));
    const { requests } = await mockLog(page, kind);
    const params = new URLSearchParams({ since: "2026-11-10T20:00:00.000Z", until: INITIAL });
    await page.goto(`/reports/${kind}?${params}`);
    await expect(page.getByTestId("page-range")).toHaveText("1–25");
    const first = requests.length;
    await page.getByRole("button", { name: /Refresh|刷新/, exact: true }).click();
    await expect.poll(() => requests.length).toBeGreaterThan(first);
    await page.getByTestId("filters").click();
    const dialog = page.getByRole("dialog", { name: "Filters", exact: true });
    await dialog.getByRole("button", { name: "Date range", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Date range", exact: true })
      .getByRole("button", { name: "Yesterday", exact: true })
      .click();
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("yesterday");
    await page.goBack();
    await expect(page.getByTestId("page-range")).toHaveText("1–25");
    const returned = requests.length;
    await page.getByRole("button", { name: /Refresh|刷新/, exact: true }).click();
    await expect.poll(() => requests.length).toBeGreaterThan(returned);
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe(INITIAL);
    if (kind === "conversions") expect(requests.at(-1)!.searchParams.get("context_snapshot_iso")).toBe(INITIAL);
  });
  test(`${kind}: malformed URL filters fail closed until the user resets the query`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(INITIAL));
    const { requests } = await mockLog(page, kind);
    await page.goto(`/reports/${kind}?filters=broken`);
    await expect(page.getByRole("button", { name: "Reset query", exact: true })).toBeVisible();
    expect(requests).toHaveLength(0);
    await expect(page.getByTestId("export")).toBeDisabled();
    await page.getByRole("button", { name: "Reset query", exact: true }).click();
    await expect(page.getByTestId("page-range")).toHaveText("1–25");
  });
  test(`${kind}: live snapshot includes the current bucket, stays fixed while paging and advances on refresh`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(INITIAL));
    const { requests, rows } = await mockLog(page, kind);
    await page.goto(`/reports/${kind}`);
    await expect(page.getByTestId("page-range")).toHaveText("1–25");
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe(INITIAL);
    expect(requests.at(-1)!.searchParams.get("since_iso")).toBe(
      kind === "clicks" ? "2026-11-10T16:00:00.000Z" : "2026-11-03T20:30:51.310Z",
    );

    await page.clock.setFixedTime(new Date(REFRESHED));
    rows.unshift({
      ...rows[0],
      id: 32,
      clickId: "new-click",
      conversionId: "new-conversion",
      ts: "2026-11-10T20:35:00.000Z",
      createdAt: "2026-11-10T20:35:00.000Z",
    });
    await page.getByRole("button", { name: /下一页|Next page/, exact: true }).click();
    await expect(page.getByTestId("page-range")).toHaveText("26–31");
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe(INITIAL);
    if (kind === "conversions") expect(requests.at(-1)!.searchParams.get("context_snapshot_iso")).toBe(INITIAL);
    await page.getByRole("button", { name: /Refresh|刷新/, exact: true }).click();
    await expect(page.getByTestId("page-range")).toHaveText("1–25");
    const refreshedId = kind === "clicks" ? "new-click" : "new-conversion";
    const refreshedRecord = page
      .getByTestId(kind === "clicks" ? "click-table" : "conversion-table")
      .getByRole("button", {
        name: `View ${kind === "clicks" ? "click" : "conversion"} details ${refreshedId}`,
        exact: true,
      });
    await expect(refreshedRecord).toBeVisible();
    await expect(refreshedRecord).toHaveText(refreshedId);
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe(REFRESHED);
    expect(requests.at(-1)!.searchParams.has("before")).toBe(false);
    if (kind === "conversions") expect(requests.at(-1)!.searchParams.get("context_snapshot_iso")).toBe(REFRESHED);

    const count = requests.length;
    await page.getByRole("button", { name: /Refresh|刷新/, exact: true }).click();
    await expect.poll(() => requests.length).toBeGreaterThan(count);
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe(REFRESHED);
  });

  test(`${kind}: date, filters and size restore from URL and refresh preserves a fixed historical range`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(INITIAL));
    const { requests } = await mockLog(page, kind);
    const filters = [{ field: "campaignId", operator: "EQUALS", values: ["campaign-a"] }];
    const params = new URLSearchParams({
      since: "2026-11-10T20:00:00.000Z",
      until: "2026-11-10T20:30:51.000Z",
      filters: JSON.stringify(filters),
      size: "100",
    });
    await page.goto(`/reports/${kind}?${params}`);
    await expect(page.getByTestId("page-range")).toHaveText("1–31");
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe("2026-11-10T20:30:51.000Z");
    expect(requests.at(-1)!.searchParams.get("since_iso")).toBe("2026-11-10T20:00:00.000Z");
    expect(JSON.parse(requests.at(-1)!.searchParams.get("filters")!)).toEqual(filters);
    await expect(page.getByTestId("filters")).toHaveText("Filters (1)");

    await page.clock.setFixedTime(new Date(REFRESHED));
    const count = requests.length;
    await page.getByRole("button", { name: /Refresh|刷新/, exact: true }).click();
    await expect.poll(() => requests.length).toBeGreaterThan(count);
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe("2026-11-10T20:30:51.000Z");
    await page.reload();
    await expect(page.getByTestId("page-range")).toHaveText("1–31");
    expect(JSON.parse(requests.at(-1)!.searchParams.get("filters")!)).toEqual(filters);
  });

  test(`${kind}: Today refresh crosses the UTC+8 day boundary and browser Back restores the previous query`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date("2026-11-10T15:59:59.999Z"));
    const { requests } = await mockLog(page, kind);
    await page.goto(`/reports/${kind}?range=24h`);
    await expect.poll(() => requests.at(-1)?.searchParams.get("since_iso")).toBe("2026-11-09T16:00:00.000Z");
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe("2026-11-10T15:59:59.999Z");
    // 首屏会把初始 snapshot 规范化写入 URL（replace）；等它完成再点 Refresh，
    // 避免规范化 replace 与刷新 replace 竞争把 snapshot 覆盖回初始窗口（曾导致 Back 后仍请求旧窗口）。
    await expect.poll(() => new URL(page.url()).searchParams.get("snapshot")).toBe("2026-11-10T15:59:59.999Z");
    await page.clock.setFixedTime(new Date("2026-11-10T16:00:00.001Z"));
    await page.getByRole("button", { name: /Refresh|刷新/, exact: true }).click();
    await expect.poll(() => requests.at(-1)?.searchParams.get("since_iso")).toBe("2026-11-10T16:00:00.000Z");
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe("2026-11-10T16:00:00.001Z");

    await page.getByTestId("filters").click();
    const dialog = page.getByRole("dialog", { name: "Filters", exact: true });
    await dialog.getByRole("button", { name: "Date range", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Date range", exact: true })
      .getByRole("button", { name: "Yesterday", exact: true })
      .click();
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("yesterday");
    await page.goBack();
    await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("24h");
    // 后退恢复的是刷新后的 24h 观察快照（16:00:00.001），不是首屏的 15:59:59.999；
    // 同一 query key 仍命中缓存时不会再发网络请求，因此不能拿「最后一条请求」判断恢复结果
    // （最后一条可能是 yesterday 应用时的请求）。
    await expect.poll(() => new URL(page.url()).searchParams.get("snapshot")).toBe("2026-11-10T16:00:00.001Z");
    expect(requests.some((r) => r.searchParams.get("since_iso") === "2026-11-10T16:00:00.000Z")).toBe(true);
    expect(requests.at(-1)!.searchParams.has("before")).toBe(false);
  });
}
