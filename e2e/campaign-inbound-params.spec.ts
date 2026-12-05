import { expect, test, type Page } from "@playwright/test";

// B1/A2：Campaign Parameters 的 T1…T10 一键映射。脱敏 fixture；保存语义由单测覆盖。
async function mockCampaign(page: Page) {
  let saved: Record<string, unknown> | null = null;
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/admin/campaigns/c1" && route.request().method() === "PUT") {
      saved = route.request().postDataJSON();
      return route.fulfill({ json: { ok: true, row: { id: "c1", ...saved } } });
    }
    if (path === "/api/admin/campaigns/c1") {
      return route.fulfill({
        json: { ok: true, row: { id: "c1", name: "Preset campaign", state: "active", inbound_parameters: "{}" } },
      });
    }
    return route.fulfill({ json: { ok: true, total: 0, rows: [], settings: {} } });
  });
  return { saved: () => saved };
}

test("Map T1-T10 fills sub id slots and persists on save", async ({ page }) => {
  const store = await mockCampaign(page);
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("/campaigns/c1");
  await page.getByRole("button", { name: "Parameters", exact: true }).click();

  await page.getByTestId("sub-id-preset").click();
  await page.getByTestId("confirm-accept").click();

  await expect(page.getByLabel("Query parameter names 1", { exact: true })).toHaveValue("t1");
  await expect(page.getByLabel("Query parameter names 10", { exact: true })).toHaveValue("t10");
  await expect(page.getByLabel("Inbound field 1", { exact: true })).toHaveValue("sub_id_1");

  const [write] = await Promise.all([
    page.waitForRequest(
      (request) => request.method() === "PUT" && new URL(request.url()).pathname === "/api/admin/campaigns/c1",
    ),
    page.getByTestId("entity-form-submit").click(),
  ]);
  const aliases = write.postDataJSON().inbound_parameters;
  expect(aliases.sub_id_1).toEqual(["t1"]);
  expect(aliases.sub_id_10).toEqual(["t10"]);
  expect(store.saved()?.inbound_parameters).toEqual(aliases);
});

test("preset keeps existing custom mappings", async ({ page }) => {
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/admin/campaigns/c1") {
      return route.fulfill({
        json: {
          ok: true,
          row: { id: "c1", name: "Custom", state: "active", inbound_parameters: '{"sub_id_1":["zone"]}' },
        },
      });
    }
    return route.fulfill({ json: { ok: true, total: 0, rows: [], settings: {} } });
  });
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("/campaigns/c1");
  await page.getByRole("button", { name: "Parameters", exact: true }).click();
  await page.getByTestId("sub-id-preset").click();
  await page.getByTestId("confirm-accept").click();
  await expect(page.getByLabel("Query parameter names 1", { exact: true })).toHaveValue("zone");
  await expect(page.getByLabel("Query parameter names 2", { exact: true })).toHaveValue("t2");
});
