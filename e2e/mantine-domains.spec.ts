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
  const listRequests: string[] = [];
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
    listRequests.push(route.request().url());
    return route.fulfill({ json: { ok: true, total: DOMAINS.length, rows: DOMAINS } });
  });
  await page.route("**/api/admin/exports", (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({ status: 201, json: { ok: true, row: { id: "1", file_name: "domains.csv" } } });
    }
    return route.fulfill({ json: { ok: true, rows: [], total: 0 } });
  });
  return { attachRequests, listRequests };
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

  test("Cloudflare detach asks for confirmation, cancels with zero POST and refreshes after confirm", async ({
    page,
  }) => {
    const { attachRequests, listRequests } = await mockApi(page);
    const detach = page.getByTestId("row-cf-2");
    await expect(detach).toHaveAccessibleName(/Detach demo-two\.example\.com from Cloudflare/);

    await detach.click();
    const dialog = page.getByRole("dialog", { name: "Detach from Cloudflare", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("demo-two.example.com");
    // danger tone：ConfirmDialog 的确认按钮走 filled red（红通道显著高于绿/蓝通道）。
    const confirmBg = await page.getByTestId("confirm-accept").evaluate((el) => getComputedStyle(el).backgroundColor);
    const channels = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(confirmBg);
    expect(channels, `confirm background ${confirmBg}`).not.toBeNull();
    const [red, green, blue] = channels!.slice(1).map(Number);
    expect(red).toBeGreaterThan(green);
    expect(red).toBeGreaterThan(blue);
    await page.getByTestId("confirm-cancel").click();
    await expect(dialog).toBeHidden();
    // 取消零 POST，且不触发列表刷新。
    expect(attachRequests).toEqual([]);

    const before = listRequests.length;
    await detach.click();
    await expect(dialog).toBeVisible();
    await page.getByTestId("confirm-accept").click();
    await expect.poll(() => attachRequests.length).toBe(1);
    expect(attachRequests[0]).toContain("/api/admin/domains/2/detach");
    // 确认后刷新实体缓存（重新 GET 列表）。
    await expect.poll(() => listRequests.length).toBeGreaterThan(before);
  });

  test("Cloudflare detach failure surfaces an error alert", async ({ page }) => {
    await mockApi(page);
    await page.route(/\/api\/admin\/domains\/2\/detach$/, (route) =>
      route.fulfill({ status: 500, json: { ok: false, error: "detach failed" } }),
    );
    await page.getByTestId("row-cf-2").click();
    await page.getByTestId("confirm-accept").click();
    await expect(page.getByTestId("domains-cf-error")).toContainText("detach failed");
  });

  test("row export contains the hostname", async ({ page }) => {
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("row-export-1").click()]);
    expect(download.suggestedFilename()).toBe("domains-1.csv");
    expect(await readFile((await download.path())!, "utf8")).toContain("demo-one.example.com");
  });
});
