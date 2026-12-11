import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

import type { EntityName } from "../web/src/lib/entities";
import { mockBrandingApi, mockCampaignClickApiMetadata, mockSettingsApi } from "./helpers";

type Row = { id: string; [key: string]: unknown };
type ListRequest = { entity: EntityName; limit: number; offset: number; q: string; campaignId: string; state: string };

const ENTITY_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)(\?[^/]*)?$/;
const ITEM_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)\/([^/?]+)$/;
const respond = (route: Route, status: number, body: unknown) => route.fulfill({ status, json: body });

function catalog(prefix: string, label: string, extra: Record<string, unknown> = {}): Row[] {
  return Array.from({ length: 320 }, (_, index) => {
    const number = String(index + 1).padStart(3, "0");
    return { id: `${prefix}${number}`, name: `${label} ${number}`, ...extra };
  });
}

/** Every API request is intercepted; this suite cannot reach shared Worker/D1 data. */
async function relationFixture(page: Page, seed: Partial<Record<EntityName, Row[]>> = {}) {
  let store: Record<EntityName, Row[]> = {
    campaigns: [
      { id: "c1", name: "Parent campaign", state: "active" },
      ...catalog("c", "Campaign", { state: "active" }),
    ],
    offers: [
      { id: "o1", name: "Editable offer", url: "https://offer.example.test", status: "paused", network_id: "n300" },
      ...catalog("o", "Offer", { url: "https://offer.example.test", status: "active" }),
    ],
    flows: [
      {
        id: "f1",
        name: "Editable flow",
        campaign_id: "c1",
        campaign_ids: ["c1"],
        campaign_count: 1,
        offer_id: "o300",
        state: "inactive",
      },
    ],
    landings: catalog("l", "Landing", { campaign_id: "c1", type: "local", state: "active" }),
    sources: catalog("s", "Source", { type: "manual", status: "active" }),
    networks: catalog("n", "Network", { status: "active" }),
    domains: catalog("d", "Domain").map((row, index) => ({
      ...row,
      hostname: `domain-${String(index + 1).padStart(3, "0")}.example.test`,
      status: "active",
    })),
    groups: catalog("g", "Group"),
    ...seed,
  };
  let lists: ListRequest[] = [];
  let details: string[] = [];
  let saves: Array<{ entity: EntityName; id: string; body: Record<string, unknown> }> = [];
  let creates: Array<{ entity: EntityName; body: Record<string, unknown> }> = [];
  let unexpected: string[] = [];

  await page.route("**/api/**", (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    unexpected = [...unexpected, `${route.request().method()} ${new URL(route.request().url()).pathname}`];
    expect.soft(unexpected, "Every API request must be handled by the relation fixture").toEqual([]);
    return respond(route, 503, { ok: false, error: "Unmocked API request" });
  });
  await page.route("**/api/rum", (route) =>
    route.request().method() === "POST" ? route.fulfill({ status: 204 }) : route.fallback(),
  );
  await mockBrandingApi(page);
  await mockCampaignClickApiMetadata(page);
  await mockSettingsApi(page);
  await page.route("**/api/admin/auth/me**", (route) =>
    respond(route, 200, { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
  );
  await page.route(
    /\/api\/report\/(group|networks|over|progression|progression\/landings|range|saved)(\?|$)/,
    (route) => (route.request().method() === "GET" ? respond(route, 200, { ok: true, rows: [] }) : route.fallback()),
  );
  await page.route("**/api/runtime/currency", (route) => respond(route, 200, { currency: "USD", rates: { USD: 1 } }));
  await page.route("**/api/admin/flows/*/monitoring-tasks**", (route) => respond(route, 200, { ok: true, tasks: [] }));
  // Network 编辑器会预拉连接器配置（NetworkConnectorPanel）；不桩会算作「未 mock 的 API 请求」。
  await page.route("**/api/admin/networks/*/connector**", (route) =>
    respond(route, 200, { ok: true, connector: null }),
  );

  await page.route(ITEM_RE, (route) => {
    const [, , , entityPart, rawId] = new URL(route.request().url()).pathname.split("/");
    const entity = entityPart as EntityName;
    const id = decodeURIComponent(rawId);
    const previous = store[entity].find((row) => row.id === id);
    if (!previous) return respond(route, 404, { ok: false, error: "Object not found" });
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      const row = {
        ...previous,
        ...body,
        ...(entity === "flows" && Array.isArray(body.rows) ? { schema_rows: body.rows } : {}),
      };
      store = { ...store, [entity]: store[entity].map((entry) => (entry.id === id ? row : entry)) };
      saves = [...saves, { entity, id, body }];
      return respond(route, 200, { ok: true, row });
    }
    details = [...details, `${entity}/${id}`];
    return respond(route, 200, { ok: true, row: previous });
  });

  await page.route(ENTITY_RE, (route) => {
    const url = new URL(route.request().url());
    const entity = url.pathname.split("/")[3] as EntityName;
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      const row = { ...body, id: `created-${entity}-${store[entity].length + 1}` };
      creates = [...creates, { entity, body }];
      store = { ...store, [entity]: [...store[entity], row] };
      return respond(route, 201, { ok: true, row });
    }
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const q = url.searchParams.get("q") ?? "";
    const campaignId = url.searchParams.get("campaign_id") ?? "";
    const state = url.searchParams.get("state") ?? "";
    lists = [...lists, { entity, limit, offset, q, campaignId, state }];
    const rows = store[entity].filter(
      (row) =>
        (!q ||
          String(entity === "domains" ? row.hostname : row.name)
            .toLowerCase()
            .includes(q.toLowerCase())) &&
        (!campaignId || row.campaign_id === campaignId) &&
        (!state || (row.state ?? row.status) === state),
    );
    return respond(route, 200, {
      ok: true,
      rows: rows.slice(offset, offset + limit),
      total: rows.length,
      limit,
      offset,
    });
  });

  return {
    get store() {
      return store;
    },
    get lists() {
      return lists;
    },
    get details() {
      return details;
    },
    get saves() {
      return saves;
    },
    get creates() {
      return creates;
    },
    get unexpected() {
      return unexpected;
    },
  };
}

