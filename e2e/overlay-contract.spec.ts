import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { mockNotificationsApi, seedLocale } from "./helpers";
import { mockEditorApi } from "./entity-editor-helpers";

async function openLog(page: Page, log: "clicks" | "conversions") {
  await seedLocale(page);
  const requests: URL[] = [];
  await mockNotificationsApi(page);
  await page.clock.setFixedTime(new Date("2026-11-11T04:00:00Z"));
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.route("**/api/admin/exports", (route) => route.fulfill({ json: { ok: true, row: { id: "export" } } }));
  await page.route(`**/api/admin/${log}**`, (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const beforeId = Number(url.searchParams.get("before_id") ?? 0);
    const start = beforeId ? 25 : 0;
    const rows = Array.from({ length: 25 }, (_, index) => ({
      id: start + index + 1,
      conversionId: `conversion-${start + index}`,
      clickId: `click-${start + index}`,
      ts: "2026-11-10T12:00:00Z",
      createdAt: "2026-11-10T12:00:00Z",
      campaignId: "campaign",
      offerId: "offer",
      country: "US",
      isBot: false,
      isUnique: true,
      status: "approved",
      conversionType: "sale",
      statusRaw: "sale",
      currency: "USD",
      revenue: 1,
      payout: 1,
      cost: 0,
      attributed: true,
    }));
    return route.fulfill({
      json: {
        ok: true,
        rows,
        has_more: start === 0,
        next_before: start === 0 ? "2026-11-10T12:00:00Z" : null,
        next_before_id: start === 0 ? (log === "clicks" ? "25" : 25) : null,
      },
    });
  });
  await page.goto(`/reports/${log}`);
  const closeSidebar = page.getByRole("button", { name: "Close sidebar", exact: true });
  if (await closeSidebar.isVisible()) await closeSidebar.click();
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
  return requests;
}

for (const log of ["clicks", "conversions"] as const) {
  test(`${log}: custom range summary, reopened inputs and API share UTC+8 times`, async ({ page }) => {
    const requests = await openLog(page, log);
    await page.getByTestId("filters").click();
    const filters = page.getByRole("dialog", { name: "Filters", exact: true });
    const trigger = filters.getByRole("button", { name: "Date range", exact: true });
    for (const [start, end] of [
      ["2026-11-09T00:00", "2026-11-10T00:00"],
      ["2026-11-09T12:05", "2026-11-09T12:25"],
    ]) {
      await trigger.click();
      const calendar = page.getByRole("dialog", { name: "Date range", exact: true });
      await calendar.getByLabel("Custom start time").fill(start);
      await calendar.getByLabel("Custom end time").fill(end);
      await calendar.getByRole("button", { name: "Apply custom range", exact: true }).click();
      await expect(trigger).toContainText(`${start.replace("T", " ")} → ${end.replace("T", " ")}`);
      await expect(trigger).toContainText("UTC+8");
      await expect(trigger).toContainText("end exclusive");
      await trigger.click();
      await expect(calendar.getByLabel("Custom start time")).toHaveValue(start);
      await expect(calendar.getByLabel("Custom end time")).toHaveValue(end);
      await calendar.getByRole("button", { name: "Cancel", exact: true }).click();
    }
    await filters.getByRole("button", { name: "Apply", exact: true }).click();
    await expect.poll(() => requests.at(-1)!.searchParams.get("since_iso")).toBe("2026-11-09T04:05:00.000Z");
    expect(requests.at(-1)!.searchParams.get("until_iso")).toBe("2026-11-09T04:25:00.000Z");
  });

  test(`${log}: export declares matching rows and downloads all matching pages`, async ({ page }) => {
    await openLog(page, log);
    await page.getByRole("button", { name: /下一页|Next page/, exact: true }).click();
    await expect(page.getByTestId("page-range")).toHaveText("26–50");
    await expect(page.getByTestId("export")).toHaveText("Export matching rows");
    const download = page.waitForEvent("download");
    await page.getByTestId("export").click();
    const csv = await readFile((await (await download).path())!, "utf8");
    const lines = csv.trim().split(/\r?\n/);
    expect(lines).toHaveLength(51);
    expect(csv).toContain(log === "clicks" ? "click-0" : "conversion-0");
    expect(csv).toContain(log === "clicks" ? "click-49" : "conversion-49");
  });
}

