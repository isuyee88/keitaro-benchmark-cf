import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  mockBrandingApi,
  mockCampaignClickApiMetadata,
  mockDashboardApi,
  mockEntityApi,
  mockEntityFallbackLists,
  mockNotificationsApi,
  mockSettingsApi,
  seedLocale,
} from "./helpers";
import { mockEditorApi } from "./entity-editor-helpers";

async function openLog(page: Page, log: "clicks" | "conversions", options: { beforeGoto?: () => Promise<void> } = {}) {
  await seedLocale(page);
  const requests: URL[] = [];
  await mockNotificationsApi(page);
  // 日志页首屏会拉 campaigns/offers 快速筛选下拉；缺桩 401 会清 token 跳登录。
  await mockEntityFallbackLists(page);
  // 调用方若需要非空下拉选项，在 fallback 之后注册（后注册优先）再导航。
  if (options.beforeGoto) await options.beforeGoto();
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

test("FilterDialog MultiSelect: Esc closes only the dropdown and keeps the draft", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openLog(page, "clicks", {
    beforeGoto: async () => {
      await page.route("**/api/admin/campaigns?*", (route) =>
        route.fulfill({
          json: { ok: true, rows: [{ id: "camp-1", name: "Campaign One" }], total: 1, limit: 100, offset: 0 },
        }),
      );
    },
  });
  await page.getByTestId("filters").click();
  const filters = page.getByRole("dialog", { name: "Filters", exact: true });
  await filters.getByRole("button", { name: "Add filter", exact: true }).click();
  await filters.getByLabel("Filter field 1", { exact: true }).selectOption("campaignId");
  await filters.getByLabel("Filter operator 1", { exact: true }).selectOption("IN_LIST");
  await filters.getByLabel("Enter Campaign ID", { exact: true }).fill("draft-id");
  // MultiSelect 下拉展开时 Escape 归下拉自己消费：先收起下拉，Filters 与草稿保留
  // （修复前 dialog-layer 的 window-capture 先抢走 Esc，整层 Filters 关闭、草稿丢失）。
  await filters.getByLabel("Filter value 1", { exact: true }).click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await expect(listbox.getByRole("option", { name: /Campaign One/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(filters).toBeVisible();
  await expect(filters.getByLabel("Filter value 1", { exact: true })).toBeVisible();
  await expect(filters.getByLabel("Enter Campaign ID", { exact: true })).toHaveValue("draft-id");
  // 下拉层弹出后，第二次 Esc 才轮到 Filters 整层关闭。
  await page.keyboard.press("Escape");
  await expect(filters).toHaveCount(0);
});

test("@smoke desktop (1280x800): Clicks log exposes inline DateRange and 3 quick-filter selects", async ({ page }) => {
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
  // #1549 follow-up：FlowFiltersEditor 控件已双语化；本用例沿用英文锚点，固定 en-US。
  await seedLocale(page, "en-US");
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
  // Tab 状态已进入 URL（#1540 follow-up），编辑器仍在同一 Flow 上即可。
  await expect(page).toHaveURL(/\/flows\/1(?:\?|$)/);
  await expect(editor).toBeVisible();
  await expect(editor.getByTestId("flow-filters-editor")).toBeVisible();
  // 第二次 Esc 才离开编辑器（栈顶弹出后下层仍收到 Escape）。
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/flows(?:\?|$)/);
});

test("LandingSimulatorDrawer: Esc closes the simulator without leaving the Landing editor", async ({ page }) => {
  // #1549 follow-up：LandingSimulatorDrawer 文案已双语化；本用例沿用英文锚点，固定 en-US。
  await seedLocale(page, "en-US");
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

// #1545 第二批：Mantine Select 入栈/z-index token、Modal footer 常驻、进行中/草稿关闭保护与失败重试。

test("log quick-filter Select: portal dropdown uses --z-dropdown token and Esc closes only the dropdown", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openLog(page, "clicks", {
    beforeGoto: async () => {
      await page.route("**/api/admin/campaigns?*", (route) =>
        route.fulfill({
          json: { ok: true, rows: [{ id: "1", name: "Campaign One" }], total: 1, limit: 25, offset: 0 },
        }),
      );
      await page.route("**/api/admin/offers?*", (route) =>
        route.fulfill({ json: { ok: true, rows: [{ id: "2", name: "Offer Two" }], total: 1, limit: 25, offset: 0 } }),
      );
    },
  });
  const trigger = page.getByTestId("quick-filter-campaign");
  await trigger.click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await expect(listbox.getByRole("option", { name: "Campaign One", exact: true })).toBeVisible();
  // Portal 逃逸 + 语义 token（--z-dropdown = 200）。
  await expect.poll(() => listbox.evaluate((el) => !document.getElementById("root")?.contains(el))).toBe(true);
  const zIndex = await listbox.evaluate((el) => {
    let node: HTMLElement | null = el as HTMLElement;
    while (node) {
      const value = Number(getComputedStyle(node).zIndex);
      if (Number.isFinite(value) && value > 0) return value;
      node = node.parentElement;
    }
    return 0;
  });
  expect(zIndex).toBe(200);
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(page).toHaveURL(/\/reports\/clicks/);
  await expect(page.getByTestId("page-range")).toHaveText("1–25");
});

const SIMULATE_DECISION = {
  ok: true,
  result: {
    httpStatus: 302,
    destination: "https://matched.example/?c=k",
    flowId: "1",
    offerId: "1",
    landingId: null,
    clickId: "c-sim-1",
    type: "redirect",
    isBot: false,
    unique: true,
    streamUnique: true,
    globalUnique: true,
    reputation: null,
    asnEvaluated: false,
  },
};

test("Simulate traffic: short viewport keeps footer actions visible; pending run blocks Esc/X and result stays visible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await seedLocale(page);
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
  );
  let release: (() => void) | undefined;
  let hold = true;
  const bodies: unknown[] = [];
  await page.route("**/api/admin/simulate**", async (route) => {
    bodies.push(route.request().postDataJSON());
    if (hold) await new Promise<void>((resolve) => (release = resolve));
    return route.fulfill({ json: SIMULATE_DECISION });
  });
  await mockSettingsApi(page);
  await page.goto("/settings/main");
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await page.getByTestId("app-nav-maintenance").click();
  await page.getByTestId("app-nav-action-simulate").click();
  const dialog = page.getByRole("dialog", { name: "Simulate traffic", exact: true });
  await expect(dialog).toBeVisible();

  const footer = dialog.locator('[data-testid="modal-footer"]');
  await expect(footer).toBeVisible();
  const simulate = dialog.getByRole("button", { name: "Simulate", exact: true });
  const box = await simulate.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(420 + 1);
  // 长表单内容独立滚动，footer 不随内容滚走。
  await expect
    .poll(() => dialog.locator('[data-testid="modal-body"]').evaluate((el) => el.scrollHeight > el.clientHeight))
    .toBe(true);

  await simulate.click();
  await expect(dialog.getByRole("button", { name: "Simulating…", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeVisible();
  expect(bodies).toHaveLength(1);
  await expect.poll(() => release !== undefined).toBe(true);
  hold = false;
  release!();
  await expect(dialog.getByTestId("simulate-result")).toContainText("302");
  await expect(dialog.getByRole("button", { name: "Simulate", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("Click filtering lists: load failure has Retry; unsaved draft confirms before closing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedLocale(page);
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
  );
  let fail = true;
  await page.route("**/api/admin/campaigns?*", (route) => {
    if (fail) return route.fulfill({ status: 503, json: { ok: false, error: "campaigns temporarily unavailable" } });
    return route.fulfill({
      json: {
        ok: true,
        rows: [
          {
            id: "1",
            name: "Campaign One",
            blacklist: "",
            whitelist: "",
            list_mode: "blacklist",
            block_redirect: "",
          },
        ],
        total: 1,
        limit: 100,
        offset: 0,
      },
    });
  });
  await mockSettingsApi(page);
  await page.goto("/settings/main");
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await page.getByTestId("app-nav-reports").click();
  await page.getByTestId("app-nav-action-blacklist").click();
  const dialog = page.getByRole("dialog", { name: "Click filtering lists", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText("Load failed");
  fail = false;
  await dialog.getByRole("button", { name: "Retry campaigns", exact: true }).click();
  await expect(dialog.getByTestId("black-white-lists-panel")).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  await dialog.getByTestId("bwl-campaign-select").selectOption("1");
  await expect(dialog.getByTestId("campaign-lists")).toBeVisible();
  await expect(dialog.getByTestId("modal-footer")).toBeVisible();
  await expect(dialog.getByTestId("bwl-save")).toBeEnabled();
  await dialog.getByTestId("list-block-redirect").fill("https://blocked.example/");
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "Discard unsaved list changes?", exact: true });
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("confirm-cancel").click();
  await expect(confirm).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("list-block-redirect")).toHaveValue("https://blocked.example/");

  await page.keyboard.press("Escape");
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("confirm-accept").click();
  await expect(dialog).toHaveCount(0);
});

async function attachFixture(page: Page) {
  const flows: Array<{
    id: string;
    name: string;
    campaign_id: string | null;
    campaign_ids: string[];
    offer_id: string | null;
    is_default: number;
    weight: number;
    position: number;
    state: string;
    collect_clicks: number;
  }> = [
    {
      id: "10",
      name: "Alpha Shared",
      campaign_id: "1",
      campaign_ids: ["1"],
      offer_id: "5",
      is_default: 0,
      weight: 100,
      position: 0,
      state: "active",
      collect_clicks: 1,
    },
    {
      id: "11",
      name: "Beta Shared",
      campaign_id: null,
      campaign_ids: [],
      offer_id: null,
      is_default: 0,
      weight: 100,
      position: 0,
      state: "active",
      collect_clicks: 1,
    },
  ];
  const attached = new Set(["10"]);
  const attachCalls: string[] = [];
  let release: (() => void) | undefined;
  let hold = true;
  await seedLocale(page);
  await page.setViewportSize({ width: 390, height: 420 });
  await mockSettingsApi(page);
  await mockCampaignClickApiMetadata(page);
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (/settings|branding|archive/.test(url.pathname)) return route.fallback();
    if (url.pathname === "/api/admin/notifications")
      return json({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] });
    if (url.pathname === "/api/admin/auth/me")
      return json({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 });
    if (url.pathname.includes("monitoring-tasks")) return json({ ok: true, tasks: [] });
    if (url.pathname === "/api/report/group") return json({ ok: true, dims: ["flowId"], rows: [], has_more: false });
    if (url.pathname === "/api/admin/tracking-links")
      return json({ ok: true, url: "", token: null, campaignId: "1", offerId: "", issuedAt: "" });
    if (url.pathname === "/api/admin/campaigns/1")
      return json({ ok: true, row: { id: "1", name: "Campaign One", state: "active" } });
    const attach = /^\/api\/admin\/flows\/(\d+)\/attach$/.exec(url.pathname);
    if (attach && request.method() === "POST") {
      attachCalls.push(attach[1]);
      if (hold) await new Promise<void>((resolve) => (release = resolve));
      attached.add(attach[1]);
      return json({ ok: true, attached: 1, skipped: 0 }, 201);
    }
    if (url.pathname === "/api/admin/flows") {
      const search = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const rows = flows
        .filter((flow) => (search ? flow.name.toLowerCase().includes(search) : true))
        .map((flow) => ({
          ...flow,
          campaign_ids: attached.has(flow.id) ? [...new Set([...flow.campaign_ids, "1"])] : flow.campaign_ids,
        }));
      return json({ ok: true, rows, total: rows.length, limit: 250, offset: 0 });
    }
    if (url.pathname === "/api/admin/campaigns")
      return json({
        ok: true,
        rows: [{ id: "1", name: "Campaign One", state: "active" }],
        total: 1,
        limit: 250,
        offset: 0,
      });
    return json({ ok: true, rows: [], total: 0, limit: 100, offset: 0, settings: {}, logo: null, favicon: null });
  });
  return {
    attachCalls,
    stopHolding: () => {
      hold = false;
    },
    release: () => release?.(),
    waitForRelease: () => expect.poll(() => release !== undefined).toBe(true),
  };
}

test("FlowAttachDialog: footer pinned on short viewport; dirty confirm; pending Esc/X blocked; focus returns", async ({
  page,
}) => {
  const fixture = await attachFixture(page);
  await page.goto("/campaigns/1");
  const open = page.getByTestId("campaign-flow-attach");
  await expect(open).toBeVisible();
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Attach Flow", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("flow-attach-select-11")).toBeVisible();

  // 390×420：footer 操作区常驻视口，长列表在 modal-body 内独立滚动。
  await expect(dialog.getByTestId("modal-footer")).toBeVisible();
  const submit = dialog.getByTestId("flow-attach-submit");
  const box = await submit.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390 + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(420 + 1);
  await expect
    .poll(() => dialog.getByTestId("modal-body").evaluate((el) => el.scrollHeight > el.clientHeight))
    .toBe(true);

  // 已勾选但未提交：Esc 先弹丢弃确认，取消后草稿仍在。
  await dialog.getByTestId("flow-attach-select-11").check();
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "Discard selected flows?", exact: true });
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("confirm-cancel").click();
  await expect(confirm).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("flow-attach-select-11")).toBeChecked();

  // 提交进行中：Esc / X 均不关闭；完成后结果可见，关闭归还焦点。
  await submit.click();
  await expect(dialog.getByRole("button", { name: "Attaching…", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeVisible();
  await fixture.waitForRelease();
  expect(fixture.attachCalls).toEqual(["11"]);
  fixture.stopHolding();
  fixture.release();
  await expect(dialog.getByTestId("flow-attach-result")).toContainText("Attached 1 Flow");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
});

// #1545 残余收口：SavedReportsPopover 入栈/焦点归还、PostbackModal footer/草稿守卫、StatusModal Retry。

test("Saved reports popover: portal + --z-popover token; Esc closes only the panel and returns focus", async ({
  page,
}) => {
  await seedLocale(page);
  await mockEntityApi(page);
  await mockBrandingApi(page);
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.route("**/api/runtime/custom-metrics**", (route) => route.fulfill({ json: { ok: true, items: [] } }));
  await page.route("**/api/report/group**", (route) =>
    route.fulfill({ json: { ok: true, dims: ["campaignId"], rows: [], has_more: false } }),
  );
  await page.route("**/api/report/saved**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        reports: [
          {
            id: "r1",
            name: "Weekly",
            dims: ["campaignId"],
            filters: {},
            range: "7d",
            since: null,
            until: null,
            timeBasis: "click",
            columns: [],
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      },
    }),
  );
  await page.goto("/reports/create?dims=campaignId");
  const trigger = page.getByTestId("saved-reports-trigger");
  await expect(trigger).toBeVisible();
  await trigger.click();
  const nameInput = page.getByTestId("saved-report-name-input");
  await expect(nameInput).toBeVisible();
  await expect(page.getByTestId("saved-report-apply-Weekly")).toBeVisible();
  // Portal：面板挂在 #root 之外，避免被页头/工具栏裁剪。
  await expect.poll(() => nameInput.evaluate((el) => !document.getElementById("root")?.contains(el))).toBe(true);
  // 语义 token：页面级 popover 使用 --z-popover（250），不再走 Mantine 默认 300。
  const zIndex = await nameInput.evaluate((el) => {
    let node: HTMLElement | null = el as HTMLElement;
    while (node) {
      const value = Number(getComputedStyle(node).zIndex);
      if (Number.isFinite(value) && value > 0) return value;
      node = node.parentElement;
    }
    return 0;
  });
  expect(zIndex).toBe(250);
  // Esc 只收起面板（栈顶消费），焦点回触发按钮，页面不离开。
  await page.keyboard.press("Escape");
  await expect(nameInput).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page).toHaveURL(/\/reports\/create\?dims=campaignId/);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeVisible();
});