const combo = (page: Page | Locator, label: string) => page.getByRole("combobox", { name: label, exact: true });
const options = (page: Page | Locator, label: string) =>
  page.getByRole("listbox", { name: `${label} options`, exact: true });

// RelationSelect 的 Combobox 声明了 withinPortal：下拉列表渲染到 body，不在对话框/编辑器子树内。
// 因此 scope 只用于定位输入框，列表必须从页面根（root）查，否则 dialog.getByRole("listbox") 永远找不到。
async function search(scope: Page | Locator, label: string, query: string, root?: Page) {
  const input = combo(scope, label);
  await input.click();
  await input.fill(query);
  return options(root ?? (scope as Page), label);
}

async function pick(scope: Page | Locator, label: string, query: string, option: RegExp, root?: Page) {
  const list = await search(scope, label, query, root);
  await list.getByRole("option", { name: option }).click();
}

/** #318: measure rendered inputs, not just page overflow; reuse the existing mock fixture. */
async function expectTargetRowLayout(
  page: Page,
  row: Locator,
  targets: readonly string[],
  numericFields: readonly string[],
  removeName: string,
  artifact: string,
  widths: readonly number[] = [320, 390, 768, 1440],
) {
  const controls = [
    ...targets.map((label) => combo(row, label)),
    ...numericFields.map((label) => row.getByLabel(label, { exact: true })),
    row.getByRole("button", { name: removeName, exact: true }),
  ];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    for (const control of controls) {
      await expect(control).toBeVisible();
      await expect(control).toBeEnabled();
    }
    await row.scrollIntoViewIfNeeded();
    await row.screenshot({ path: test.info().outputPath(`${artifact}-${width}.png`) });
    const bounds = await row.boundingBox();
    expect(bounds, `row bounds at ${width}`).not.toBeNull();
    const boxes = await Promise.all(controls.map((control) => control.boundingBox()));
    await test.info().attach(`${artifact}-${width}-geometry`, {
      body: Buffer.from(JSON.stringify({ width, bounds, boxes })),
      contentType: "application/json",
    });
    for (const [index, box] of boxes.entries()) {
      expect(box, `control ${index} bounds at ${width}`).not.toBeNull();
      if (!box || !bounds) throw new Error("Visible row/control has no rendered bounds");
      expect(box.width, `readable control ${index} at ${width}`).toBeGreaterThanOrEqual(
        index < targets.length ? 160 : 60,
      );
      expect(box.height, `operable control ${index} at ${width}`).toBeGreaterThanOrEqual(32);
      expect(box.x).toBeGreaterThanOrEqual(Math.max(0, bounds.x) - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(Math.min(width, bounds.x + bounds.width) + 1);
    }
    for (let left = 0; left < boxes.length; left++) {
      for (let right = left + 1; right < boxes.length; right++) {
        const a = boxes[left],
          b = boxes[right];
        if (!a || !b) throw new Error("Visible controls have no rendered bounds");
        const overlapWidth = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const overlapHeight = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        expect(overlapWidth > 1 && overlapHeight > 1, `overlap ${left}/${right} at ${width}`).toBe(false);
      }
    }
    if (width === 1440) {
      const centers = boxes.map((box) => {
        if (!box) throw new Error("Visible desktop control has no rendered bounds");
        return box.y + box.height / 2;
      });
      expect(Math.max(...centers) - Math.min(...centers), "desktop controls stay on one row").toBeLessThanOrEqual(2);
    }
  }
  // The single selection/save journey is mobile; viewport changes do not repeat writes.
  await page.setViewportSize({ width: 390, height: 844 });
}

