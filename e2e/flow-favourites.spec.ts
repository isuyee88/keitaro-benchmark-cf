import { test, expect, type Page, type Route } from "@playwright/test";
import { mockSettingsApi } from "./helpers";

// UI fixtures only. The real D1 write/filter contract is covered by flow-favourites.test.ts.
//
// ⚠️ 本文件仍有 3 条**真实产品缺陷**导致的红（2026-12-10 实测，勿改断言放行）：
// d4d5963e（chore(ui): retire ObjectList … #719/#668/#752）在退役旧 /flows 列表（ObjectList.tsx）时，
// 一并删掉了 flows 列表的 ★ 收藏列与「Favourite flows」过滤（旧实现里的 FlowFavouriteButton /
// FlowFavouriteFilter / `favourite=1` 查询参数都没有迁到 MantineEntityList）。当前收藏能力只剩
// Campaign 编辑器的 Flows 面板（CampaignFlowsTable）。所以本文件的第 1/2/3 条（在 /flows 列表上
// 收藏、失败回滚、写入中禁用）保持红；第 4 条（Campaign 面板复用收藏态）仍绿。
// 最小复现：npx playwright test e2e/flow-favourites.spec.ts -g "stars persist"
// 修复方向（web/，超出本次 e2e 写集）：把 FlowFavouriteButton/FlowFavouriteFilter 与 favourite
// 查询参数接回 MantineEntityList 的 flows 列表。

async function favouriteApi(page: Page) {
  let flows = [1, 2].map((id) => ({
    id: String(id),
    campaign_id: "1",
    name: `Favourite fixture ${id}`,
    is_favourite: id === 2 ? 1 : 0,
    state: "inactive",
    schema_revision: `fixture-revision-${id}`,
    landing_offer_mode: "paired",
    schema_rows: [],
    created_at: "2026-11-10T00:00:00.000Z",
    updated_at: "2026-11-10T00:00:00.000Z",
  }));
  const control = { fail: false, hold: false, writes: [] as unknown[], held: null as Route | null };
  await mockSettingsApi(page);
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const req = route.request();
    const url = new URL(req.url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (url.pathname.includes("settings")) return route.fallback();
    if (url.pathname === "/api/admin/auth/me")
      return json({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 });
    if (url.pathname.includes("monitoring-tasks")) return json({ ok: true, tasks: [] });
    const favourite = /^\/api\/admin\/flows\/(\d+)\/favourite$/.exec(url.pathname);
    if (favourite && req.method() === "PUT") {
      const body = req.postDataJSON() as { is_favourite: boolean };
      control.writes.push(body);
      if (control.fail) return json({ ok: false, error: "Fixture favourite write failed" }, 500);
      flows = flows.map((flow) =>
        flow.id === favourite[1] ? { ...flow, is_favourite: body.is_favourite ? 1 : 0 } : flow,
      );
      if (control.hold) {
        control.held = route;
        return;
      }
      return json({ ok: true, row: flows.find((flow) => flow.id === favourite[1]) });
    }
    if (url.pathname === "/api/admin/flows") {
      const filtered = flows.filter((flow) => url.searchParams.get("favourite") !== "1" || flow.is_favourite === 1);
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      return json({ ok: true, rows: filtered.slice(offset, offset + limit), total: filtered.length, limit, offset });
    }
    if (url.pathname === "/api/admin/campaigns/1")
      return json({ ok: true, row: { id: "1", name: "Favourite Campaign fixture", state: "inactive" } });
    if (/^\/api\/admin\/flows\/\d+$/.test(url.pathname))
      return json({ ok: true, row: flows.find((flow) => url.pathname.endsWith(`/${flow.id}`)) });
    return json({ ok: true, rows: [], total: 0, limit: 100, offset: 0, templates: {}, logo: null, favicon: null });
  });
  return control;
}

test("#173 Flow stars persist across reload and Favourite filtering removes an unstarred row", async ({ page }) => {
  const control = await favouriteApi(page);
  await page.goto("/flows");
  const first = page.getByTestId("flow-favourite-1");
  await expect(first).toHaveAttribute("aria-pressed", "false");
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  expect(control.writes).toEqual([{ is_favourite: true }]);
  await page.getByLabel("Favourite flows", { exact: true }).check();
  await expect(page).toHaveURL(/[?&]favourite=1/);
  await page.reload();
  await expect(page.getByLabel("Favourite flows", { exact: true })).toBeChecked();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await first.click();
  await expect(first).toHaveCount(0);
  await expect(page.getByTestId("flow-favourite-2")).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Favourite flows", { exact: true }).uncheck();
  await expect(first).toHaveAttribute("aria-pressed", "false");
  expect(control.writes).toEqual([{ is_favourite: true }, { is_favourite: false }]);
});

test("#173 failed favourite writes keep the saved state and show the error", async ({ page }) => {
  const control = await favouriteApi(page);
  control.fail = true;
  await page.goto("/flows");
  const first = page.getByTestId("flow-favourite-1");
  await first.click();
  await expect(page.getByRole("alert")).toContainText("Fixture favourite write failed");
  await expect(first).toHaveAttribute("aria-pressed", "false");
  await expect(first).toBeEnabled();
});

test("#173 an outstanding star write disables the control until the saved list refreshes", async ({ page }) => {
  const control = await favouriteApi(page);
  control.hold = true;
  await page.goto("/flows");
  const first = page.getByTestId("flow-favourite-1");
  await first.click();
  await expect(first).toBeDisabled();
  await expect.poll(() => control.held !== null).toBe(true);
  expect(control.writes).toHaveLength(1);
  await control.held!.fulfill({ json: { ok: true, row: { id: "1", is_favourite: 1 } } });
  await expect(first).toBeEnabled();
  await expect(first).toHaveAttribute("aria-pressed", "true");
});

test("#173 Campaign Flow panel reuses the persisted stars and Favourite filter", async ({ page }) => {
  await favouriteApi(page);
  await page.goto("/campaigns/1");
  const table = page.getByTestId("campaign-flows");
  await expect(table.getByTestId("flow-favourite-1")).toHaveAttribute("aria-pressed", "false");
  await page.getByLabel("Favourite flows", { exact: true }).check();
  await expect(table.getByTestId("flow-favourite-1")).toHaveCount(0);
  await expect(table.getByTestId("flow-favourite-2")).toHaveAttribute("aria-pressed", "true");
});