for (const width of [1440, 390]) {
  test(`nested date dialog owns Escape and focus at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openLog(page, "clicks");
    const filtersTrigger = page.getByTestId("filters");
    await filtersTrigger.click();
    const filters = page.getByRole("dialog", { name: "Filters", exact: true });
    await filters.getByRole("button", { name: "Add filter", exact: true }).click();
    await filters.getByLabel("Filter field 1", { exact: true }).selectOption("country");
    await filters.getByLabel("Filter value 1", { exact: true }).fill("US");
    const dateTrigger = filters.getByRole("button", { name: "Date range", exact: true });
    await dateTrigger.click();
    const calendar = page.getByRole("dialog", { name: "Date range", exact: true });
    await expect(calendar).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(calendar).toHaveCount(0);
    await expect(filters).toBeVisible();
    await expect(filters.getByLabel("Filter value 1", { exact: true })).toHaveValue("US");
    await expect(dateTrigger).toBeFocused();
    await filters.getByRole("button", { name: "Apply", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(filters.getByRole("button", { name: "Close", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(filters.getByRole("button", { name: "Apply", exact: true })).toBeFocused();
    await dateTrigger.click();
    await calendar.getByRole("button", { name: "Cancel", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(calendar.getByRole("button", { name: "Today", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(calendar.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await calendar.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dateTrigger).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(filters).toHaveCount(0);
    await expect(filtersTrigger).toBeFocused();
    await filtersTrigger.click();
    await page
      .getByRole("dialog", { name: "Filters", exact: true })
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(filtersTrigger).toBeFocused();
  });
}

test("390px date portal is clickable above Filters and scrolls to custom times", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLog(page, "clicks");
  await page.getByTestId("filters").click();
  const filters = page.getByRole("dialog", { name: "Filters", exact: true });
  const trigger = filters.getByRole("button", { name: "Date range", exact: true });
  await trigger.click();
  const calendar = page.getByRole("dialog", { name: "Date range", exact: true });
  await calendar.getByRole("button", { name: "Yesterday", exact: true }).click({ timeout: 3000 });
  await expect(calendar).toHaveCount(0);
  await expect(trigger).toHaveText("Yesterday");
  await trigger.click();
  await calendar.getByLabel("Custom start time").fill("2026-11-09T12:05");
  await calendar.getByLabel("Custom end time").fill("2026-11-09T12:25");
  await calendar.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(trigger).toHaveText("Yesterday");
  await expect(trigger).toBeFocused();
});

test("desktop (1280x800): Clicks log exposes inline DateRange and 3 quick-filter selects", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openLog(page, "clicks");
  await expect(page.getByTestId("log-quick-date")).toBeVisible();
  await expect(page.getByTestId("quick-filter-campaign")).toBeVisible();
  await expect(page.getByTestId("quick-filter-offer")).toBeVisible();
  await expect(page.getByTestId("quick-filter-country")).toBeVisible();
});

// #1545 F-MODAL-01：未注册的下拉/日历/裸 Modal 会被整页编辑器的 capture 级 Escape 抢先关闭。
// 以上日期栈用例（nested date dialog owns Escape）已覆盖 FilterDialog → DateRange；
// 下面补齐 TemplateCombobox、FlowFiltersEditor MultiSelect 与 LandingSimulatorDrawer。

test("TemplateCombobox: Esc closes only the portal listbox, editor stays; next Esc still leaves", async ({ page }) => {
  await mockEditorApi(page, { sources: [{ id: "s1", name: "Source 1", type: "manual" }] });
  await page.goto("/sources/s1");
  const input = page.getByRole("combobox", { name: "From template", exact: true });
  await expect(input).toBeVisible();
  await input.click();
  await input.fill("roller");
  const option = page.getByRole("option", { name: /RollerAds/ });
  await expect(option).toBeVisible();
  // Portal：listbox 在 #root 之外，不被编辑器滚动/overflow 容器裁剪。
  await expect.poll(() => option.evaluate((el) => !document.getElementById("root")?.contains(el))).toBe(true);
  await expect(input).toHaveAttribute("aria-expanded", "true");
  await expect(input).toHaveAttribute("aria-activedescendant", /.+-option-0$/);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(input).toHaveAttribute("aria-expanded", "false");
  // 只关下拉：编辑器仍在当前 URL / 未被离开确认打断。
  await expect(page).toHaveURL(/\/sources\/s1$/);
  await expect(page.getByTestId("object-editor")).toBeVisible();
  // 栈已弹出：再按 Esc 才轮到整页编辑器 leaveTo。
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/sources(?:\?|$)/);
});

test("FlowFiltersEditor MultiSelect: Esc closes dropdown only, second Esc leaves the Flow editor", async ({ page }) => {
  const filters = {
    version: 2,
    mode: "AND",
    rows: [{ type: "country", values: ["US"], mode: "IS", valueMode: "OR", match: "exact" }],
  };
  await mockEditorApi(page, {
    campaigns: [{ id: "1", name: "Overlay fixture campaign", state: "active", archived_at: null }],
    flows: [
      {
        id: "1",
        name: "Overlay Flow",
        campaign_ids: ["1"],
        state: "active",
        filters: JSON.stringify(filters),
        schema_rows: [],
        landing_pool: [],
        offer_pool: [],
      },
    ],
  });
  await page.goto("/flows/1");
  const editor = page.getByTestId("fullpage-entity-editor");
  await editor.getByRole("button", { name: "Filters", exact: true }).click();
  const select = editor.getByLabel("Filter values select 1", { exact: true });
  await select.click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  // Portal：选项列表在 #root 之外（不被 Modal/编辑器 overflow 容器裁剪）。
  await expect.poll(() => listbox.evaluate((el) => !document.getElementById("root")?.contains(el))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(page).toHaveURL(/\/flows\/1$/);
  await expect(editor).toBeVisible();
  await expect(editor.getByTestId("flow-filters-editor")).toBeVisible();
  // 第二次 Esc 才离开编辑器（栈顶弹出后下层仍收到 Escape）。
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/flows(?:\?|$)/);
});

test("LandingSimulatorDrawer: Esc closes the simulator without leaving the Landing editor", async ({ page }) => {
  await mockEditorApi(page, {
    landings: [{ id: "l1", name: "Sim Landing", status: "active", url: "https://landing.example/" }],
  });
  await page.goto("/landings/l1");
  const open = page.getByTestId("landing-simulate-open");
  await expect(open).toBeVisible();
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Traffic Simulator (Dry Run)" });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/landings\/l1$/);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/landings\/l1$/);
  await expect(page.getByTestId("landing-page-editor")).toBeVisible();
  await expect(open).toBeFocused();
});
