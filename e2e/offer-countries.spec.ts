import { test, expect, type Page, type Route } from "@playwright/test";

// #293 Offer Countries 结构化多选：保存 → 读回 → 重开一致（route-mock 模式参照 object-fields.spec.ts）。
// SQL/校验语义由 src/lib/entities.test.ts 覆盖。

type Row = Record<string, unknown>;

const ENTITY_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)(\?[^/]*)?$/;
const ITEM_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)\/([^/?]+)$/;

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function mockOffer(page: Page, row: Row) {
  const store: Record<string, Row[]> = {
    offers: [{ id: "o1", name: "Offer C", url: "https://example.test/o", ...row }],
  };
  for (const name of ["campaigns", "flows", "landings", "sources", "networks", "domains", "groups"]) store[name] = [];
  await page.route("**/api/admin/auth/me**", (r) => json(r, 200, { ok: true, sub: "admin", iat: 1, exp: 9999999999 }));
  await page.route(ITEM_RE, async (route) => {
    const parts = new URL(route.request().url()).pathname.split("/");
    const name = parts[3];
    const id = decodeURIComponent(parts[4]);
    const rows = store[name] ?? [];
    const idx = rows.findIndex((r) => String(r.id) === id);
    if (idx < 0) return json(route, 404, { ok: false, status: 404, error: "not found" });
    if (route.request().method() === "PUT") {
      const body = (await route.request().postDataJSON()) as Row;
      // 模拟服务端 #293 重复键拒绝（src/lib/entities.test.ts 覆盖真实校验语义）。
      const dup = (["settings", "values_json"] as const).some((key) => {
        try {
          const parsed = JSON.parse(String(body[key] ?? "[]")) as Array<{ name?: unknown }>;
          const names = parsed.map((r) => String(r?.name ?? "").trim()).filter(Boolean);
          return new Set(names).size !== names.length;
        } catch {
          return false;
        }
      });
      if (dup) {
        return json(route, 400, {
          ok: false,
          status: 400,
          error: 'duplicate row name at row 2: "cap" (first seen at row 1)',
        });
      }
      rows[idx] = { ...rows[idx], ...body };
      return json(route, 200, { ok: true, row: rows[idx] });
    }
    return json(route, 200, { ok: true, row: rows[idx] });
  });
  await page.route(ENTITY_RE, (route) => {
    const name = new URL(route.request().url()).pathname.split("/")[3];
    return json(route, 200, { ok: true, limit: 200, offset: 0, rows: store[name] ?? [] });
  });
  await page.route("**/api/report/networks**", (route) => json(route, 200, { ok: true, rows: [] }));
  await page.route("**/api/report/over**", (route) => json(route, 200, { ok: true, rows: [] }));
  await page.route("**/api/report/group**", (route) => json(route, 200, { ok: true, rows: [] }));
  await page.route("**/api/runtime/currency", (route) => json(route, 200, { currency: "USD" }));
  await page.route("**/api/branding", (route) => json(route, 200, { ok: true, branding: {} }));
  return store.offers;
}

test("#293 Offer Countries 结构化多选：选择→保存→重开一致", async ({ page }) => {
  let store = await mockOffer(page, { country: null });
  await page.goto("/offers/o1");
  await page.getByTestId("entity-modal").getByRole("button", { name: "Settings", exact: true }).click();

  const group = page.getByRole("group", { name: "Countries" });
  await expect(group).toBeVisible();
  // 过滤目录 → 选 US 与 DE。
  await page.getByLabel("Countries filter").fill("united states");
  await group.getByRole("button", { name: "country US" }).click();
  await page.getByLabel("Countries filter").fill("Germany");
  await group.getByRole("button", { name: "country DE" }).click();
  await expect(group.getByRole("button", { name: "country DE" })).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Countries filter").fill("");
  await expect(group.getByRole("button", { name: "country US" })).toHaveAttribute("aria-pressed", "true");

  // Values 重复键：服务端 400 拒绝并指明行号（保存错误可见）。
  await page.getByRole("button", { name: "Values", exact: true }).click();
  await page.getByRole("button", { name: "Add Value" }).click();
  await expect(page.getByLabel("Value name 1")).toBeVisible();
  await page.getByLabel("Value name 1").fill("cap");
  // 先提交第 1 行再 Add（RowsEditor 的本地行状态在 value 变化时会重置，见 EntityEditor #84 注释）。
  await page.getByRole("button", { name: "Add Value" }).click();
  await expect(page.getByLabel("Value name 2")).toBeVisible();
  await page.getByLabel("Value name 2").fill("cap");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(/row 2[\s\S]*cap/);

  // 修掉重复键后再保存 → PUT body 携带结构化 countries JSON。
  const modal = page.getByTestId("entity-modal");
  await modal.getByRole("button", { name: "Values", exact: true }).click();
  await page.getByLabel("Value name 2").fill("rate");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/offers$/);
  expect(store[0].country).toBe('["DE","US"]');
  expect(JSON.parse(String(store[0].values_json))).toEqual([
    { name: "cap", value: "" },
    { name: "rate", value: "" },
  ]);

  // 重开：选择一致（往返）。
  await page.goto("/offers/o1");
  await page.getByTestId("entity-modal").getByRole("button", { name: "Settings", exact: true }).click();
  const group2 = page.getByRole("group", { name: "Countries" });
  await expect(group2.getByRole("button", { name: "country US" })).toHaveAttribute("aria-pressed", "true");
  await expect(group2.getByRole("button", { name: "country DE" })).toHaveAttribute("aria-pressed", "true");

  // 历史目录外码：custom codes chips 保留且可移除（不静默丢配置）。
  store = await mockOffer(page, { country: '["ZZ"]' });
  await page.goto("/offers/o1");
  await page.getByTestId("entity-modal").getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Countries custom codes").getByRole("button", { name: "country ZZ" })).toBeVisible();
  await page.getByLabel("Countries custom codes").getByRole("button", { name: "country ZZ" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/offers$/);
  // 空选择 → 提交 null（服务端「空/NULL = 全部不限」语义）。
  expect(store[0].country).toBe(null);
});
