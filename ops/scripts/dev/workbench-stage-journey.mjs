import { createHash } from "node:crypto";
import {
  assertListPage,
  assertReport,
  listPath,
  reportPath,
  requireCheck,
  sortedIds,
} from "./workbench-stage-contract.mjs";

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const emptyScope = (scope) => ({ ...scope, q: `__workbench_empty_${hash(scope).slice(0, 24)}`, members: [] });

export async function runApiJourney(read, kind, scope) {
  const observations = [];
  for (const order of ["desc", "asc"]) {
    for (let offset = 0; offset < scope.members.length; offset += 25) {
      const started = performance.now();
      assertListPage(await read(listPath(kind, scope, order, offset, 25)), scope, order, offset, 25);
      observations.push({ order, offset, fresh: true, elapsedMs: Math.round(performance.now() - started) });
    }
    // Warm/cache path must retain the exact D1 member set and numeric ordering too.
    const warmStarted = performance.now();
    assertListPage(await read(listPath(kind, scope, order, 0, 25, false)), scope, order, 0, 25);
    observations.push({ order, offset: 0, fresh: false, elapsedMs: Math.round(performance.now() - warmStarted) });
  }
  assertListPage(await read(listPath(kind, scope, "desc", 0, 500)), scope, "desc", 0, 500);
  const total = assertReport(await read(reportPath(kind, scope)), kind, scope);
  const empty = emptyScope(scope);
  assertListPage(await read(listPath(kind, empty, "desc", 0, 25)), empty, "desc", 0, 25);
  requireCheck(assertReport(await read(reportPath(kind, empty)), kind, empty) === 0);
  return {
    name: `${kind}-real-api-filter-sort-pages-zero`,
    status: 0,
    rows: scope.members.length,
    clicks: total,
    matchingIdsSha256: hash(scope.members.map((member) => member.id).sort()),
    observations,
  };
}

export async function runBrowserJourney(page, base, kind, scope) {
  const { expect: playwrightExpect } = await import("@playwright/test");
  const expect = playwrightExpect.configure({ timeout: 25_000 });
  const table = page.getByTestId(`${kind}-table`);
  const footer = page.getByTestId(`${kind}-totals`);
  const expectedTotal = scope.members.reduce((sum, member) => sum + member.clicks, 0);
  const params = new URLSearchParams({
    q: scope.q,
    sort: "clicks",
    order: "desc",
    size: "25",
    since: scope.since,
    until: scope.until,
    ...(scope.group ? { group: scope.group } : {}),
    ...(scope.state ? { state: scope.state } : {}),
  });
  const response = (predicate) =>
    page.waitForResponse((res) => {
      const url = new URL(res.url());
      return (
        url.origin === base &&
        url.pathname === `/api/admin/${kind}` &&
        res.request().method() === "GET" &&
        predicate(url.searchParams)
      );
    });
  const readRows = async (pending, order, offset, limit, current = scope) => {
    const res = await pending;
    requireCheck(res.status() === 200);
    const query = new URL(res.url()).searchParams;
    const expected = new URL(listPath(kind, current, order, offset, limit), base).searchParams;
    for (const [key, value] of expected) if (key !== "fresh") requireCheck((query.get(key) ?? "") === value);
    assertListPage(await res.json(), current, order, offset, limit);
  };
  const show = async (order, offset, limit, current = scope) => {
    const ids = sortedIds(current, order).slice(offset, offset + limit);
    await expect(table.locator('tbody [data-testid^="row-export-"]')).toHaveCount(ids.length);
    if (ids.length) {
      await expect
        .poll(async () =>
          table
            .locator('tbody [data-testid^="row-export-"]')
            .evaluateAll((controls) =>
              controls.map((control) => control.getAttribute("data-testid").slice("row-export-".length)),
            ),
        )
        .toEqual(ids);
      // Validate displayed zero/nonzero cells independently of the response payload.
      const index = await table
        .locator("thead th")
        .evaluateAll((headers) => headers.findIndex((header) => /^Clicks/.test(header.textContent.trim())));
      requireCheck(index >= 0);
      const metrics = new Map(current.members.map((member) => [member.id, member.clicks]));
      for (let row = 0; row < ids.length; row++)
        await expect(table.locator("tbody tr").nth(row).locator("td").nth(index)).toHaveText(
          metrics.get(ids[row]).toLocaleString("en-US"),
        );
    } else await expect(page.getByTestId(`${kind}-mantine-empty`)).toBeVisible();
    const total = current.members.length ? expectedTotal : 0;
    await expect(footer.getByText(new RegExp(`^Clicks:\\s*${total.toLocaleString("en-US")}$`))).toBeVisible();
  };
  const matching = (order, offset, limit) => (query) =>
    query.get("sort") === "clicks" &&
    query.get("order") === order &&
    (query.get("q") ?? "") === scope.q &&
    Number(query.get("offset")) === offset &&
    Number(query.get("limit")) === limit;
  await Promise.all([
    readRows(response(matching("desc", 0, 25)), "desc", 0, 25),
    page.goto(`${base}/${kind}?${params}`, { waitUntil: "domcontentloaded" }),
  ]);
  await show("desc", 0, 25);
  await Promise.all([
    readRows(response(matching("asc", 0, 25)), "asc", 0, 25),
    table
      .locator("thead th")
      .filter({ hasText: /^Clicks/ })
      .click(),
  ]);
  await show("asc", 0, 25);
  await Promise.all([
    readRows(response(matching("asc", 25, 25)), "asc", 25, 25),
    page.getByRole("button", { name: "Next page", exact: true }).click(),
  ]);
  await show("asc", 25, 25);
  await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");
  const shared = page.url();
  await Promise.all([
    readRows(response(matching("asc", 25, 25)), "asc", 25, 25),
    page.reload({ waitUntil: "domcontentloaded" }),
  ]);
  await show("asc", 25, 25);
  requireCheck(page.url() === shared);
  await Promise.all([
    readRows(response(matching("asc", 25, 25)), "asc", 25, 25),
    page.getByTestId(`${kind}-refresh`).click(),
  ]);
  await show("asc", 25, 25);
  await Promise.all([
    readRows(response(matching("desc", 0, 25)), "desc", 0, 25),
    table
      .locator("thead th")
      .filter({ hasText: /^Clicks/ })
      .click(),
  ]);
  await show("desc", 0, 25);
  requireCheck(new URL(page.url()).searchParams.get("page") !== "1");
  params.set("size", "500");
  await Promise.all([
    readRows(response(matching("desc", 0, 500)), "desc", 0, 500),
    page.goto(`${base}/${kind}?${params}`, { waitUntil: "domcontentloaded" }),
  ]);
  await show("desc", 0, 500);
  const empty = emptyScope(scope);
  await Promise.all([
    readRows(
      response((query) => query.get("q") === empty.q),
      "desc",
      0,
      500,
      empty,
    ),
    page.getByRole("textbox", { name: "Search", exact: true }).fill(empty.q),
  ]);
  await show("desc", 0, 500, empty);
  return { name: `${kind}-browser-filter-totals-sort-pages-url-zero`, status: 0, rows: scope.members.length };
}
