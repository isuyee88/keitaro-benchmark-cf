import { expect, test, type Page } from "@playwright/test";
import { mockBrandingApi, mockEntityApi, mockSettingsApi } from "./helpers";

async function setup(page: Page, savedAuto = 0) {
  await mockEntityApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
  );
  let row: Record<string, unknown> = {
    id: "1",
    name: "Payout Offer",
    url: "https://example.com/payout-test",
    status: "active",
    currency: "EUR",
    payout: 2.5,
    payout_type: "CPA",
    payout_auto: savedAuto,
    conversion_cap_enabled: 0,
  };
  const writes: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/admin\/offers(?:\?.*)?$/, async (route) => {
    if (route.request().method() === "POST") {
      const payload = route.request().postDataJSON();
      writes.push(payload);
      row = { ...row, ...payload };
      return route.fulfill({ status: 201, json: { ok: true, row } });
    }
    return route.fulfill({ json: { ok: true, rows: [row], total: 1, limit: 250, offset: 0 } });
  });
  await page.route("**/api/admin/offers/1", async (route) => {
    if (route.request().method() === "PUT") {
      const payload = route.request().postDataJSON();
      writes.push(payload);
      row = { ...row, ...payload };
    }
    return route.fulfill({ json: { ok: true, row } });
  });
  await page.route("**/api/report/**", (route) => route.fulfill({ json: { ok: true, rows: [] } }));
  return { current: () => row, writes };
}

test("#291 new Offer auto payout disables static inputs and preserves their values across save", async ({ page }) => {
  const { current, writes } = await setup(page);
  await page.goto("/offers/new");
  await page.getByLabel("Offer name", { exact: true }).fill("Payout Offer");
  await page.getByLabel("URL", { exact: true }).fill("https://example.com/payout-test");
  const payout = page.getByLabel("Payout", { exact: true });
  const currency = page.getByLabel("Currency", { exact: true });
  const auto = page.getByLabel("Payout auto", { exact: true });
  await expect(payout).toBeEnabled();
  await expect(currency).toBeEnabled();
  await payout.fill("2.5");
  await currency.fill("EUR");
  await auto.check();
  await expect(payout).toBeDisabled();
  await expect(currency).toBeDisabled();
  await expect(page.getByLabel("Offer name", { exact: true })).toBeEnabled();
  await expect(page.getByLabel("URL", { exact: true })).toBeEnabled();
  await expect(page.getByLabel("Status", { exact: true })).toBeEnabled();
  await expect(page.getByLabel("Payout type", { exact: true })).toBeEnabled();
  await expect(page.getByLabel("Payout upsell", { exact: true })).toBeEnabled();
  await expect(page.getByLabel("Daily cap", { exact: true })).toBeEnabled();
  await expect(payout).toHaveValue("2.5");
  await expect(currency).toHaveValue("EUR");
  await auto.uncheck();
  await expect(payout).toBeEnabled();
  await expect(currency).toBeEnabled();
  await expect(payout).toHaveValue("2.5");
  await expect(currency).toHaveValue("EUR");
  await auto.check();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/\/offers$/);
  expect(current()).toMatchObject({ payout_auto: 1, payout: 2.5, currency: "EUR" });
  expect(writes).toHaveLength(1);
  await page.getByRole("link", { name: "Payout Offer", exact: true }).click();
  await expect(auto).toBeChecked();
  await expect(payout).toBeDisabled();
  await expect(currency).toBeDisabled();
  await expect(payout).toHaveValue("2.5");
  await expect(currency).toHaveValue("EUR");
});

test("#291 saved auto Offer restores editable static inputs when auto is turned off", async ({ page }) => {
  const { current, writes } = await setup(page, 1);
  await page.goto("/offers/1");
  const payout = page.getByLabel("Payout", { exact: true });
  const currency = page.getByLabel("Currency", { exact: true });
  const auto = page.getByLabel("Payout auto", { exact: true });
  await expect(auto).toBeChecked();
  await expect(payout).toBeDisabled();
  await expect(currency).toBeDisabled();
  await auto.uncheck();
  await expect(payout).toBeEnabled();
  await expect(currency).toBeEnabled();
  await expect(payout).toHaveValue("2.5");
  await expect(currency).toHaveValue("EUR");
  await payout.fill("3.75");
  await currency.fill("USD");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/offers$/);
  expect(current()).toMatchObject({ payout_auto: 0, payout: 3.75, currency: "USD" });
  expect(writes).toHaveLength(1);
  await page.getByRole("link", { name: "Payout Offer", exact: true }).click();
  await expect(auto).not.toBeChecked();
  await expect(payout).toBeEnabled();
  await expect(currency).toBeEnabled();
  await expect(payout).toHaveValue("3.75");
  await expect(currency).toHaveValue("USD");
});

for (const savedAuto of [0, 1]) {
  test(`#291 auto payout skips static inputs in keyboard navigation (saved auto=${savedAuto})`, async ({ page }) => {
    await setup(page, savedAuto);
    await page.goto("/offers/1");
    const auto = page.getByLabel("Payout auto", { exact: true });
    const payout = page.getByLabel("Payout", { exact: true });
    const currency = page.getByLabel("Currency", { exact: true });
    await auto.check();

    // Native disabled inputs reject direct focus and are skipped in both tab directions.
    await auto.focus();
    await payout.evaluate((input: HTMLInputElement) => input.focus());
    await expect(payout).not.toBeFocused();
    await currency.evaluate((input: HTMLInputElement) => input.focus());
    await expect(currency).not.toBeFocused();
    await page.getByLabel("URL", { exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Status", { exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByLabel("URL", { exact: true })).toBeFocused();

    await auto.uncheck();
    await currency.focus();
    await expect(currency).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(payout).toBeFocused();
    await expect(payout).toHaveValue("2.5");
    await expect(currency).toHaveValue("EUR");
  });

  test(`#291 Cancel preserves saved payout settings (saved auto=${savedAuto})`, async ({ page }) => {
    const { current, writes } = await setup(page, savedAuto);
    const before = { ...current() };
    await page.goto("/offers/1");
    const auto = page.getByLabel("Payout auto", { exact: true });
    await auto.uncheck();
    await page.getByLabel("Payout", { exact: true }).fill("8.75");
    await page.getByLabel("Currency", { exact: true }).fill("JPY");
    await auto.setChecked(savedAuto === 0);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page).toHaveURL(/\/offers$/);
    expect(writes).toEqual([]);
    expect(current()).toEqual(before);

    await page.getByRole("link", { name: "Payout Offer", exact: true }).click();
    await expect(auto).toBeChecked({ checked: savedAuto === 1 });
    await expect(page.getByLabel("Payout", { exact: true })).toHaveValue("2.5");
    await expect(page.getByLabel("Currency", { exact: true })).toHaveValue("EUR");
    expect(writes).toEqual([]);
  });
}
