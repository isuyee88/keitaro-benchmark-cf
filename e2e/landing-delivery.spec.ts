import { test, expect, type Page } from "@playwright/test";

type Row = Record<string, unknown>;
async function fixture(page: Page, seed?: Row) {
  const saved: Row[] = seed ? [seed] : [];
  const writes: Row[] = [];
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let body: unknown = { ok: true, rows: [], settings: {} };
    if (path === "/api/admin/auth/me") body = { ok: true, sub: "admin", exp: 9999999999 };
    // #1540 起编辑器查询 Landing 关联引用；缺少 references 数组会让渲染抛出 “reading 'length'”。
    else if (/\/api\/admin\/landings\/[^/]+\/references$/.test(path)) body = { ok: true, references: [] };
    else if (/\/api\/admin\/landings\/[^/]+$/.test(path)) {
      if (request.method() === "PUT") {
        const next = request.postDataJSON() as Row;
        writes.push(next);
        saved[0] = { ...saved[0], ...next };
      }
      body = { ok: true, row: saved[0] };
    } else if (path === "/api/admin/landings") {
      if (request.method() === "POST") {
        const next = request.postDataJSON() as Row;
        writes.push(next);
        saved.push({ ...next, id: "1" });
        body = { ok: true, row: saved.at(-1) };
      } else body = { ok: true, limit: 100, offset: 0, rows: saved };
    } else if (path.endsWith("/zip")) body = { ok: true, zip: null };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  return { saved, writes };
}

test("Landing type switching preserves drafts and submits only the selected variant", async ({ page }, testInfo) => {
  const state = await fixture(page);
  await page.goto("/landings/new");
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("External journey");
  await page.getByTestId("landing-tab-html").click();
  await page.getByRole("textbox", { name: "HTML", exact: true }).fill('<a href="{offer}">Continue</a>');
  await page
    .getByRole("group", { name: "Type", exact: true })
    .getByRole("button", { name: /^redirect$/i })
    .click();
  await expect(page.getByRole("textbox", { name: "HTML", exact: true })).toHaveCount(0);
  const url = page.getByRole("textbox", { name: "Landing URL", exact: true });
  await url.fill("javascript:alert(1)");
  // 新建页面主按钮文案为 Create（编辑页面为 Save）。
  await expect(page.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
  await expect(page.getByRole("alert").filter({ hasText: /external HTTPS/i })).toBeVisible();
  await url.fill("https://landing.example/journey?keyword={keyword}#section");
  await page.getByRole("combobox", { name: "Redirect type", exact: true }).selectOption("double_meta");
  await page
    .getByRole("group", { name: "Type", exact: true })
    .getByRole("button", { name: /^local$/i })
    .click();
  await expect(page.getByRole("textbox", { name: "HTML", exact: true })).toHaveValue('<a href="{offer}">Continue</a>');
  await page
    .getByRole("group", { name: "Type", exact: true })
    .getByRole("button", { name: /^redirect$/i })
    .click();
  await expect(url).toHaveValue("https://landing.example/journey?keyword={keyword}#section");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  expect(state.writes[0]).toMatchObject({
    type: "redirect",
    html: null,
    url: "https://landing.example/journey?keyword={keyword}#section",
    redirect_type: "double_meta",
  });
  await page.goto("/landings/1");
  await expect(url).toHaveValue("https://landing.example/journey?keyword={keyword}#section");
  await expect(page.getByRole("combobox", { name: "Redirect type", exact: true })).toHaveValue("double_meta");
  await expect(page.getByText("ZIP archive", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/fixed Tracker CTA endpoint/i)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("landing-redirect-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("combobox", { name: "Redirect type", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("landing-redirect-mobile.png"), fullPage: true });
});

test("Landing Rich tab collapses top settings while keeping content tabs mounted", async ({ page }) => {
  await fixture(page);
  await page.goto("/landings/new");
  const tabs = page.getByTestId("landing-workspace-tabs");
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(tabs).toBeVisible();
  await expect(page.getByTestId("landing-tab-html")).toBeVisible();
  await expect(page.getByTestId("landing-tab-rules")).toHaveCount(0);
  // Routing rules live in the 2-column top panel only, not in a second tab.
  await expect(page.getByTestId("landing-routing-panel")).toBeVisible();
  await expect(name).toBeVisible();
  // Top settings and the Puck canvas are mutually exclusive; the hint keeps tabs usable.
  await expect(page.getByTestId("landing-rich-collapsed-hint")).toBeVisible();

  // Clicking the already-active Rich tab collapses the top panel; the tab bar stays mounted.
  await page.getByTestId("landing-tab-rich").click();
  await expect(tabs).toBeVisible();
  await expect(name).toBeHidden();
  await expect(page.getByTestId("landing-rich-collapsed-hint")).toHaveCount(0);

  // HTML/template are lightweight: switching to them keeps the tab bar available.
  await page.getByTestId("landing-tab-html").click();
  await expect(page.getByTestId("landing-html-mode-panel")).toBeVisible();
  await expect(tabs).toBeVisible();

  // Re-expanding the top panel never unmounts the content tabs.
  await page.getByTestId("landing-meta-toggle-btn").click();
  await expect(name).toBeVisible();
  await expect(tabs).toBeVisible();
});

for (const subtype of ["302", "meta", "js", "double_meta", "without_referrer"]) {
  test(`Landing Redirect ${subtype} reopens and preserves its subtype on save`, async ({ page }) => {
    const state = await fixture(page, {
      id: "1",
      name: "External",
      type: "redirect",
      html: null,
      url: "https://landing.example/page",
      redirect_type: subtype,
      state: "active",
    });
    await page.goto("/landings/1");
    await expect(page.getByRole("textbox", { name: "Landing URL", exact: true })).toHaveValue(
      "https://landing.example/page",
    );
    await expect(page.getByRole("combobox", { name: "Redirect type", exact: true })).toHaveValue(subtype);
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Renamed");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => state.writes.length).toBe(1);
    expect(state.writes[0]).toMatchObject({
      name: "Renamed",
      type: "redirect",
      html: null,
      url: "https://landing.example/page",
      redirect_type: subtype,
    });
    // Save success collapses the top settings panel; the collapse must not happen before the save resolves.
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toBeHidden();
  });
}
