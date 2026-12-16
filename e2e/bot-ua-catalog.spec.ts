import { expect, test } from "@playwright/test";

import { mockSettingsApi, seedLocale } from "./helpers";

test("imports and edits bot UA rules through the existing settings save", async ({ page }) => {
  // #1576：SettingsShell 的 Saved/Save 已按界面语言本地化；本用例其余断言使用英文可访问名，固定 en-US。
  await seedLocale(page, "en-US");
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
  );
  const state = await mockSettingsApi(page);
  Object.assign(state.data.settings.bots as Record<string, unknown>, { extraSignatures: "node\nMyManualAutomation" });
  await page.goto("/settings/bots");

  const catalog = page.getByRole("region", { name: "Bot UA catalog" });
  const search = catalog.getByRole("searchbox", { name: "Search UA rules" });
  const importRules = catalog.getByRole("button", { name: "Import recommended rules" });
  await expect(catalog).toBeVisible({ timeout: 3000 });
  await importRules.click();
  expect(state.saves).toHaveLength(0);
  await search.fill("node");
  const node = catalog.getByRole("row").filter({ has: page.getByText("node", { exact: true }) });
  await expect(node).toContainText("Exact");
  await node.getByRole("button", { name: "Edit" }).click();

  const editor = page.getByRole("dialog", { name: "Edit UA rule" });
  await editor.getByLabel("Enabled").uncheck();
  await editor.getByLabel("Notes").fill("Reviewed locally");
  await editor.getByRole("button", { name: "Apply" }).click();
  await expect(node).toContainText("Disabled");
  await expect(importRules).toBeDisabled();

  await catalog.getByRole("button", { name: "Add UA rule" }).click();
  const addition = page.getByRole("dialog", { name: "Add UA rule" });
  await addition.getByLabel("User-Agent pattern").fill("AffiliateFixture/2");
  await expect(addition.getByLabel("Match type")).toHaveValue("exact");
  await addition.getByRole("button", { name: "Apply" }).click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(state.saves).toHaveLength(1);
  expect(state.saves[0]).toMatchObject({
    key: "bots",
    value: {
      extraSignatures: "MyManualAutomation",
      uaRules: expect.arrayContaining([
        expect.objectContaining({ pattern: "node", match: "exact", enabled: false, comment: "Reviewed locally" }),
        expect.objectContaining({ pattern: "AffiliateFixture/2", match: "exact", enabled: true }),
      ]),
    },
  });

  await page.reload();
  await search.fill("AffiliateFixture/2");
  await expect(catalog.getByRole("row").filter({ hasText: "AffiliateFixture/2" })).toContainText("Exact");
  await search.fill("node");
  await expect(node).toContainText("Disabled");
});
