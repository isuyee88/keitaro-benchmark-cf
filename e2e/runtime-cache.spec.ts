import { test, expect } from "@playwright/test";

for (const projection of ["currency", "custom-metrics", "geo-profiles"]) {
  test(`#210 real HTTP ${projection} projection cannot remain fresh in browser cache`, async ({ page }) => {
    const response = await page.goto(`/api/runtime/${projection}`);
    // Page navigation carries no Bearer: formulas are private, display currency is public.
    expect(response?.status()).toBe(projection === "currency" ? 200 : 401);
    expect(response?.headers()["cache-control"]).toBe("no-store");
    expect(await response?.json()).toMatchObject({ ok: projection === "currency" });
  });
}
