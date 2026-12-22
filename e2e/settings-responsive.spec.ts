import { expect, test, type Locator, type Page } from "@playwright/test";

import { mockBrandingApi, mockDashboardApi, mockSettingsApi, seedLocale } from "./helpers";

const settings = [
  { path: "main", pageId: "main-settings", label: "URL path for landings", control: "#settings-landing-path" },
  { path: "system", pageId: "system-settings", label: "Audit log retention", control: "#settings-audit-retention" },
  { path: "branding", pageId: "branding", label: "Your logo", control: '[data-testid="branding-logo"]' },
] as const;

type SettingsSection = (typeof settings)[number];

async function openSettings(page: Page, baseURL: string, section: SettingsSection) {
  const origin = new URL(baseURL).origin;
  // Any request without a matching API fixture stops here before reaching the dev proxy.
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return url.origin === origin && route.request().method() === "GET" && !url.pathname.startsWith("/api/")
      ? route.continue()
      : route.abort();
  });
  await mockDashboardApi(page);
  await mockBrandingApi(page);
  const state = await mockSettingsApi(page);
  await page.route("**/api/runtime/currency", (r) =>
    r.fulfill({ json: { currency: "USD", timezone: "Asia/Shanghai" } }),
  );
  if (section.path === "branding") {
    const logo = {
      kind: "logo",
      url: "/api/branding/logo",
      mime: "image/svg+xml",
      size: 524288,
      etag: '"0123456789abcdef0123456789abcdef"',
      updatedAt: "2026-11-28T01:00:00.000Z",
    };
    const favicon = { ...logo, kind: "favicon", url: "/api/branding/favicon", size: 1024 };
    await page.route("**/api/admin/branding", (r) => r.fulfill({ json: { ok: true, assets: { logo, favicon } } }));
    for (const { asset, width, height } of [
      { asset: logo, width: 440, height: 80 },
      { asset: favicon, width: 16, height: 16 },
    ]) {
      await page.route(`**${asset.url}?*`, (r) =>
        r.fulfill({
          contentType: asset.mime,
          body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}"/></svg>`,
        }),
      );
    }
  }

  await seedLocale(page);
  await page.goto(`/settings/${section.path}`);
  const panel = page.getByTestId(`settings-${section.pageId}`);
  const label = panel.getByText(section.label, { exact: true });
  const control = panel.locator(section.control);
  await expect(label).toBeVisible();
  await expect(control).toBeVisible();
  if (section.path === "branding") {
    for (const [kind, width] of [
      ["logo", 440],
      ["favicon", 16],
    ] as const) {
      const preview = panel.getByTestId(`branding-${kind}-preview`);
      await expect(preview).toBeVisible();
      await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(width);
    }
  }
  return { panel, label, control, state };
}

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error("Expected a rendered layout box");
  return bounds;
}

async function expectNoHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  expect(widths).toEqual({ viewport: 390, document: 390, body: 390 });
}

async function expectWithinMobileWidth(locator: Locator) {
  const { x, width } = await box(locator);
  expect(x).toBeGreaterThanOrEqual(0);
  expect(x + width).toBeLessThanOrEqual(390);
}