test("Postback URL dialog: footer actions outside the scroll body; unsaved alias close asks to confirm", async ({
  page,
}) => {
  await seedLocale(page);
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
  );
  await mockSettingsApi(page);
  await page.goto("/settings/main");
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  // /settings/main 下 Settings 分组默认已展开；已展开时再点会折叠导致动作项不可见。
  const settingsGroup = page.getByTestId("app-nav-settings");
  if ((await settingsGroup.getAttribute("aria-expanded")) !== "true") await settingsGroup.click();
  await expect(settingsGroup).toHaveAttribute("aria-expanded", "true");
  await page.getByTestId("app-nav-action-postback").click();
  const dialog = page.getByRole("dialog", { name: "Postback URL", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("postback-panel")).toBeVisible();
  const footer = dialog.getByTestId("modal-footer");
  await expect(footer).toBeVisible();
  await expect(footer.getByTestId("postback-save")).toBeVisible();
  await expect(footer.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();

  // 未保存别名草稿（已输入、尚未 Enter 提交）：Esc 先弹丢弃确认。
  // 取消后焦点回到输入框；离焦触发 AliasTags onBlur=add，草稿作为别名保留、弹层不关闭。
  const aliasInput = dialog.getByLabel("Add subid alias");
  await aliasInput.fill("click_id");
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "Discard unsaved changes?", exact: true });
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("confirm-cancel").click();
  await expect(confirm).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Remove subid click_id", exact: true })).toBeVisible();

  // 已提交别名再按 Esc：仍先确认；取消后别名保留、弹层不关闭。
  await page.keyboard.press("Escape");
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("confirm-cancel").click();
  await expect(confirm).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Remove subid click_id", exact: true })).toBeVisible();

  // 再次 Esc → 确认放弃 → 关闭。
  await page.keyboard.press("Escape");
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("confirm-accept").click();
  await expect(dialog).toHaveCount(0);
});