test("#292 Flow relation catalogs request bounded pages without eagerly draining later pages", async ({ page }) => {
  const fixture = await relationFixture(page);
  await page.goto("/flows/f1");
  await expect(page.getByLabel("Offer", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByLabel("Offer", { exact: true })).toBeEnabled();
  await page.getByLabel("Offer", { exact: true }).click();
  await expect.poll(() => fixture.lists.filter((request) => request.entity === "offers").length).toBeGreaterThan(0);

  const catalogs = fixture.lists.filter((request) => ["offers", "landings", "campaigns"].includes(request.entity));
  expect(
    catalogs.every((request) => request.limit > 0 && request.limit <= 50),
    JSON.stringify(catalogs),
  ).toBe(true);
  expect(
    catalogs.every((request) => request.offset === 0),
    JSON.stringify(catalogs),
  ).toBe(true);
  expect(fixture.unexpected).toEqual([]);
});

test("active Flow target search excludes paused Offers while inactive drafts may retain them", async ({ page }) => {
  const fixture = await relationFixture(page);
  await page.goto("/flows/f1");
  await page.getByLabel("Status", { exact: true }).selectOption("active");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  let list = await search(page, "Offer", "Editable offer");
  await expect(list.getByRole("option", { name: /^Editable offer\b/ })).toHaveCount(0);
  // 用 Tab 收起下拉（RelationSelect 自带 onKeyDown Tab → close）。
  // 不用 Escape：整页编辑器的 capture 级 Escape 会先离开页面（见 #E3 报告的 dialog-layer 缺陷）。
  await combo(page, "Offer").press("Tab");
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await page.getByLabel("Status", { exact: true }).selectOption("inactive");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  list = await search(page, "Offer", "Editable offer");
  await expect(list.getByRole("option", { name: /^Editable offer\b/ })).toBeVisible();
  expect(fixture.saves).toEqual([]);
  expect(fixture.unexpected).toEqual([]);
});

test("#292 searches beyond 200 on the server, persists IDs and refreshes renamed relation labels in the SPA", async ({
  page,
}) => {
  const fixture = await relationFixture(page, {
    offers: [{ id: "o1", name: "Editable offer", url: "https://offer.example.test", status: "paused" }],
  });
  await page.goto("/offers/o1");
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  const searchResults = await search(page, "Affiliate network ID", "Network 300");
  await expect(searchResults.getByRole("option", { name: /^Network 300\b/ })).toBeVisible();
  await page.screenshot({ path: ".gstack/gallery-remaining-20261113/relation-search-300.png", fullPage: true });
  await searchResults.getByRole("option", { name: /^Network 300\b/ }).click();
  expect(
    fixture.lists.some(
      (request) => request.entity === "networks" && request.q === "Network 300" && request.limit <= 50,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // #1148 E3：整页编辑器保存后停留，因此以「已保存」通知为成功锚点，再回列表验证标签/值已持久化。
  await expect(page.getByText("Offer saved", { exact: true })).toBeVisible();
  expect(fixture.store.offers[0].network_id).toBe("n300");
  await page.getByTestId("app-sidebar").locator('a[href="/offers"]').click();
  await expect(page.getByRole("link", { name: "Editable offer", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Editable offer", exact: true }).click();
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  await expect(combo(page, "Affiliate network ID")).toHaveValue("Network 300");
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Cancel", exact: true }).click();

  await page.getByTestId("app-sidebar").locator('a[href="/networks"]').click();
  await page
    .getByTestId("object-list-networks")
    .getByRole("textbox", { name: "搜索", exact: true })
    .fill("Network 300");
  await page.getByRole("link", { name: "Network 300", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Renamed network 300");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByTestId("app-sidebar").locator('a[href="/offers"]').click();
  await page.getByRole("link", { name: "Editable offer", exact: true }).click();
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  await expect(combo(page, "Affiliate network ID")).toHaveValue("Renamed network 300");
  expect(fixture.unexpected).toEqual([]);
});

test("#292 keeps an off-page selected name, loads more explicitly and supports keyboard selection and Escape", async ({
  page,
}) => {
  const fixture = await relationFixture(page);
  await page.goto("/offers/o1");
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  const input = combo(page, "Affiliate network ID");
  await expect(input).toHaveValue("Network 300");
  expect(fixture.details).toContain("networks/n300");
  await input.click();
  const list = options(page, "Affiliate network ID");
  // ⚠️ 真实无障碍缺陷（勿改断言放行）：f438e834（#874）把下拉换成 Mantine Combobox 后，旧实现
  // `<div role="option" aria-selected={item.value === value}>` 的 aria-selected 丢了：
  // Mantine Combobox.Option 只把 active/selected 映射成 data-combobox-active / data-combobox-selected，
  // 不输出 aria-selected（node_modules/@mantine/core/esm/components/Combobox/ComboboxOption/ComboboxOption.mjs）。
  // 结果：当前选中项对读屏器不可见（WAI-ARIA 单选 listbox 的 option 必须有 aria-selected）。
  // 修复方向（web/，超出本次 e2e 写集）：RelationSelect.tsx 给 Combobox.Option 显式补
  // aria-selected={item.value === value}（键盘光标继续用 data 标记）。
  await expect(list.getByRole("option", { name: /^Network 300\b/ })).toHaveAttribute("aria-selected", "true");
  await expect(list.getByRole("option", { name: /^Network 050\b/ })).toBeVisible();
  await expect(list.getByRole("option", { name: /^Network 051\b/ })).toHaveCount(0);
  expect(
    fixture.lists.filter((request) => request.entity === "networks").every((request) => request.offset === 0),
  ).toBe(true);
  await list.getByRole("button", { name: "Load more", exact: true }).click();
  await expect(list.getByRole("option", { name: /^Network 051\b/ })).toBeVisible();
  await page.screenshot({ path: ".gstack/gallery-remaining-20261113/relation-pagination.png", fullPage: true });
  expect(
    fixture.lists.some((request) => request.entity === "networks" && request.offset === 50 && request.limit === 50),
  ).toBe(true);
  await input.fill("Network 099");
  await expect(list.getByRole("option", { name: /^Network 099\b/ })).toBeVisible();
  await expect(list.getByRole("option", { name: /^Network 300\b/ })).toHaveCount(0);
  // ⚠️ 真实产品缺陷（勿改断言放行）：整页编辑器的 dialog-layer 用 window **capture** 级 keydown
  // 独占 Escape（web/src/lib/dialog-layer.ts:52-57：preventDefault + stopImmediatePropagation
  // → 关闭编辑器并离开页面），于是 RelationSelect.tsx:220-223 自己「Escape 收起下拉并还原选中值」
  // 的处理永远收不到事件：下拉展开时按 Esc 会直接离开编辑器，选中值/草稿上下文全丢。
  // 修复方向：弹层/下拉展开时编辑器层不得独占 Escape（把 Combobox 注册为更高层，或编辑器层先检查弹层 open 态）。
  await input.press("Escape");
  await expect(input).toHaveValue("Network 300");
  await expect(page).toHaveURL(/\/offers\/o1$/);
  await search(page, "Affiliate network ID", "Network 099");
  await expect(list.getByRole("option", { name: /^Network 099\b/ })).toBeVisible();
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(input).toHaveValue("Network 099");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => fixture.store.offers[0].network_id).toBe("n099");
});

test("#292 keyboard navigation scrolls the active option into view and Group names stay unique", async ({ page }) => {
  await relationFixture(page, {
    groups: [
      { id: "duplicate-1", name: "Duplicate group" },
      { id: "duplicate-2", name: "Duplicate group" },
    ],
  });
  await page.goto("/offers/o1");
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  const input = combo(page, "Affiliate network ID");
  await expect(input).toHaveValue("Network 300");
  await input.click();
  const list = options(page, "Affiliate network ID");
  await expect(list.getByRole("option", { name: /^Network 050\b/ })).toBeVisible();
  for (let index = 0; index < 52; index++) await input.press("ArrowDown");
  const activeId = await input.getAttribute("aria-activedescendant");
  const active = page.locator(`[id="${activeId}"]`);
  await expect(active).toContainText("Network 050");
  const optionBox = await active.boundingBox();
  const listBox = await list.boundingBox();
  expect(optionBox!.y).toBeGreaterThanOrEqual(listBox!.y);
  expect(optionBox!.y + optionBox!.height).toBeLessThanOrEqual(listBox!.y + listBox!.height + 1);
  // 收起下拉只是本用例的准备动作（真正断言是滚动定位与 Group 重名去重），
  // 因此用 RelationSelect 已实现的 Tab → close；Escape 在整页编辑器会被
  // dialog-layer 的 capture 监听抢先「离开页面」（见下方 Escape 用例的 blocker）。
  await input.press("Tab");
  const groups = await search(page, "Group", "Duplicate");
  await expect(groups.getByRole("option", { name: "Duplicate group", exact: true })).toHaveCount(1);
});

test("#881 keeps the keyboard cursor when loading the next relation page", async ({ page }) => {
  const fixture = await relationFixture(page);
  await page.goto("/offers/o1");
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  const input = combo(page, "Affiliate network ID");
  await expect(input).toHaveValue("Network 300");
  await input.click();
  const list = options(page, "Affiliate network ID");
  await expect(list.getByRole("option", { name: /^Network 050\b/ })).toBeVisible();
  for (let index = 0; index < 52; index++) await input.press("ArrowDown");
  const activeId = await input.getAttribute("aria-activedescendant");
  expect(activeId).toBeTruthy();
  await expect(page.locator(`[id="${activeId}"]`)).toContainText("Network 050");
  await list.getByRole("button", { name: "Load more", exact: true }).click();
  await expect(list.getByRole("option", { name: /^Network 051\b/ })).toBeVisible();
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute("aria-activedescendant", activeId!);
  await input.press("ArrowDown");
  const nextId = await input.getAttribute("aria-activedescendant");
  await expect(page.locator(`[id="${nextId}"]`)).toContainText("Network 051");
  await input.press("Enter");
  await expect(input).toHaveValue("Network 051");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => fixture.store.offers[0].network_id).toBe("n051");
  expect(fixture.unexpected).toEqual([]);
});

test("#881 selects a literal Group name and clears it as a separate action", async ({ page }) => {
  const fixture = await relationFixture(page, { groups: [{ id: "g1", name: "__clear__" }] });
  await page.goto("/offers/o1");
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  const input = combo(page, "Group");
  const list = await search(page, "Group", "__clear__");
  await list.getByRole("option", { name: "__clear__", exact: true }).click();
  await expect(input).toHaveValue("__clear__");
  await expect(input).toHaveAttribute("aria-expanded", "false");

  await input.click();
  await expect(list).toBeVisible();
  await expect(input).toHaveAttribute("aria-controls", (await list.getAttribute("id"))!);
  const selected = list.getByRole("option", { name: "__clear__", exact: true });
  await expect(selected).toHaveAttribute("aria-selected", "true");
  const clear = list.getByRole("option").first();
  await input.press("ArrowUp");
  await expect(input).toHaveAttribute("aria-activedescendant", (await clear.getAttribute("id"))!);
  await expect(selected).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await expect(input).not.toHaveAttribute("aria-activedescendant", /.+/);

  await input.press("ArrowDown");
  await expect(input).toHaveAttribute("aria-activedescendant", (await clear.getAttribute("id"))!);
  await selected.hover();
  await expect(input).toHaveAttribute("aria-activedescendant", (await selected.getAttribute("id"))!);
  await input.press("Enter");
  await expect(input).toHaveValue("__clear__");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => fixture.saves.length).toBe(1);
  expect(fixture.saves[0].body.group_name).toBe("__clear__");
});

test("#292 failed search and later page show retry without clearing the selected relation", async ({ page }) => {
  const fixture = await relationFixture(page);
  let searchFailure = true;
  let pageFailure = true;
  await page.route(ENTITY_RE, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/networks") && url.searchParams.get("q") === "Network 299" && searchFailure) {
      return respond(route, 503, { ok: false, error: "Search temporarily unavailable" });
    }
    if (url.pathname.endsWith("/networks") && Number(url.searchParams.get("offset")) === 50 && pageFailure) {
      return respond(route, 503, { ok: false, error: "Next page temporarily unavailable" });
    }
    return route.fallback();
  });
  await page.goto("/offers/o1");
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  const input = combo(page, "Affiliate network ID");
  await expect(input).toHaveValue("Network 300");
  const list = await search(page, "Affiliate network ID", "Network 299");
  await expect(page.getByRole("alert").filter({ hasText: "Search temporarily unavailable" })).toBeVisible();
  searchFailure = false;
  await list.getByRole("button", { name: /retry/i }).click();
  await expect(list.getByRole("option", { name: /^Network 299\b/ })).toBeVisible();
  // ⚠️ 真实产品缺陷（勿改断言放行）：整页编辑器的 dialog-layer 用 window **capture** 级 keydown
  // 独占 Escape（web/src/lib/dialog-layer.ts:52-57：preventDefault + stopImmediatePropagation
  // → 关闭编辑器并离开页面），于是 RelationSelect.tsx:220-223 自己「Escape 收起下拉并还原选中值」
  // 的处理永远收不到事件：下拉展开时按 Esc 会直接离开编辑器，选中值/草稿上下文全丢。
  // 修复方向：弹层/下拉展开时编辑器层不得独占 Escape（把 Combobox 注册为更高层，或编辑器层先检查弹层 open 态）。
  await input.press("Escape");
  await expect(input).toHaveValue("Network 300");
  await input.click();
  await list.getByRole("button", { name: "Load more", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Next page temporarily unavailable" })).toBeVisible();
  await expect(list.getByRole("option", { name: /^Network 001\b/ })).toBeVisible();
  pageFailure = false;
  await list.getByRole("button", { name: /retry/i }).click();
  await expect(list.getByRole("option", { name: /^Network 051\b/ })).toBeVisible();
  await input.press("Escape");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => fixture.store.offers[0].network_id).toBe("n300");
});

for (const detailStatus of [404, 503]) {
  test(`#292 selected detail ${detailStatus} retains the ID and explicitly reports unavailable detail`, async ({
    page,
  }) => {
    const fixture = await relationFixture(page);
    let failed = true;
    await page.route("**/api/admin/networks/n300", (route) =>
      failed ? respond(route, detailStatus, { ok: false, error: "Selected network unavailable" }) : route.fallback(),
    );
    await page.goto("/offers/o1");
    await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
    const input = combo(page, "Affiliate network ID");
    await expect(input).toHaveValue(/n300/);
    await expect(page.getByRole("alert").filter({ hasText: /network.*unavailable|unavailable.*n300/i })).toBeVisible();
    if (detailStatus === 503) {
      failed = false;
      await page.getByRole("button", { name: /retry/i }).click();
      await expect(input).toHaveValue("Network 300");
    }
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => fixture.saves.length).toBe(1);
    expect(fixture.saves[0].body.network_id).toBe("n300");
  });
}

for (const target of [
  { entity: "groups", field: "分组", title: "Group", input: "Name", value: "New inline group", key: "group_name" },
  {
    entity: "sources",
    field: "流量来源",
    title: "Source",
    input: "Name",
    value: "New inline source",
    key: "default_source_id",
  },
  {
    entity: "domains",
    field: "域名",
    title: "Domain",
    input: "Domain",
    value: "new-inline.example.test",
    key: "domain_id",
  },
] as const) {
  test(`#292 inline Create ${target.title} retries, cancels and preserves the Campaign draft`, async ({ page }) => {
    const fixture = await relationFixture(page);
    let failCreate = true;
    await page.route(ENTITY_RE, (route) => {
      if (
        route.request().method() === "POST" &&
        new URL(route.request().url()).pathname.endsWith(`/${target.entity}`) &&
        failCreate
      ) {
        return respond(route, 503, { ok: false, error: "Creation temporarily unavailable" });
      }
      return route.fallback();
    });
    await page.goto("/campaigns/c1");
    await page.getByLabel("Campaign name", { exact: true }).fill("Unsaved parent draft");
    await combo(page, target.field).click();
    await page.getByRole("button", { name: `Create ${target.title}`, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `Create ${target.title}`, exact: true });
    await dialog.getByLabel(target.input, { exact: true }).fill(target.value);
    if (target.entity === "groups") {
      await page.screenshot({ path: ".gstack/gallery-remaining-20261113/relation-inline-create.png", fullPage: true });
    }
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("Creation temporarily unavailable");
    await expect(dialog.getByLabel(target.input, { exact: true })).toHaveValue(target.value);
    expect(fixture.saves).toEqual([]);
    failCreate = false;
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(combo(page, target.field)).toHaveValue(target.value);
    await expect(page.getByLabel("Campaign name", { exact: true })).toHaveValue("Unsaved parent draft");
    const created = fixture.store[target.entity].find(
      (row) => (target.entity === "domains" ? row.hostname : row.name) === target.value,
    )!;
    expect(created).toBeTruthy();

    await combo(page, target.field).click();
    await page.getByRole("button", { name: `Create ${target.title}`, exact: true }).click();
    await dialog.getByLabel(target.input, { exact: true }).fill("Cancelled relation");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(combo(page, target.field)).toHaveValue(target.value);
    expect(fixture.creates).toHaveLength(1);
    expect(fixture.saves).toEqual([]);
    await page.getByTestId("entity-form-submit").click();
    await expect.poll(() => fixture.saves.length).toBe(1);
    expect(fixture.saves[0].body).toMatchObject({
      name: "Unsaved parent draft",
      [target.key]: target.entity === "groups" ? target.value : created.id,
    });
    expect(fixture.unexpected).toEqual([]);
  });
}

test("#292/#318 Flow rows and independent pools remain readable and preserve weights and allocation constraints", async ({
  page,
}) => {
  const fixture = await relationFixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/flows/f1");
  await pick(page, "Campaign", "Campaign 300", /^Campaign 300\b/);
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await pick(page, "Offer", "Offer 300", /^Offer 300\b/);
  await pick(page, "Landing", "Landing 300", /^Landing 300\b/);
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByRole("button", { name: "Add rotation row", exact: true }).click();
  // ⚠️ 真实响应式缺陷（勿改断言放行）：#323 的验收要求是各视口下 Flow 目标控件 ≥160px 可读；
  // 整页编辑器（#1148 E3）在 768px 时侧栏仍展开，一行塞下 2 个关系选择 + 2 个 w-20 数字 + Remove，
  // EntityEditor.tsx 的 `md:basis-0 md:flex-1` 把 `Row 1 landing` 压到实测 74px（<160）。
  // 修复方向（web/，超出本次 e2e 写集）：窄容器下让 role 行按 basis-full 换行或折叠侧栏，而不是放松阈值。
  await expectTargetRowLayout(
    page,
    page.getByTestId("flow-rows-editor").locator(":scope > div").first(),
    ["Row 1 landing", "Row 1 offer"],
    ["Row 1 weight", "Row 1 position"],
    "Remove row 1",
    "flow-paired",
  );
  await pick(page, "Row 1 landing", "Landing 299", /^Landing 299\b/);
  await pick(page, "Row 1 offer", "Offer 299", /^Offer 299\b/);
  await page.getByLabel("Row 1 weight").fill("37");
  await page.getByLabel("Row 1 position").fill("5");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Flow saved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "← Back", exact: true }).click();
  await page.getByRole("link", { name: "Editable flow", exact: true }).click();
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(combo(page, "Row 1 landing")).toHaveValue("Landing 299");
  await expect(combo(page, "Row 1 offer")).toHaveValue("Offer 299");
  await expect(page.getByLabel("Row 1 weight")).toHaveValue("37");
  await expect(page.getByLabel("Row 1 position")).toHaveValue("5");
  expect(fixture.saves[0].body).toMatchObject({
    landing_offer_mode: "paired",
    rows: [{ landing_id: "l299", offer_id: "o299", weight: 37, position: 5 }],
  });

  await page.getByLabel("Landing and Offer allocation").selectOption("independent");
  await page.getByRole("button", { name: "Add Landing to pool" }).click();
  await page.getByRole("button", { name: "Add Offer to pool" }).click();
  await pick(page, "Landing pool 1 target", "Landing 298", /^Landing 298\b/);
  await pick(page, "Offer pool 1 target", "Offer 298", /^Offer 298\b/);
  await page.getByLabel("Offer pool 1 weight").fill("27");
  await page.getByLabel("Offer pool 1 position").fill("4");
  await expectTargetRowLayout(
    page,
    page.getByRole("group", { name: "Offer pool", exact: true }).locator(":scope > div").first(),
    ["Offer pool 1 target"],
    ["Offer pool 1 weight", "Offer pool 1 position"],
    "Remove Offer pool 1",
    "flow-offer-pool",
  );
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await expect(combo(page, "Offer")).toHaveCount(0);
  await expect(combo(page, "Landing")).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => fixture.saves.length).toBe(2);
  expect(fixture.saves[1].body).toMatchObject({
    landing_offer_mode: "independent",
    offer_id: null,
    landing_id: null,
    rows: [],
    landing_pool: [{ landing_id: "l298", weight: 100, position: 0 }],
    offer_pool: [{ offer_id: "o298", weight: 27, position: 4 }],
  });
  await expect(page.getByText("Flow saved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "← Back", exact: true }).click();
  await page.getByRole("link", { name: "Editable flow", exact: true }).click();
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(combo(page, "Landing pool 1 target")).toHaveValue("Landing 298");
  await expect(combo(page, "Offer pool 1 target")).toHaveValue("Offer 298");
  await expect(page.getByLabel("Offer pool 1 weight")).toHaveValue("27");
  await expect(page.getByLabel("Offer pool 1 position")).toHaveValue("4");
  await expect(page.getByLabel("Row 1 weight", { exact: true })).toHaveCount(0);
  expect(fixture.unexpected).toEqual([]);
  expect(
    fixture.lists
      .filter((request) => ["offers", "landings", "campaigns"].includes(request.entity))
      .every((request) => request.limit <= 50),
  ).toBe(true);
});

test("#292 nested Group creation traps focus, closes only the child and keeps the Offer draft", async ({ page }) => {
  const fixture = await relationFixture(page);
  await page.goto("/offers/o1");
  const editor = page.getByTestId("fullpage-entity-editor");
  await editor.getByLabel("Offer name", { exact: true }).fill("Unsaved Offer draft");
  await editor.getByRole("button", { name: "Settings", exact: true }).click();
  await combo(editor, "Group").click();
  await page.getByRole("button", { name: "Create Group", exact: true }).click(); // Combobox 下拉在 body 层（withinPortal），"Create Group" 不在编辑器子树内。
  const child = page.getByRole("dialog", { name: "Create Group", exact: true });
  await child.getByLabel("Name", { exact: true }).fill("Cancelled group");
  await child.getByLabel("Name", { exact: true }).press("Tab");
  await expect(child.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await child.getByRole("button", { name: "Cancel", exact: true }).press("Tab");
  await expect(child.getByRole("button", { name: "Create", exact: true })).toBeFocused();
  await child.getByRole("button", { name: "Create", exact: true }).press("Tab");
  await expect(child.getByRole("button", { name: "关闭", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(child).toHaveCount(0);
  await expect(editor).toBeVisible();
  await expect(page).toHaveURL(/\/offers\/o1$/);
  expect(fixture.creates).toEqual([]);
  expect(fixture.saves).toEqual([]);

  let release: (() => void) | undefined;
  await page.route(ENTITY_RE, async (route) => {
    if (route.request().method() !== "POST" || !new URL(route.request().url()).pathname.endsWith("/groups"))
      return route.fallback();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return route.fallback();
  });
  await combo(editor, "Group").click();
  await page.getByRole("button", { name: "Create Group", exact: true }).click(); // Combobox 下拉在 body 层（withinPortal），"Create Group" 不在编辑器子树内。
  await child.getByLabel("Name", { exact: true }).fill("Nested saved group");
  await child.getByRole("button", { name: "Create", exact: true }).click();
  try {
    await expect(child.getByRole("button", { name: "Creating…", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(child).toBeVisible();
  } finally {
    release?.();
  }
  await expect(child).toHaveCount(0);
  await expect(combo(editor, "Group")).toHaveValue("Nested saved group");
  await editor.getByRole("button", { name: "Main", exact: true }).click();
  await expect(editor.getByLabel("Offer name", { exact: true })).toHaveValue("Unsaved Offer draft");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => fixture.saves.length).toBe(1);
  expect(fixture.saves[0].body).toMatchObject({ name: "Unsaved Offer draft", group_name: "Nested saved group" });
  expect(fixture.unexpected).toEqual([]);
});

test("#292/#318 inline Flow keeps paired Landings scoped and narrow-screen target controls readable", async ({
  page,
}) => {
  const fixture = await relationFixture(page, {
    landings: [
      ...catalog("l", "Landing", { campaign_id: "c1", type: "local", state: "active" }),
      { id: "outside", name: "External landing", campaign_id: "c300", type: "local", state: "active" },
    ],
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/campaigns/c1");
  await page.getByRole("button", { name: "Create Flow", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create Flow", exact: true });
  await dialog.getByLabel("Flow name").fill("Inline relation flow");
  await expect(combo(dialog, "Offer")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Schema", exact: true }).click();
  await pick(dialog, "Offer", "Offer 300", /^Offer 300\b/, page);
  let list = await search(dialog, "Landing", "External landing", page);
  await expect(list.getByRole("option", { name: /^External landing\b/ })).toHaveCount(0);
  await combo(dialog, "Landing").fill("Landing 300");
  await list.getByRole("option", { name: /^Landing 300\b/ }).click();
  expect(
    fixture.lists.some(
      (request) =>
        request.entity === "landings" &&
        request.q === "Landing 300" &&
        request.campaignId === "c1" &&
        request.limit <= 50,
    ),
  ).toBe(true);
  await dialog.getByRole("button", { name: "Schema", exact: true }).click();
  await dialog.getByRole("button", { name: "Add rotation row", exact: true }).click();
  await expectTargetRowLayout(
    page,
    dialog.getByTestId("flow-rows-editor").locator(":scope > div").first(),
    ["Row 1 landing", "Row 1 offer"],
    ["Row 1 weight", "Row 1 position"],
    "Remove row 1",
    "inline-paired",
    [390],
  );
  list = await search(dialog, "Row 1 landing", "External landing", page);
  await expect(list.getByRole("option", { name: /^External landing\b/ })).toHaveCount(0);
  await combo(dialog, "Row 1 landing").press("Tab"); // Tab 收起下拉；Escape 会被 capture 级 dialog-layer 抢走并关闭弹窗。
  await dialog.getByLabel("Landing and Offer allocation").selectOption("independent");
  await dialog.getByRole("button", { name: "Add Landing to pool" }).click();
  await pick(dialog, "Landing pool 1 target", "External landing", /^External landing\b/, page);
  await expectTargetRowLayout(
    page,
    dialog.getByRole("group", { name: "Landing pool", exact: true }).locator(":scope > div").first(),
    ["Landing pool 1 target"],
    ["Landing pool 1 weight", "Landing pool 1 position"],
    "Remove Landing pool 1",
    "inline-landing-pool",
    [390],
  );
  await expect(dialog).toBeVisible();
  expect(
    fixture.lists.some(
      (request) =>
        request.entity === "landings" && request.q === "External landing" && !request.campaignId && request.limit <= 50,
    ),
  ).toBe(true);
  expect(fixture.unexpected).toEqual([]);
});

test("#292 Target Campaign searches active destinations while excluding its own and archived Campaigns", async ({
  page,
}) => {
  const fixture = await relationFixture(page, {
    campaigns: [
      { id: "c1", name: "Destination current", state: "active" },
      ...catalog("c", "Destination", { state: "active" }).map((row, index) => ({ ...row, id: String(index + 1) })),
      { id: "inactive", name: "Destination inactive", state: "inactive" },
      { id: "archived", name: "Destination archived", state: "active", archived_at: "2026-11-01" },
    ],
  });
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByRole("radio", { name: "Action", exact: true }).check();
  await page.getByLabel("Action type", { exact: true }).selectOption("send_to_campaign");
  const list = await search(page, "Target Campaign", "Destination");
  await expect(
    list.getByRole("option", { name: /Destination current|Destination inactive|Destination archived/ }),
  ).toHaveCount(0);
  await combo(page, "Target Campaign").fill("Destination 300");
  await list.getByRole("option", { name: /^Destination 300\b/ }).click();
  expect(
    fixture.lists.some(
      (request) =>
        request.entity === "campaigns" &&
        request.q === "Destination 300" &&
        request.state === "active" &&
        request.limit <= 50,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => fixture.saves.length).toBe(1);
  expect(fixture.saves[0].body).toMatchObject({ action_type: "send_to_campaign", action_payload: "300" });
});
