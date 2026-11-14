import { test, expect } from "@playwright/test";

for (const timezoneId of ["UTC", "Asia/Shanghai", "America/Los_Angeles"]) {
  test.describe(`#288 log timestamps in ${timezoneId}`, () => {
    test.use({ timezoneId });

    test("keeps timestamps, date parts and query state consistent for both logs", async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem("clicklog.columns.v2", JSON.stringify(["clickId", "ts", "year", "month", "day", "hour"]));
        localStorage.setItem(
          "conversionlog.columns.v2",
          JSON.stringify(["conversionId", "createdAt", "year", "month", "day", "hour"]),
        );
      });
      const unexpected: string[] = [];
      await page.route("**/api/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/admin/auth/me") return route.fulfill({ json: { ok: true, sub: "admin" } });
        if (path === "/api/runtime/currency") return route.fulfill({ json: { currency: "USD" } });
        if (path === "/api/branding") return route.fulfill({ json: { ok: true, branding: {} } });
        if (path === "/api/admin/clicks" || path === "/api/admin/conversions") {
          const timestamps = ["2026-11-10 00:10:01", "2026-11-10T00:10:01+08:00"];
          return route.fulfill({
            json: {
              ok: true,
              rows: timestamps.map((timestamp, index) => ({
                id: index + 1,
                clickId: `click-${index}`,
                conversionId: `conversion-${index}`,
                ts: timestamp,
                createdAt: timestamp,
              })),
              has_more: false,
              next_before: null,
              next_before_id: null,
            },
          });
        }
        unexpected.push(path);
        return route.fulfill({ status: 500, json: { error: "Unexpected fixture API" } });
      });
      for (const [path, table, prefix] of [
        ["clicks", "click-table", "click"],
        ["conversions", "conversion-table", "conversion"],
      ]) {
        await page.goto(`/reports/${path}?range=7d`);
        const rows = page.getByTestId(table).locator("tbody tr");
        await expect(rows).toHaveCount(2);
        await expect(rows.nth(0).locator("td")).toHaveText([
          `${prefix}-0`,
          "2026-11-10 00:10:01",
          "2026",
          "11",
          "10",
          "00",
        ]);
        await expect(rows.nth(1).locator("td")).toHaveText([
          `${prefix}-1`,
          "2026-11-09 16:10:01",
          "2026",
          "11",
          "09",
          "16",
        ]);
        const query = new URL(page.url()).search;
        await page.reload();
        await expect(rows.nth(1)).toContainText("2026-11-09 16:10:01");
        expect(new URL(page.url()).search).toBe(query);
      }
      expect(unexpected).toEqual([]);
    });
  });
}