test("Status dialog: load failure shows Retry and recovers", async ({ page }) => {
  await seedLocale(page);
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
  );
  await mockSettingsApi(page);
  let fail = true;
  await page.route("**/api/admin/system/status", (route) => {
    if (fail) return route.fulfill({ status: 503, json: { ok: false, error: "status temporarily unavailable" } });
    return route.fulfill({
      json: {
        ok: true,
        runtime: { environment: "e2e", version: "1.5.0", now: "2026-12-16T00:00:00.000Z", schema: "1.5.0" },
        counters: {
          clicksRolled: 0,
          uniquesRolled: 0,
          conversions: 0,
          approved: 0,
          rejected: 0,
          latestConversionAt: null,
          rollupRuns: 0,
          rollupOkRuns: 0,
          lastRollupHour: null,
          lastRollupUpdate: null,
          lastRollupError: null,
          aeClicks24h: null,
        },
        entities: {},
        components: [{ name: "D1", detail: "e2e-db", status: "OK" }],
      },
    });
  });
  await page.route("**/api/admin/rollup/freshness", (route) =>
    route.fulfill({ json: { ok: true, watermarkHour: null, lagHours: null, sloHours: 6, status: "fresh" } }),
  );
  await page.route("**/api/admin/system/status/cockpit", (route) =>
    route.fulfill({ json: { ok: true, tierSummary: { edge: 0, tracked: 0, exact: 0 } } }),
  );
  await page.goto("/settings/main");
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await page.getByTestId("app-nav-maintenance").click();
  await page.getByTestId("app-nav-action-status").click();
  const dialog = page.getByRole("dialog", { name: "Status", exact: true });
  await expect(dialog.getByRole("alert")).toContainText("Load failed:");
  fail = false;
  await dialog.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(dialog.getByTestId("status-panel")).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});

