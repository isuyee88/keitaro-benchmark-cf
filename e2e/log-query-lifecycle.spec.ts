import { expect, test, type Page } from "@playwright/test";

const INITIAL = "2026-11-10T20:30:51.310Z";
const REFRESHED = "2026-11-10T20:36:12.345Z";
type LogKind = "clicks" | "conversions";

async function mockLog(page: Page, kind: LogKind) {
  const requests: URL[] = [];
  const rows = Array.from({ length: 31 }, (_, index) => {
    const timestamp = new Date(Date.parse(INITIAL) - (index + 1) * 1000).toISOString();
    return {
      id: 31 - index,
      clickId: `click-${31 - index}`,
      conversionId: `conversion-${31 - index}`,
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
      revenue: 0,
      payout: 0,
      cost: 0,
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
    const pageRows = matching.slice(0, size);
    const hasMore = matching.length > size;
    const tail = pageRows.at(-1);
    return route.fulfill({
      json: {
        ok: true,
        rows: pageRows,
        has_more: hasMore,
        next_before: hasMore ? tail!.ts : null,
        next_before_id: hasMore ? (kind === "clicks" ? tail!.clickId : tail!.id) : null,
      },
    });
  });
  return { requests, rows };
}

for (const kind of ["clicks", "conversions"] as const) {
  test(`${kind}: live snapshot includes the current bucket, stays fixed while paging and advances on refresh`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(INITIAL));
    const { requests, rows } = await mockLog(page, kind);
    await page.goto(`/reports/${kind}`);
    await expect(page.getByTestId("page-range")).toHaveText("1–25");
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe(INITIAL);
    expect(requests.at(-1)!.searchParams.get("since_iso")).toBe("2026-11-10T16:00:00.000Z");

    await page.clock.setFixedTime(new Date(REFRESHED));
    rows.unshift({
      ...rows[0],
      id: 32,
      clickId: "new-click",
      conversionId: "new-conversion",
      ts: "2026-11-10T20:35:00.000Z",
      createdAt: "2026-11-10T20:35:00.000Z",
    });
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await expect(page.getByTestId("page-range")).toHaveText("26–31");
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe(INITIAL);
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await expect(page.getByTestId("page-range")).toHaveText("1–25");
    await expect(
      page.getByRole("cell", { name: kind === "clicks" ? "new-click" : "new-conversion", exact: true }),
    ).toBeVisible();
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe(REFRESHED);
    expect(requests.at(-1)!.searchParams.has("before")).toBe(false);

    const count = requests.length;
    await page.getByRole("button", { name: "刷新", exact: true }).click();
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
    await page.getByRole("button", { name: "刷新", exact: true }).click();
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
    await page.clock.setFixedTime(new Date("2026-11-10T16:00:00.001Z"));
    await page.getByRole("button", { name: "刷新", exact: true }).click();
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
    await expect.poll(() => requests.at(-1)?.searchParams.get("since_iso")).toBe("2026-11-10T16:00:00.000Z");
    expect(requests.at(-1)!.searchParams.has("before")).toBe(false);
  });
}
