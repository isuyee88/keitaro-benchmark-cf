import { expect, test } from "@playwright/test";

const readFixtures: Record<string, object> = {
  "/api/admin/auth/me": { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 },
  "/api/admin/bootstrap": {
    ok: true,
    me: { ok: true, sub: "admin", role: "administrator" },
    currency: "USD",
    timezone: "Asia/Shanghai",
    customMetrics: [],
  },
  "/api/admin/notifications": { ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] },
  "/api/admin/users": { ok: true, users: [], environmentAdmin: { username: "admin", role: "administrator" } },
  "/api/report/over": { ok: true, rows: [] },
  "/api/report/saved": { ok: true, reports: [] },
  "/api/admin/campaigns": { ok: true, rows: [], total: 0, limit: 25, offset: 0 },
  "/api/admin/flows": { ok: true, rows: [], total: 0, limit: 25, offset: 0 },
  "/api/admin/groups": { ok: true, rows: [], total: 0, limit: 25, offset: 0 },
  "/api/admin/sources": { ok: true, rows: [], total: 0, limit: 25, offset: 0 },
};

for (const target of [
  { path: "/users", chunk: "Users", reads: ["/api/admin/auth/me"] },
  { path: "/trends", chunk: "Trends", reads: ["/api/report/over"] },
  {
    path: "/campaigns",
    chunk: "MantineEntityList",
    reads: ["/api/admin/campaigns", "/api/admin/flows", "/api/admin/sources", "/api/report/over"],
  },
]) {
  test(`failed ${target.chunk} chunk offers explicit reload recovery`, async ({ page }) => {
    // The synthetic session needs fixtures for each authenticated read after the chunk recovers.
    let fixtureReads: string[] = [];
    await page.route(
      (url) => Object.hasOwn(readFixtures, url.pathname),
      async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const path = new URL(route.request().url()).pathname;
        fixtureReads = [...fixtureReads, path];
        await route.fulfill({ json: readFixtures[path] });
      },
    );
    let allowChunk = false;
    await page.route(new RegExp(`/assets/${target.chunk}-.*\\.js`), async (route) => {
      if (!allowChunk) {
        await route.abort("failed");
        return;
      }
      await route.continue();
    });

    await page.goto(target.path);
    await expect(page.getByRole("alert")).toContainText(/could not be loaded/i);
    const recoveredReads = target.reads.map((path) =>
      page.waitForResponse(
        (response) => new URL(response.url()).pathname === path && response.request().method() === "GET",
      ),
    );
    allowChunk = true;
    await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: /reload/i }).click()]);
    const responses = await Promise.all(recoveredReads);
    for (const response of responses) {
      expect(await response.finished()).toBeNull();
      expect(response.status()).toBe(200);
      expect(fixtureReads).toContain(new URL(response.url()).pathname);
    }
    if (target.chunk === "Users") {
      expect(await responses[0].json()).toMatchObject({ ok: true, sub: "admin", role: "administrator" });
      await expect(page.getByTestId("users-page")).toBeVisible();
      const table = page.getByTestId("users-table");
      await expect(table.getByRole("cell", { name: "admin", exact: true })).toBeVisible();
      await expect(table.getByRole("cell", { name: "Administrator", exact: true })).toBeVisible();
    } else if (target.chunk === "Trends") {
      await expect(page.getByRole("heading", { name: "Trends", exact: true })).toBeVisible();
      await expect(page.getByTestId("trends-table")).toBeVisible();
    } else {
      await expect(page.getByTestId("campaigns-create")).toBeVisible();
      await expect(page.getByTestId("campaigns-table")).toBeVisible();
    }
    await expect(page).toHaveURL(new RegExp(`${target.path}$`));
    expect(await page.evaluate(() => localStorage.getItem("admin.token"))).toBe("e2e-token");
    await expect(page.getByRole("heading", { name: "This page could not be loaded", exact: true })).toHaveCount(0);
  });
}