// #1185 UI Phase-1：Offer 池抽屉（DrawerLayer + StackedMultiSelect + 草稿关闭确认）。
test("Offer pool drawer: combobox Esc closes only the listbox; clean Esc closes drawer; dirty Esc asks to discard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedLocale(page, "en-US");
  await mockEditorApi(page, {
    campaigns: [{ id: "1", name: "Campaign One", state: "active", default_offer_id: "" }],
    offers: [
      { id: "101", name: "Offer One", url: "https://one.example/", state: "active" },
      { id: "102", name: "Offer Two", url: "https://two.example/", state: "active" },
      { id: "103", name: "Offer Three", url: "https://three.example/", state: "active" },
    ],
    flows: [],
    sources: [],
    domains: [],
  });
  await mockBrandingApi(page);
  // 显式桩：Offer 池与 Offer 选项（mockEditorApi 的 ENTITY_RE 不覆盖 /campaigns/1/offers）。
  const pool = [
    { offerId: "101", isPrimary: true, sortOrder: 0, offerName: "Offer One" },
    { offerId: "102", isPrimary: false, sortOrder: 1, offerName: "Offer Two" },
  ];
  const poolWrites: unknown[] = [];
  await page.route(/\/api\/admin\/campaigns\/1\/offers$/, async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as { items: unknown[] };
      poolWrites.push(body);
      return route.fulfill({ json: { ok: true, items: pool, primaryOfferId: "101" } });
    }
    return route.fulfill({ json: { ok: true, items: pool } });
  });
  await page.route(/\/api\/admin\/offers\?limit=500$/, (route) =>
    route.fulfill({
      json: {
        ok: true,
        items: [
          { id: 101, name: "Offer One", url: "https://one.example/", state: "active" },
          { id: 102, name: "Offer Two", url: "https://two.example/", state: "active" },
          { id: 103, name: "Offer Three", url: "https://three.example/", state: "active" },
        ],
      },
    }),
  );
  await page.goto("/campaigns/1");
  await expect(page.getByTestId("campaign-editor")).toBeVisible();
  await page.getByRole("button", { name: "Tracking", exact: true }).click();
  await expect(page.getByTestId("tracking-link-panel")).toBeVisible();
  const open = page.getByTestId("open-offer-pool-btn");
  await expect(page.getByTestId("campaign-offer-pool-card")).toContainText("2 个 Offer");
  await open.click();
  const drawer = page.getByRole("dialog", { name: /Offer 池管理/ });
  await expect(drawer).toBeVisible();
  await expect(page.getByTestId("campaign-offer-pool-drawer")).toBeVisible();
  await expect(page.getByTestId("campaign-offer-pool-row-102")).toBeVisible();

  // 1) 下拉展开：Esc 只收起 listbox，抽屉与 URL 保持不变。
  await page.getByTestId("offer-pool-offers-select").click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await expect(listbox.getByRole("option", { name: /Offer Three/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(drawer).toBeVisible();
  // Tab 切换会写入 ?tab=Tracking；抽屉开关不应再改变 URL。
  await expect(page).toHaveURL(/\/campaigns\/1\?tab=Tracking$/);

  // 2) 干净草稿：第二次 Esc 关闭抽屉，不弹离开确认，焦点回到触发按钮。
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(/\/campaigns\/1\?tab=Tracking$/);
  await expect(page.getByRole("dialog", { name: "Discard unsaved Offer pool changes?" })).toHaveCount(0);
  await expect(open).toBeFocused();

  // 3) 脏草稿：移除一个 Offer 后 Esc 先弹确认；确认层 Esc 只关确认；取消保留草稿；接受才关闭。
  await open.click();
  await expect(drawer).toBeVisible();
  await page.getByTestId("campaign-offer-pool-row-102").getByRole("button", { name: "移除" }).click();
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "Discard unsaved Offer pool changes?", exact: true });
  await expect(confirm).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("confirm-cancel").click();
  await expect(confirm).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await expect(page.getByTestId("campaign-offer-pool-row-102")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("confirm-accept").click();
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(/\/campaigns\/1\?tab=Tracking$/);
  expect(poolWrites).toHaveLength(0);
});