test.describe("Settings mobile layout", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  for (const section of settings) {
    test(`${section.path} fits 390px and places the label above the control`, async ({ page, baseURL }) => {
      const { panel, label, control, state } = await openSettings(page, baseURL!, section);
      if (section.path === "main") {
        await panel.getByRole("button", { name: /Global aliases for parameters/ }).click();
        await expect(panel.getByLabel("keyword", { exact: true })).toBeVisible();
      }
      await expectNoHorizontalOverflow(page);
      const labelBounds = await box(label);
      expect((await box(control)).y).toBeGreaterThanOrEqual(labelBounds.y + labelBounds.height);
      await expectWithinMobileWidth(control);
      await expectWithinMobileWidth(panel.getByRole("heading", { level: 1 }));
      if (section.path === "branding") {
        await expectWithinMobileWidth(panel.getByTestId("branding-logo-preview"));
        await expectWithinMobileWidth(panel.getByText(/image\/svg\+xml.*512\.0 KB/));
        await expectWithinMobileWidth(panel.getByTestId("branding-favicon-preview"));
        await expectWithinMobileWidth(panel.getByText(/image\/svg\+xml.*1\.0 KB/));
      } else {
        await expectWithinMobileWidth(panel.getByTestId("settings-help"));
        const save = panel.getByTestId("settings-save");
        await expectWithinMobileWidth(save);
        const savedValue = section.path === "main" ? "landing-mobile" : "14";
        await control.fill(savedValue);
        await save.click();
        await expect(panel.getByText("Saved", { exact: true })).toBeVisible();
        expect(state.saves).toEqual([
          {
            key: section.path,
            value: expect.objectContaining(
              section.path === "main" ? { landingPath: "landing-mobile" } : { auditLogRetentionDays: 14 },
            ),
          },
        ]);
        await expectNoHorizontalOverflow(page);
        await page.reload();
        // System 的 Audit log retention 是带 suffix 的 Mantine NumberInput：回显 value 为 "14 days"。
        await expect(control).toHaveValue(section.path === "system" ? "14 days" : savedValue);
        await expectWithinMobileWidth(control);
        await expectNoHorizontalOverflow(page);
      }
    });
  }
});

test.describe("Settings desktop layout", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const section of settings) {
    const expectedControlWidth = section.path === "branding" ? 374 : 560;
    test(`${section.path} retains the 211px label and ${expectedControlWidth}px control columns`, async ({
      page,
      baseURL,
    }) => {
      const { label } = await openSettings(page, baseURL!, section);
      const labelBounds = await box(label);
      const controlColumn = await box(label.locator("xpath=following-sibling::*[1]"));
      expect(labelBounds.width).toBe(211);
      expect(controlColumn.width).toBe(expectedControlWidth);
      expect(controlColumn.x).toBe(labelBounds.x + 211);
      expect(controlColumn.y).toBe(labelBounds.y);
    });
  }
});

// #1545：Settings 里的共享浮层（TimezoneSelect Combobox / TcDataTable 列菜单）Portal + Esc + 视口收敛。
test("main settings timezone combobox closes on Escape without leaving the page", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { panel } = await openSettings(page, baseURL!, settings[0]);
  const input = panel.getByTestId("settings-report-timezone");
  await input.click();
  await expect(input).toHaveAttribute("aria-expanded", "true");
  const listbox = page.getByRole("listbox", { name: "Timezone options" });
  await expect(listbox).toBeVisible();
  await expect.poll(() => listbox.evaluate((el) => !document.getElementById("root")?.contains(el))).toBe(true);
  await expectWithinMobileWidth(listbox);
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await expect(panel.getByTestId("settings-save")).toBeVisible();
});

test("geo-dbs column menu renders column toggles, portals over the table and closes with Escape", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockDashboardApi(page);
  await mockBrandingApi(page);
  await mockSettingsApi(page);
  await page.route("**/api/runtime/currency", (r) =>
    r.fulfill({ json: { currency: "USD", timezone: "Asia/Shanghai" } }),
  );
  await page.goto("/settings/geo-dbs");
  const trigger = page.getByTestId("datatable-columns-toggle");
  await expect(trigger).toBeVisible();
  await trigger.click();
  const menu = page.getByTestId("datatable-columns-menu");
  await expect(menu).toBeVisible();
  const toggles = menu.locator('[data-testid^="column-toggle-"]');
  await expect(toggles.first()).toBeVisible();
  expect(await toggles.count()).toBeGreaterThan(2);
  // Portal：菜单离开 overflow-x-auto 表格容器，避免 375/390 下被裁剪。
  await expect.poll(() => menu.evaluate((el) => el.closest('[data-testid="geo-dbs-table"]') === null)).toBe(true);
  const box = await menu.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(391);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(845);
  // 勾选可真实切换列可见性（F-COMP-01：此前菜单只有 Reset columns）。
  const first = toggles.first();
  await expect(first).toBeChecked();
  await first.click();
  await expect(first).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
