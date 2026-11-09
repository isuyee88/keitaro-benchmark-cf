import { test, expect } from "@playwright/test";

for (const projection of ["currency", "custom-metrics"]) {
  test(`#210 real HTTP ${projection} projection cannot remain fresh in browser cache`, async ({ page }) => {
    const response = await page.goto(`/api/runtime/${projection}`);
    expect(response?.status()).toBe(200);
    expect(response?.headers()["cache-control"]).toBe("no-store");
    expect(await response?.json()).toMatchObject({ ok: true });
  });
}