// #1185 UI Phase-1：Modular 设置抽屉 / SaveTemplateModal（共享 Modal + DrawerLayer + StackedSelect）。
async function mockModularLandingEditor(page: Page) {
  await mockEditorApi(page, { campaigns: [], offers: [], flows: [], landings: [], sources: [], domains: [] });
  await mockBrandingApi(page);
  await page.route("**/api/admin/landings/templates", (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        status: 201,
        json: {
          ok: true,
          template: {
            id: "tpl-1",
            name: body.name,
            channel: body.channel,
            description: body.description,
            theme: body.theme,
            template_url: body.template_url,
            modular_content_json: body.modular_content_json,
          },
        },
      });
    }
    return route.fulfill({ json: { ok: true, templates: [] } });
  });
  await page.route("**/api/admin/landings/media*", (route) =>
    route.fulfill({ json: { ok: true, configured: true, items: [] } }),
  );
}

async function zIndexOf(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    let node: HTMLElement | null = el as HTMLElement;
    while (node) {
      const value = Number(getComputedStyle(node).zIndex);
      if (Number.isFinite(value) && value > 0) return value;
      node = node.parentElement;
    }
    return 0;
  });
}

test("Modular settings drawer: Esc closes only the drawer (URL unchanged); interactive Select Esc closes listbox first", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await seedLocale(page, "en-US");
  await mockModularLandingEditor(page);
  await page.goto("/landings/new");
  await expect(page.getByTestId("landing-page-editor")).toBeVisible();
  await expect(page.getByTestId("modular-template-form")).toBeVisible();
  const open = page.getByTestId("modular-settings-drawer-btn");
  await open.click();
  const drawer = page.getByRole("dialog", { name: /模板预设/ });
  await expect(drawer).toBeVisible();
  await expect(page.getByTestId("modular-settings-drawer-body")).toBeVisible();

  // 抽屉内 StackedSelect 展开：Esc 只关 listbox，抽屉保持；第二次 Esc 才关抽屉。
  await page.getByTestId("modular-preset-select").click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await expect(page).toHaveURL(/\/landings\/new$/);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(/\/landings\/new$/);
  await expect(page.getByTestId("modular-template-form")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "未保存的更改", exact: true })).toHaveCount(0);
});

