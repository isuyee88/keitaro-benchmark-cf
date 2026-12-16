import { test, expect, type Route } from "@playwright/test";
import { mockNotificationsApi, mockOfferCapacityApi } from "./helpers";

// FE4 CRUD UI 闭环：新建 → 列表 → 编辑 → 删除（Offers 作为 7 实体同构表单引擎的代表）。
// 后端 SQL 语义由 src/routes/admin.test.ts（真实 SQLite）覆盖；此处验前端契约与交互。

interface Offer {
  id: string;
  name: string;
  url: string;
  currency: string;
  payout: number;
  status: string;
  notes: string | null;
}

async function mockOffers(page: import("@playwright/test").Page) {
  await mockNotificationsApi(page);
  await mockOfferCapacityApi(page);
  const store: Offer[] = [];
  let seq = 0;

  const item = /\/api\/admin\/offers\/([^/?]+)(\?.*)?$/;
  const collection = /\/api\/admin\/offers(\?.*)?$/;

  const fulfill = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

  await page.route("**/api/admin/auth/me**", (route) =>
    fulfill(route, 200, { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
  );
  await page.route("**/api/report/over**", (route) => fulfill(route, 200, { ok: true, rows: [] }));

  await page.route(item, async (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()!);
    const idx = store.findIndex((o) => o.id === id);
    const method = route.request().method();
    if (idx === -1) return fulfill(route, 404, { ok: false, status: 404, error: "not found" });
    if (method === "DELETE") {
      store.splice(idx, 1);
      return fulfill(route, 200, { ok: true, archived: true });
    }
    if (method === "PUT") {
      const body = (await route.request().postDataJSON()) as Partial<Offer>;
      store[idx] = { ...store[idx], ...body } as Offer;
      return fulfill(route, 200, { ok: true, row: store[idx] });
    }
    return fulfill(route, 200, { ok: true, row: store[idx] });
  });

  await page.route(collection, async (route) => {
    if (route.request().method() === "POST") {
      const body = (await route.request().postDataJSON()) as Partial<Offer>;
      const row: Offer = {
        id: `offer-${++seq}`,
        name: body.name ?? "",
        url: body.url ?? "",
        currency: body.currency ?? "USD",
        payout: body.payout ?? 0,
        status: body.status ?? "active",
        notes: body.notes ?? null,
      };
      store.push(row);
      return fulfill(route, 201, { ok: true, row });
    }
    return fulfill(route, 200, { ok: true, limit: 100, offset: 0, rows: store });
  });

  // #22：Offer 列表/编辑器的 Group 与 Affiliate network 下拉会拉对应对象。
  for (const name of ["groups", "networks", "sources"]) {
    await page.route(new RegExp(`/api/admin/${name}(\\?.*)?$`), (route) =>
      fulfill(route, 200, { ok: true, limit: 100, offset: 0, total: 0, rows: [] }),
    );
  }
}

test("Offer 新建 → 列表 → 编辑 → 删除 闭环", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  await mockOffers(page);

  await page.goto("/offers");
  await expect(page.getByTestId("object-list-offers")).toBeVisible();
  // M6.5：空列表用一行可见空态占位，不再是 0 行。
  await expect(page.getByTestId("entity-empty")).toBeVisible();

  await page.getByTestId("object-create").click();
  await expect(page).toHaveURL(/\/offers\/new$/);
  await expect(page.getByRole("heading", { name: "Create Offer", exact: true })).toBeVisible();

  await page.getByTestId("field-offers-name").fill("Offer E2E");
  await page.getByTestId("field-offers-url").fill("https://example.com/e2e");
  await page.getByRole("button", { name: "Create", exact: true }).click();

  await expect(page).toHaveURL(/\/offers$/);
  await expect(page.getByRole("link", { name: "Offer E2E" })).toBeVisible();

  await page.getByRole("link", { name: "Offer E2E" }).click();
  await expect(page.getByRole("heading", { name: "Offer #offer-1", exact: true })).toBeVisible();
  await page.getByTestId("field-offers-name").fill("Offer E2E 2");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect(page.getByText("Offer saved")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page).toHaveURL(/\/offers$/);
  await expect(page.getByRole("link", { name: "Offer E2E 2" })).toBeVisible();

  await page.getByRole("link", { name: "Offer E2E 2" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByTestId("confirm-accept").click();

  await expect(page).toHaveURL(/\/offers$/);
  await expect(page.getByTestId("entity-empty")).toBeVisible();
  expect(errors).toEqual([]);
});

test("服务端校验失败（409 唯一冲突）在表单上方显示", async ({ page }) => {
  await mockOffers(page);
  await page.route(/\/api\/admin\/offers(\?.*)?$/, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, status: 409, error: "unique constraint violated" }),
        })
      : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) }),
  );

  await page.goto("/offers/new");
  await page.getByTestId("field-offers-name").fill("dup");
  await page.getByTestId("field-offers-url").fill("https://example.com/dup");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByTestId("entity-form-error")).toHaveText("unique constraint violated");
  await expect(page).toHaveURL(/\/offers\/new$/);
});
