import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const DOMAINS = [
  {
    id: "1",
    hostname: "demo-one.example.com",
    group_name: "Group A",
    status: "active",
    campaigns_count: 2,
    registrar: "Namecheap",
    dns_provider: "Cloudflare",
    check_status: "unverified",
    cf_status: "external",
  },
  {
    id: "2",
    hostname: "demo-two.example.com",
    group_name: "Group B",
    status: "paused",
    campaigns_count: 0,
    registrar: "Namecheap",
    dns_provider: "Cloudflare",
    cf_status: "attached",
  },
];

async function mockApi(page: Page) {
  const attachRequests: string[] = [];
  await page.route("**/api/**", (route) =>
    route.fulfill({ json: { ok: true, rows: [], total: 0, settings: {}, assets: { logo: null, favicon: null } } }),
  );
  await page.route("**/api/branding**", (route) => route.fulfill({ json: { ok: true, logo: null, favicon: null } }));
  await page.route("**/api/admin/branding**", (route) =>
    route.fulfill({ json: { ok: true, assets: { logo: null, favicon: null }, limits: {} } }),
  );
  await page.route("**/api/health", (route) =>
    route.fulfill({ json: { ok: true, status: "ok", environment: "test", db: "ok", version: "test" } }),
  );
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator" } }),
  );
  await page.route("**/api/admin/groups?**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        total: 2,
        rows: [
          { id: "1", name: "Group A" },
          { id: "2", name: "Group B" },
        ],
      },
    }),
  );
  await page.route(/\/api\/admin\/domains\/(\d+)\/(attach|detach)$/, (route) => {
    attachRequests.push(route.request().url());
    return route.fulfill({ json: { ok: true } });
  });
  await page.route(/\/api\/admin\/domains(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({ json: { ok: true, total: DOMAINS.length, rows: DOMAINS } });
  });
  await page.route("**/api/admin/exports", (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({ status: 201, json: { ok: true, row: { id: "1", file_name: "domains.csv" } } });
    }
    return route.fulfill({ json: { ok: true, rows: [], total: 0 } });
  });
  return { attachRequests };
}

test.describe("mantine domains page", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
    await mockApi(page);
    await page.goto("/domains");
    await expect(page.getByTestId("domains-table").locator("tbody tr").first()).toBeVisible();
  });

  test("renders hostnames, groups link and filters", async ({ page }) => {
    await expect(page.getByTestId("object-list-domains")).toBeVisible();
    await expect(page.getByTestId("domains-create")).toHaveAttribute("href", "/domains/new");
    await expect(page.getByTestId("domains-table").locator("tbody tr").first()).toContainText("demo-one.example.com");
    await expect(page.getByTestId("domains-table").locator("tbody tr").first()).toContainText(
      "DNS resolved; HTTP/TLS unverified",
    );
    await expect(page.getByTestId("domains-filter-group")).toBeVisible();
    await expect(page.getByTestId("domains-filter-state")).toBeVisible();
    await expect(page.getByTestId("groups-link")).toBeVisible();
  });

  test("Cloudflare attach action posts the domain id", async ({ page }) => {
    const { attachRequests } = await mockApi(page);
    await page.getByTestId("row-cf-1").click();
    await expect.poll(() => attachRequests.length).toBe(1);
    expect(attachRequests[0]).toContain("/api/admin/domains/1/attach");
  });

  test("row export contains the hostname", async ({ page }) => {
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("row-export-1").click()]);
    expect(download.suggestedFilename()).toBe("domains-1.csv");
    expect(await readFile((await download.path())!, "utf8")).toContain("demo-one.example.com");
  });
});