test("Save template modal: Select Esc closes only listbox; next Esc closes modal; drawer-opened modal stacks above drawer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await seedLocale(page, "en-US");
  await mockModularLandingEditor(page);
  await page.goto("/landings/new");
  await expect(page.getByTestId("modular-template-form")).toBeVisible();

  // 从工具栏打开：Select 展开 → Esc 只关 listbox → 再 Esc 关 modal；均不离开编辑器。
  await page.getByRole("button", { name: "另存为模板", exact: true }).click();
  const modal = page.getByRole("dialog", { name: /另存为可复用模板/ });
  await expect(modal).toBeVisible();
  await expect(page.getByTestId("save-template-submit")).toBeDisabled();
  await page.getByTestId("save-template-channel").click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(modal).toBeVisible();
  await expect(page).toHaveURL(/\/landings\/new$/);
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(page).toHaveURL(/\/landings\/new$/);
  await expect(page.getByRole("dialog", { name: "未保存的更改", exact: true })).toHaveCount(0);

  // 从设置抽屉内打开：Modal 深度 = 抽屉 + 1（z 更高），Esc 先关 Modal 再关抽屉，不离开页面。
  await page.getByTestId("modular-settings-drawer-btn").click();
  const drawer = page.getByRole("dialog", { name: /模板预设/ });
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "另存为新模板", exact: true }).click();
  const nestedModal = page.getByRole("dialog", { name: /另存为可复用模板/ });
  await expect(nestedModal).toBeVisible();
  const drawerZ = await zIndexOf(drawer);
  const modalZ = await zIndexOf(nestedModal);
  expect(drawerZ).toBeGreaterThan(0);
  expect(modalZ).toBeGreaterThan(drawerZ);
  await page.keyboard.press("Escape");
  await expect(nestedModal).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await expect(page).toHaveURL(/\/landings\/new$/);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(/\/landings\/new$/);
});

// #1185 安全错误：PostbackModal 加载失败安全文案 + Retry，不回显上游原文。
test("Postback URL dialog: load failure shows safe notice + Retry and never echoes upstream text", async ({ page }) => {
  await seedLocale(page, "en-US");
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  let fail = true;
  await page.route("**/api/admin/settings", (route) =>
    fail
      ? route.fulfill({ status: 503, json: { ok: false, error: "postgres connection refused at 10.0.0.9" } })
      : route.fallback(),
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /仪表盘|Dashboard/ }).first()).toBeVisible();
  const settingsGroup = page.getByTestId("app-nav-settings");
  if ((await settingsGroup.getAttribute("aria-expanded")) !== "true") await settingsGroup.click();
  await page.getByTestId("app-nav-action-postback").click();
  const dialog = page.getByRole("dialog", { name: "Postback URL", exact: true });
  await expect(dialog).toBeVisible();
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("Could not load postback settings");
  await expect(alert).not.toContainText("postgres connection refused");
  await expect(alert).not.toContainText("Load failed:");
  fail = false;
  await alert.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(dialog.getByTestId("postback-panel")).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
