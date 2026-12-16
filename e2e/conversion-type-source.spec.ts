import { expect, test, type Page } from "@playwright/test";
import { mockBrandingApi, mockSettingsApi, seedLocale } from "./helpers";

async function fixture(page: Page, overrides: Record<string, unknown> = {}) {
  await seedLocale(page);
  const unexpected: string[] = [];
  await page.route("**/api/**", (route) => {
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
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/admin/auth/me")
      return route.fulfill({ json: { ok: true, sub: "admin", role: "administrator" } });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { currency: "USD" } });
    if (path === "/api/rum") return route.fulfill({ json: { ok: true } });
    unexpected.push(path);
    return route.fulfill({ status: 501, json: { error: "Unmocked request" } });
  });
  await mockBrandingApi(page);
  const settings = await mockSettingsApi(page, overrides);
  await page.goto("/settings/conversion-types");
  return { settings, unexpected };
}

test("#296 Source callback switch saves both ways and describes its actual dispatch scope", async ({ page }) => {
  const { settings, unexpected } = await fixture(page);
  await page.getByRole("button", { name: "Sale", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Conversion type", exact: true });
  const checkbox = dialog.getByRole("checkbox", { name: "Send postback to traffic source", exact: true });
  await expect(checkbox).not.toBeChecked();
  await expect(dialog).toContainText("Campaign callbacks and already queued requests are unaffected");
  await expect(dialog).toContainText("Disabled by default");
  await dialog.screenshot({ path: ".gstack/gallery-pagination-20261113/conversion-type-source-scope.png" });
  await checkbox.check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => settings.saves.length).toBe(1);
  await page.getByRole("button", { name: "Sale", exact: true }).click();
  await expect(checkbox).toBeChecked();
  await checkbox.uncheck();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => settings.saves.length).toBe(2);
  expect((settings.saves[0].value as any).items[0].sendPostback).toBe(true);
  expect((settings.saves[1].value as any).items[0].sendPostback).toBe(false);
  await page.getByRole("button", { name: "Sale", exact: true }).click();
  await expect(checkbox).not.toBeChecked();
  expect(unexpected).toEqual([]);
});

test("conversion type creation validates required fields and preserves independent policies on edit", async ({
  page,
}) => {
  const { settings, unexpected } = await fixture(page);
  await page.getByTestId("conversion-type-add").click();
  const dialog = page.getByRole("dialog", { name: "Conversion type", exact: true });
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Name", { exact: true }).fill("Signup");
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Parameter values", { exact: true }).fill("signup, reg");
  await dialog.getByLabel("Include in conversions", { exact: true }).uncheck();
  await dialog.getByLabel("Include in revenue", { exact: true }).uncheck();
  await dialog.getByLabel("Send postback to traffic source", { exact: true }).check();
  // #1582：Offer capacity 收口 Mantine NativeSelect —— 仍是原生 <select>（selectOption/toHaveValue 契约），
  // 但不再使用 #881 拦截的手写 tc-* 控件类。
  const capacity = dialog.getByLabel("Offer capacity", { exact: true });
  await expect(capacity).toHaveAttribute("aria-label", "Offer capacity");
  await expect(capacity).toHaveJSProperty("tagName", "SELECT");
  await expect(capacity).toHaveClass(/mantine-NativeSelect-input/);
  await expect(capacity.locator("option")).toHaveCount(3);
  await expect(capacity.locator("option")).toHaveText(["Increase used capacity", "Release used capacity", "No change"]);
  await capacity.selectOption("decrease");
  await dialog.getByTestId("next-status-sale").check();
  await save.click();
  await expect.poll(() => settings.saves.length).toBe(1);
  await page.getByRole("button", { name: "Signup", exact: true }).click();
  await expect(dialog.getByLabel("Include in conversions", { exact: true })).not.toBeChecked();
  await expect(dialog.getByLabel("Include in revenue", { exact: true })).not.toBeChecked();
  await expect(dialog.getByLabel("Offer capacity", { exact: true })).toHaveValue("decrease");
  await expect(dialog.getByTestId("next-status-sale")).toBeChecked();
  await dialog.getByTestId("next-status-sale").uncheck();
  await save.click();
  await expect.poll(() => settings.saves.length).toBe(2);
  expect((settings.saves[1].value as any).items[1]).toMatchObject({
    values: ["signup", "reg"],
    includeInConversions: false,
    includeInRevenue: false,
    sendPostback: true,
    offerCapacity: "decrease",
    nextStatuses: [],
  });
  await page.getByRole("button", { name: "Signup", exact: true }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("Unsaved name");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("button", { name: "Signup", exact: true })).toBeVisible();
  expect(settings.saves).toHaveLength(2);
  expect(unexpected).toEqual([]);
});

test("conversion type deletion can be canceled and an empty catalog remains usable", async ({ page }) => {
  const { settings, unexpected } = await fixture(page);
  const deleteSale = page.getByRole("button", { name: "Delete Sale", exact: true });
  await deleteSale.click();
  await page.getByTestId("confirm-cancel").click();
  await expect(page.getByRole("button", { name: "Sale", exact: true })).toBeVisible();
  expect(settings.saves).toHaveLength(0);
  await deleteSale.click();
  await page.getByTestId("confirm-accept").click();
  await expect(page.getByTestId("conversion-types-table")).toContainText("No data");
  await expect.poll(() => settings.saves.length).toBe(1);
  expect((settings.saves[0].value as any).items).toEqual([]);
  await page.getByTestId("conversion-type-add").click();
  const dialog = page.getByRole("dialog", { name: "Conversion type", exact: true });
  await expect(dialog).toContainText("No other conversion types yet.");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(unexpected).toEqual([]);
});
