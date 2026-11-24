import { test, expect, type Page } from "@playwright/test";
import { mockSettingsApi } from "./helpers";

// Task 10：campaign bot policy UI（bot_policy/bot_min_verdict/bot_redirect）与
// Flow filter 的 bot_verdict/bot_class 枚举提示。无后端行为变更，仅 UI 冒烟。

async function editorApi(page: Page, entity: "campaigns" | "flows", extra: Record<string, unknown> = {}) {
  await mockSettingsApi(page);
  const campaign = { id: "1", name: "Bot fixture campaign", state: "active", archived_at: null };
  const state = {
    writes: [] as Record<string, unknown>[],
    row: {
      id: "1",
      name: "Bot fixture",
      campaign_id: "1",
      state: "active",
      monitoring: 0,
      // flow-only defaults (harmless on campaigns):
      direct_url: "https://target.example/",
      landing_offer_mode: "paired",
      schema_revision: "schema-current",
      runtime_revision: "runtime-current",
      schema_rows: [] as unknown[],
      landing_pool: [] as unknown[],
      offer_pool: [] as unknown[],
      filters: "",
      // campaign-only defaults (flow row never reads them):
      bot_policy: "off",
      bot_min_verdict: "confirmed",
      bot_redirect: null,
    } as Record<string, unknown>,
  };
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.includes("settings")) return route.fallback();
    if (url.pathname === "/api/admin/auth/me")
      return route.fulfill({ json: { ok: true, sub: "admin", exp: 9999999999 } });
    if (url.pathname === "/api/runtime/geo-profiles") return route.fulfill({ json: { ok: true, items: [] } });
    if (url.pathname === "/api/admin/campaigns/1" && route.request().method() === "GET")
      return route.fulfill({ json: { ok: true, row: entity === "campaigns" ? state.row : campaign } });
    if (url.pathname === `/api/admin/${entity}/1`) {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        state.writes = [...state.writes, body];
        state.row = { ...state.row, ...body };
      }
      return route.fulfill({ json: { ok: true, row: state.row } });
    }
    if (url.pathname === "/api/admin/campaigns" && route.request().method() === "GET")
      return route.fulfill({
        json: {
          ok: true,
          rows: [entity === "campaigns" ? state.row : campaign],
          total: 1,
          limit: 250,
          offset: 0,
        },
      });
    return route.fulfill({
      json: {
        ok: true,
        rows: [],
        tasks: [],
        events: [],
        total: 0,
        limit: 250,
        offset: 0,
        templates: {},
        logo: null,
        favicon: null,
      },
    });
  });
  state.row = { ...state.row, ...extra };
  return state;
}

test("campaign bot policy controls persist and bot_redirect validates with Redirect policy", async ({ page }) => {
  const state = await editorApi(page, "campaigns");
  await page.goto("/campaigns/1");

  // Playwright config forces zh-CN locale; field labels resolve through field-help zh-CN.
  const policy = page.getByLabel("Bot 策略");
  const minVerdict = page.getByLabel("最低判定");
  await expect(policy).toHaveValue("off");
  await expect(minVerdict).toHaveValue("confirmed");
  // Redirect URL input is hidden unless the policy is Redirect.
  await expect(page.getByLabel("Bot 重定向 URL")).toHaveCount(0);

  await policy.selectOption("block");
  await minVerdict.selectOption("suspected");
  await expect(page.getByLabel("Bot 重定向 URL")).toHaveCount(0);
  await page.getByTestId("entity-form-submit").click();
  await expect.poll(() => state.writes.length).toBe(1);
  expect(state.writes[0]).toMatchObject({ bot_policy: "block", bot_min_verdict: "suspected" });

  // Reopen: persisted values load back.
  await page.goto("/campaigns/1");
  await expect(page.getByLabel("Bot 策略")).toHaveValue("block");
  await expect(page.getByLabel("最低判定")).toHaveValue("suspected");

  // Redirect policy reveals the URL input and enforces http(s) with a required value.
  await page.getByLabel("Bot 策略").selectOption("redirect");
  const redirect = page.getByLabel("Bot 重定向 URL");
  await expect(redirect).toBeVisible();
  const save = page.getByTestId("entity-form-submit");
  await expect(save).toBeDisabled(); // empty URL
  await redirect.fill("javascript:alert(1)");
  await expect(save).toBeDisabled();
  await redirect.fill("https://bot.example/blocked");
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => state.writes.length).toBe(2);
  expect(state.writes[1]).toMatchObject({ bot_policy: "redirect", bot_redirect: "https://bot.example/blocked" });
});

test("flow bot_verdict filter persists and bot_class enumerates its hint", async ({ page }) => {
  const state = await editorApi(page, "flows");
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();

  await page.getByTestId("flow-filters-add").click();
  await page.getByLabel("Filter type 1").selectOption("bot_verdict");
  await expect(page.getByTestId("flow-filter-row-1")).toContainText("confirmed, suspected or unknown");
  await page.getByLabel("Filter values 1").fill("confirmed");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  const saved = JSON.parse(String(state.writes[0].filters));
  expect(saved.rows).toEqual([expect.objectContaining({ type: "bot_verdict", mode: "IS", values: ["confirmed"] })]);

  // Reopen: filter row persists.
  await page.goto("/flows/1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByLabel("Filter type 1")).toHaveValue("bot_verdict");
  await expect(page.getByLabel("Filter values 1")).toHaveValue("confirmed");

  // bot_class is a separate recognized enum with its own hint.
  await page.getByLabel("Filter type 1").selectOption("bot_class");
  await expect(page.getByTestId("flow-filter-row-1")).toContainText("declared_crawler");
  await page.getByLabel("Filter values 1").fill("declared_crawler, headless_browser");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});
