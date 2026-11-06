import { test, expect } from "@playwright/test";

import { mockArchiveApi, mockBrandingApi, mockSettingsApi } from "./helpers";

// M6.4 截图脚本（默认跳过）：CAPTURE_PARITY=1 npx playwright test e2e/_capture-m64.spec.ts
// 输出到 tmp/parity-baseline/ours/，用于与 tmp/parity-baseline/shots/ 对照。
declare const process: { env: Record<string, string | undefined> };

const OUT = "tmp/parity-baseline/ours";

test.skip(!process.env.CAPTURE_PARITY, "capture only");

test("capture m6.4 settings / maintenance / users / integrations", async ({ page }) => {
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockArchiveApi(page);
  await page.setViewportSize({ width: 1280, height: 720 });

  const shots: Array<[string, string]> = [
    ["/settings/main", "settings-main"],
    ["/settings/main", "settings-main-aliases"],
    ["/settings/bots", "settings-bots"],
    ["/settings/system", "settings-system"],
    ["/settings/privacy", "settings-privacy"],
    ["/settings/branding", "settings-branding"],
    ["/settings/custom-metrics", "settings-custom-metrics"],
    ["/settings/conversion-types", "settings-conversion-types"],
    ["/settings/geo-dbs", "settings-geo-dbs"],
    ["/maintenance/geo-profiles", "maintenance-geo-profiles"],
    ["/maintenance/logs", "maintenance-logs"],
    ["/maintenance/archive", "maintenance-archive"],
    ["/users", "users"],
    ["/integrations", "integrations"],
    ["/integrations/google-ads", "integrations-google-ads"],
  ];

  for (const [path, name] of shots) {
    await page.goto(path);
    if (name === "settings-main-aliases") {
      await page.getByRole("button", { name: /Global aliases for parameters/ }).click();
    }
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
  }

  // 两个弹层：Postback URL / Status。
  const sidebar = page.getByLabel("主导航");
  await page.goto("/settings/main");
  await sidebar.getByRole("button", { name: "Settings", exact: true }).click();
  await sidebar.getByRole("button", { name: "Postback URL", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Postback URL" })).toBeVisible();
  await page.screenshot({ path: `${OUT}/settings-postback-modal.png`, fullPage: false });

  await page.keyboard.press("Escape");
  await sidebar.getByRole("button", { name: "Maintenance", exact: true }).click();
  await sidebar.getByRole("button", { name: "Status", exact: true }).click();
  await expect(page.getByTestId("status-panel")).toBeVisible();
  await page.screenshot({ path: `${OUT}/maintenance-status-modal.png`, fullPage: false });
});
