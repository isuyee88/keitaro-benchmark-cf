import { test, expect, type Page, type Route } from "@playwright/test";
import { readFileSync } from "node:fs";
import { mockCampaignClickApiMetadata, mockSettingsApi, pickRelation } from "./helpers";

test("related filter options paginate beyond 200 and preserve saved IDs", async ({ page }) => {
  await mockObjects(page, {
    sources: Array.from({ length: 201 }, (_, index) => ({ id: `source-${index}`, name: `Source ${index}` })),
  });
  await page.goto("/campaigns?source=old-source");
  const source = page.getByTestId("filter-source");
  await expect(source).toHaveValue("old-source");
  await page.getByTestId("filter-load-more-source").click();
  await expect(source.locator('option[value="source-200"]')).toHaveText("Source 200");
  await source.selectOption("source-200");
  await expect(page).toHaveURL(/source=source-200/);
});

// M6.3 对象线：列表模板（工具条/统计列/搜索/分页/Export）+ 编辑器弹层（tabs/800px）
// + Campaign 整页分栏与 Create Flow 弹层。数据全部为脱敏 fixture。

type Row = Record<string, unknown>;

const ENTITY_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)(\?[^/]*)?$/;
const ITEM_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)\/([^/?]+)$/;

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function mockObjects(page: Page, seed: Partial<Record<string, Row[]>>) {
  // Migrated lists default to Mantine; this suite keeps covering the ObjectList fallback.
  await page.addInitScript(() => {
    for (const name of ["campaigns", "offers", "landings", "sources", "networks", "groups", "domains", "domains"]) {
      localStorage.setItem(`${name}.ui`, "legacy");
    }
  });
  await mockCampaignClickApiMetadata(page);
  const store: Record<string, Row[]> = {
    campaigns: [],
    offers: [],
    flows: [],
    landings: [],
    sources: [],
    networks: [],
    domains: [],
    groups: [],
    ...Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, (v ?? []).map((r) => ({ ...r }))])),
  };

  await page.route("**/api/admin/auth/me**", (r) =>
    json(r, 200, { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
  );
  await mockSettingsApi(page);
  // Campaign header tracking link: unmocked it would hit the real preview, 401, and redirect to /login.
  await page.route("**/api/admin/tracking-links", (route) =>
    json(route, 200, {
      ok: true,
      url: "https://t.demo.example/c/1",
      token: null,
      campaignId: "1",
      offerId: "",
      issuedAt: new Date().toISOString(),
    }),
  );

  // #106-S1：flows 编辑页 tasksQ 探针——未 mock 会打真 preview 401 → /login 重定向拖垮既有用例。
  await page.route("**/api/admin/flows/*/monitoring-tasks**", async (route) => {
    if (route.request().method() === "GET") return json(route, 200, { ok: true, tasks: [] });
  });

  await page.route(ITEM_RE, async (route) => {
    const parts = new URL(route.request().url()).pathname.split("/");
    const name = parts[3];
    const id = decodeURIComponent(parts[4]);
    const rows = store[name] ?? [];
    const idx = rows.findIndex((r) => String(r.id) === id);
    if (idx < 0) return json(route, 404, { ok: false, status: 404, error: "not found" });
    const method = route.request().method();
    if (method === "DELETE") {
      // #105：对齐服务端语义——DELETE = 软归档（archived_at 置值），行保留。
      rows[idx] = { ...rows[idx], archived_at: new Date().toISOString() };
      return json(route, 200, { ok: true, archived: true });
    }
    if (method === "PUT") {
      rows[idx] = { ...rows[idx], ...((await route.request().postDataJSON()) as Row) };
      return json(route, 200, { ok: true, row: rows[idx] });
    }
    const row = name === "flows" ? { schema_rows: [], ...rows[idx] } : rows[idx];
    return json(route, 200, { ok: true, row });
  });

  await page.route(ENTITY_RE, async (route) => {
    const url = new URL(route.request().url());
    const name = url.pathname.split("/")[3];
    const rows = store[name] ?? (store[name] = []);
    if (route.request().method() === "POST") {
      const row = {
        id: name === "flows" ? String(rows.length + 1) : `${name}-${rows.length + 1}`,
        created_at: "",
        updated_at: "",
        ...((await route.request().postDataJSON()) as Row),
      };
      rows.push(row);
      return json(route, 201, { ok: true, row, ...(name === "flows" ? { monitoring_tasks: [] } : {}) });
    }
    // #24：桩按服务端语义处理 limit/offset/q/state/sort/order，返回过滤后总数。
    // 对齐 src/routes/admin.ts 契约：limit 1..1000，越界 400。
    const rawLimit = Number(url.searchParams.get("limit") ?? 100);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 1000) {
      return json(route, 400, { ok: false, status: 400, error: "bad ?limit=" });
    }
    const limit = rawLimit;
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0));
    const text = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const state = url.searchParams.get("state") ?? "";
    const group = url.searchParams.get("group") ?? "";
    const source = url.searchParams.get("source") ?? "";
    const network = url.searchParams.get("network") ?? "";
    const sort = url.searchParams.get("sort") ?? "created_at";
    const dir = url.searchParams.get("order") === "asc" ? 1 : -1;
    const searchKey = name === "domains" ? "hostname" : "name";
    const filtered = rows
      // #105：对齐服务端——归档行不出列表（archived_at IS NULL）。
      .filter((r) => !r.archived_at)
      .filter((r) =>
        text
          ? String(r[searchKey] ?? "")
              .toLowerCase()
              .includes(text)
          : true,
      )
      .filter((r) => (state ? String(r.state ?? r.status ?? "") === state : true))
      .filter((r) => (group ? String(r.group_name ?? "") === group : true))
      .filter((r) => (source ? String(r.default_source_id ?? "") === source : true))
      .filter((r) => (network ? String(r.network_id ?? "") === network : true))
      .slice()
      .sort((a, b) => {
        const av = a[sort] == null ? "" : String(a[sort]);
        const bv = b[sort] == null ? "" : String(b[sort]);
        return av === bv ? 0 : (av < bv ? -1 : 1) * dir;
      });
    // #486：Campaigns 列表带 include_flow_counts=1 时随行下发 flow_count（服务端投影语义：关联 + 镜像回退）。
    const pageRows = filtered.slice(offset, offset + limit);
    if (name === "campaigns" && url.searchParams.get("include_flow_counts") === "1") {
      const flowsStore = store.flows ?? [];
      for (const row of pageRows) {
        const id = String(row.id);
        row.flow_count = flowsStore.filter((flow) => {
          const associated = Array.isArray(flow.campaign_ids) ? (flow.campaign_ids as unknown[]) : [];
          return associated.length > 0 ? associated.includes(id) : String(flow.campaign_id ?? "") === id;
        }).length;
      }
    }
    return json(route, 200, {
      ok: true,
      limit,
      offset,
      total: filtered.length,
      rows: pageRows,
    });
  });

  // #23：批量分配 Group；后注册优先于 ITEM_RE（否则 bulk-group 会被当成 id）。
  await page.route(
    /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)\/bulk-group$/,
    async (route) => {
      const name = new URL(route.request().url()).pathname.split("/")[3];
      const body = (await route.request().postDataJSON()) as { ids?: string[]; group?: string | null };
      const rows = store[name] ?? [];
      let updated = 0;
      const failed: Array<{ id: string; reason: string }> = [];
      for (const id of [...new Set(body.ids ?? [])]) {
        const row = rows.find((r) => String(r.id) === id);
        if (!row) failed.push({ id, reason: "not found" });
        else {
          row.group_name = body.group ?? null;
          updated += 1;
        }
      }
      return json(route, 200, { ok: true, updated, failed });
    },
  );

  await page.route("**/api/admin/exports**", (route) =>
    route.request().method() === "POST"
      ? json(route, 200, {
          ok: true,
          row: { id: "exp-1", file_name: "export.csv", format: "csv", size_bytes: 1, created_at: "" },
        })
      : json(route, 200, { ok: true, limit: 100, rows: [] }),
  );

  await page.route("**/api/report/group**", (route) => {
    // #25：行级报表跳到 Create report，走同一分组查询端点。
    const dims = (new URL(route.request().url()).searchParams.get("dims") ?? "").split(",").filter(Boolean);
    return json(route, 200, {
      ok: true,
      dims,
      rows: [
        {
          values: ["c1"],
          clicks: 1234,
          uniques: 1000,
          conversions: 5,
          cost: 12.5,
          revenue: 50,
          profit: 37.5,
          cr: 0.00405,
          epc: 0.0405,
          roi: 3,
        },
      ],
    });
  });

  await page.route("**/api/report/networks**", (route) => json(route, 200, { ok: true, rows: [] }));
  await page.route("**/api/report/over**", (route) => {
    const dim = new URL(route.request().url()).searchParams.get("dim");
    const metric = (id: string) => ({
      [dim ?? "campaignId"]: id,
      clicks: id === "c1" ? 1234 : 10,
      uniques: id === "c1" ? 1000 : 9,
      cost: id === "c1" ? 12.5 : 1,
      conversions: id === "c1" ? 5 : 0,
      revenue: id === "c1" ? 50 : 0,
      profit: id === "c1" ? 37.5 : 0,
      cr: id === "c1" ? 0.00405 : 0,
      epc: id === "c1" ? 0.0405 : 0,
      roi: id === "c1" ? 3 : 0,
    });
    return json(route, 200, { ok: true, dim, since: "", rows: [metric("c1"), metric("c2")] });
  });

  return store;
}

const campaign = (i: number): Row => ({
  id: `c${i}`,
  name: `Campaign ${String(i).padStart(2, "0")}`,
  state: "active",
  default_offer_id: null,
  notes: null,
  created_at: "",
  updated_at: "",
});

test("#229 Campaign, Source, and Network metrics share precise custom time filters", async ({ page }) => {
  const requests: URL[] = [];
  await mockObjects(page, {
    campaigns: [campaign(1)],
    sources: [{ id: "s1", name: "Source", status: "active" }],
    networks: [{ id: "n1", name: "Network", status: "active" }],
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) requests.push(url);
  });

  for (const [path, endpoint] of [
    ["/campaigns", "/api/report/over"],
    ["/sources", "/api/report/over"],
    ["/networks", "/api/report/networks"],
  ]) {
    await page.goto(path);
    const previousRequests = requests.filter(
      (url) => url.pathname === endpoint && url.searchParams.get("until_iso") === "2026-11-09T02:30:00.000Z",
    ).length;
    await page.getByRole("button", { name: "时间范围" }).click();
    const dialog = page.getByRole("dialog", { name: "时间范围" });
    await dialog.getByLabel("Custom start time").fill("2026-11-09T09:30");
    await dialog.getByLabel("Custom end time").fill("2026-11-09T10:30");
    await dialog.getByRole("button", { name: "Apply custom range" }).click();
    await expect
      .poll(
        () =>
          requests.filter(
            (url) => url.pathname === endpoint && url.searchParams.get("until_iso") === "2026-11-09T02:30:00.000Z",
          ).length,
      )
      .toBeGreaterThan(previousRequests);
  }
});

test("#211 global Flow duplication reads complete schema and safe priority from detail", async ({ page }) => {
  const original = { id: "f-clone", name: "Flow", campaign_id: "c1", state: "inactive", is_default: 1 };
  const store = await mockObjects(page, { flows: [original] });
  const rows = [
    { landing_id: "l1", offer_id: "o1", weight: 70, position: 0 },
    { landing_id: null, offer_id: "o2", weight: 30, position: 1 },
  ];
  const name = "😀".repeat(100);
  await page.route("**/api/admin/flows/f-clone", (route) =>
    json(route, 200, {
      ok: true,
      row: { ...original, name, notes: "Fresh detail", schema_rows: rows },
    }),
  );
  await page.goto("/flows");
  await page.getByTestId("row-duplicate-f-clone").click();
  await expect.poll(() => store.flows.length).toBe(2);
  const clone = store.flows[1];
  expect(clone.rows).toEqual(rows);
  expect(clone.notes).toBe("Fresh detail");
  expect(clone.name).toBe(`${"😀".repeat(96)} (copy)`);
  expect(clone.is_default).toBe(0);
  expect(clone.schema_rows).toBeUndefined();
});

test("#211 failed global Flow detail read blocks duplicate creation", async ({ page }) => {
  const store = await mockObjects(page, {
    flows: [{ id: "f-failed", name: "Flow", campaign_id: "c1", state: "inactive" }],
  });
  await page.route("**/api/admin/flows/f-failed", (route) =>
    json(route, 500, { ok: false, error: "schema unavailable" }),
  );
  await page.goto("/flows");
  await page.getByTestId("row-duplicate-f-failed").click();
  await expect(page.getByTestId("duplicate-error")).toContainText("schema unavailable");
  expect(store.flows).toHaveLength(1);
});

test("#209 replacing an Offer domain refreshes its previously opened detail", async ({ page }) => {
  await mockObjects(page, {
    offers: [{ id: "cache-offer", name: "Cached offer", url: "https://old.example/path?q=1", status: "paused" }],
  });
  await page.goto("/offers/cache-offer");
  await expect(page.getByLabel("URL", { exact: true })).toHaveValue("https://old.example/path?q=1");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("checkbox", { name: "选择 cache-offer", exact: true }).check();
  await page.getByTestId("bulk-replace-domain-input").fill("new.example");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByTestId("bulk-replace-domain").click();
  await expect(page.getByTestId("replace-domain-result")).toContainText("Replaced domain in 1 offer");
  await page.getByRole("link", { name: "Cached offer", exact: true }).click();
  await expect(page.getByLabel("URL", { exact: true })).toHaveValue("https://new.example/path?q=1");
});

test("#209 filtering-list writes refresh a previously opened Campaign detail", async ({ page }) => {
  await mockObjects(page, {
    campaigns: [{ ...campaign(1), blacklist: JSON.stringify([{ type: "country", value: "CN" }]) }],
  });
  await page.goto("/campaigns/c1");
  await page.getByRole("button", { name: "Lists", exact: true }).click();
  await expect(page.getByLabel("Blacklist rule 1 value")).toHaveValue("CN");
  const sidebar = page.getByLabel("主导航");
  await sidebar.locator('a[href="/campaigns"]').click();
  await sidebar.getByTestId("app-nav-reports").click();
  await sidebar.getByTestId("app-nav-action-blacklist").click();
  const dialog = page.getByRole("dialog", { name: "Click filtering lists", exact: true });
  await dialog.getByLabel("Campaign", { exact: true }).selectOption("c1");
  await dialog.getByLabel("Blacklist rule 1 value").fill("DE");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("link", { name: "Campaign 01", exact: true }).click();
  await page.getByRole("button", { name: "Lists", exact: true }).click();
  await expect(page.getByLabel("Blacklist rule 1 value")).toHaveValue("DE");
});

test("#209 archived detail cannot be reopened as an editable cached record", async ({ page }) => {
  const store = await mockObjects(page, {
    offers: [{ id: "archive-cache", name: "Archive cache", url: "https://example.test", status: "paused" }],
  });
  let detailGets = 0;
  await page.route("**/api/admin/offers/archive-cache", (route) => {
    const row = store.offers[0];
    if (route.request().method() === "DELETE") {
      store.offers[0] = { ...row, archived_at: "2026-11-09T00:00:00Z" };
      return json(route, 200, { ok: true, archived: true });
    }
    detailGets += 1;
    return row.archived_at ? json(route, 404, { ok: false, error: "not found" }) : json(route, 200, { ok: true, row });
  });
  await page.route("**/api/admin/archive**", (route) => {
    if (route.request().method() === "POST") {
      store.offers[0] = { ...store.offers[0], archived_at: null, name: "Restored offer" };
      return json(route, 200, { ok: true, row: store.offers[0] });
    }
    const rows = store.offers.filter((row) => row.archived_at);
    return json(route, 200, { ok: true, entity: "offers", retentionDays: 60, counts: { offers: rows.length }, rows });
  });
  await page.goto("/offers/archive-cache");
  await expect(page.getByLabel("Offer name", { exact: true })).toHaveValue("Archive cache");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByTestId("object-list-offers")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("alert")).toContainText("not found");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  expect(detailGets).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  const sidebar = page.getByLabel("主导航");
  await sidebar.getByTestId("app-nav-maintenance").click();
  await sidebar.locator('a[href="/maintenance/archive"]').click();
  await page.getByTestId("archive-tab-offers").click();
  await page.getByTestId("archive-restore-archive-cache").click();
  await expect(page.getByTestId("archive-row-archive-cache")).toHaveCount(0);
  await sidebar.locator('a[href="/offers"]').click();
  await page.getByRole("link", { name: "Restored offer", exact: true }).click();
  await expect(page.getByLabel("Offer name", { exact: true })).toHaveValue("Restored offer");
});

test("#209 partial group assignment refreshes only successfully changed details", async ({ page }) => {
  const store = await mockObjects(page, {
    offers: ["saved", "failed"].map((id) => ({ id, name: id, url: "https://example.test", status: "paused" })),
    groups: [{ id: "vip", name: "VIP" }],
  });
  const gets: Record<string, number> = { saved: 0, failed: 0 };
  await page.route(/\/api\/admin\/offers\/(saved|failed)$/, (route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop()!;
    gets[id] += 1;
    return json(route, 200, { ok: true, row: store.offers.find((row) => row.id === id) });
  });
  await page.route("**/api/admin/offers/bulk-group", (route) => {
    store.offers = store.offers.map((row) => (row.id === "saved" ? { ...row, group_name: "VIP" } : row));
    return json(route, 200, { ok: true, updated: 1, failed: [{ id: "failed", reason: "request failed" }] });
  });
  await page.goto("/offers/saved");
  await expect(page.getByLabel("Offer name", { exact: true })).toHaveValue("saved");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("link", { name: "failed", exact: true }).click();
  await expect(page.getByLabel("Offer name", { exact: true })).toHaveValue("failed");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  for (const id of ["saved", "failed"]) await page.getByRole("checkbox", { name: `选择 ${id}`, exact: true }).check();
  await page.getByTestId("bulk-group-select").selectOption("VIP");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByTestId("bulk-assign").click();
  await expect(page.getByTestId("bulk-count")).toHaveText("1 selected");
  await page.getByRole("link", { name: "saved", exact: true }).click();
  await expect(page.getByLabel("Offer name", { exact: true })).toHaveValue("saved");
  await page.getByTestId("entity-modal").getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Group", { exact: true })).toHaveValue("VIP");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("link", { name: "failed", exact: true }).click();
  await expect(page.getByLabel("Offer name", { exact: true })).toHaveValue("failed");
  expect(gets.saved).toBeGreaterThanOrEqual(2);
  expect(gets.failed).toBe(1);
});

test("Campaigns 列表：统计列/Flows 数/搜索/分页/Export", async ({ page }) => {
  const store = await mockObjects(page, {
    campaigns: Array.from({ length: 30 }, (_, i) => campaign(i + 1)),
    flows: [
      { id: "f1", campaign_id: "c1", name: "Flow 1", offer_id: "o1", landing_id: null, is_default: 0 },
      { id: "f2", campaign_id: "c1", name: "Flow 2", offer_id: "o2", landing_id: null, is_default: 1 },
    ],
  });
  await page.goto("/campaigns");

  const table = page.getByTestId("entity-table");
  // #466：Flows/CR 转可选列，默认 10 数据列 → 复选框 + 10 + 行操作 = 12。
  await expect(table.locator("thead th")).toHaveCount(12);
  await expect(table.locator("thead")).toContainText("ROI（已确认）");
  // #46 起表内含 Σ 聚合尾行（Totals），行计数断言排除它。
  await expect(table.locator("tbody tr:not([data-testid=entity-totals])")).toHaveCount(25);
  await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 30");
  await expect(page.getByTestId("object-create")).toHaveText("新建");
  await expect(page.getByTestId("groups-link")).toBeVisible();

  const first = table.locator("tbody tr").first();
  await expect(first).toContainText("Campaign 01");
  await expect(first).toContainText("2"); // Flows
  await expect(first).toContainText("1,234");
  await expect(first).toContainText("$12.50");
  await expect(first).toContainText("300.00%");

  const search = page.getByTestId("object-list-campaigns").getByLabel("搜索");
  await search.fill("Campaign 30");
  await expect(table.locator("tbody tr:not([data-testid=entity-totals])")).toHaveCount(1);
  await expect(page.getByTestId("page-range")).toHaveText("1 - 1 of 1");

  await search.fill("");
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26 - 30 of 30");

  // #24：表头排序走服务端（sort/order 进请求），排序后回到第 1 页。
  await table.locator("button[data-sort-key='name']").click();
  await expect(table.locator("th[aria-sort='ascending']")).toContainText("名称");
  await expect(table.locator("tbody tr").first()).toContainText("Campaign 01");
  await table.locator("button[data-sort-key='name']").click();
  await expect(table.locator("th[aria-sort='descending']")).toContainText("名称");
  await expect(table.locator("tbody tr").first()).toContainText("Campaign 30");
  await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 30");

  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("export").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("campaigns-24h.csv");
  expect(store.campaigns).toHaveLength(30);
  await expect(page.getByTestId("column-picker")).toBeVisible();
});

test("#486 legacy Campaigns 列表：Flows 列隐藏时零投影/目录读取，显示后按页面投影计数", async ({ page }) => {
  const store = await mockObjects(page, {
    campaigns: [campaign(1), campaign(2)],
    flows: [
      { id: "f1", campaign_id: "c1", campaign_ids: ["c1"], name: "Flow 1" },
      { id: "f2", campaign_id: "c1", campaign_ids: ["c1", "c2"], name: "Flow 2" },
    ],
  });
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  const flowsReads: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/admin/flows") flowsReads.push(request.url());
  });
  await page.goto("/campaigns");
  await expect(page.getByTestId("entity-table")).toBeVisible();
  // 列隐藏：零目录读取（不再有 /api/admin/flows）。
  expect(flowsReads).toEqual([]);
  // 显示 Flows 列 → 列表请求带 include_flow_counts=1 → c1=2（共享 f2 各计一）、c2=1。
  await page.getByTestId("column-picker").click();
  await page.getByRole("checkbox", { name: "Flows", exact: true }).check();
  await page.getByTestId("column-picker").click();
  await expect(page.getByTestId("flows-c1")).toHaveText("2");
  await expect(page.getByTestId("flows-c2")).toHaveText("1");
  expect(flowsReads).toEqual([]);
  expect(store.campaigns).toHaveLength(2);
  // #486 返工：列可见时全量 CSV 的分页请求携带投影，导出保留真实计数（不导成假 0）。
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export").click()]);
  const content = readFileSync((await download.path())!, "utf8");
  const lines = content.split("\r\n");
  const header = lines[0].split(",").map((cell) => cell.replaceAll('"', ""));
  const flowsIndex = header.indexOf("Flows");
  expect(flowsIndex).toBeGreaterThanOrEqual(0);
  const rowC1 = lines.find((line) => line.startsWith("c1,"));
  expect(rowC1).toBeTruthy();
  expect((rowC1 ?? "").split(",")[flowsIndex]).toBe("2"); // Flows 列保留真实计数 2
  expect(flowsReads).toEqual([]);
});

test("#538 legacy interrupted assignment blocks re-dispatch until read-only reconciliation", async ({ page }) => {
  await mockObjects(page, {
    campaigns: Array.from({ length: 201 }, (_, i) => ({ ...campaign(i + 1), id: String(i + 1), group_name: null })),
    groups: [{ id: "g-a", name: "Group A", notes: "" }],
  });
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  const writes: Array<{ ids: string[]; group: string | null }> = [];
  // 对账只读：unknown 项（201）详情 404 → 归入 missing 并继续；其余返回实际归属。
  await page.route(/\/api\/admin\/campaigns\/\d+$/, (route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    if (id === "201") return json(route, 404, { ok: false, status: 404, error: "not found" });
    return json(route, 200, { ok: true, row: { id, name: `Campaign ${id}`, group_name: "Group A" } });
  });
  // 后注册优先：第一片 1 个已知失败；第二片传输中断（结果未知）。
  await page.route("**/api/admin/campaigns/bulk-group", (route) => {
    const body = (route.request().postDataJSON() ?? {}) as { ids?: string[]; group?: string | null };
    const ids = body.ids ?? [];
    writes.push({ ids, group: body.group ?? null });
    if (writes.length === 2) return json(route, 502, { ok: false, error: "synthetic interruption" });
    const failed = ids.length ? [{ id: ids[0], reason: "update failed" }] : [];
    return json(route, 200, { ok: true, updated: ids.length - failed.length, failed });
  });
  await page.goto("/campaigns");
  await page.getByRole("checkbox", { name: "选择 1", exact: true }).check();
  await page.getByTestId("bulk-select-all").click();
  await expect(page.getByTestId("bulk-count")).toHaveText("201 selected");
  await page.getByTestId("bulk-group-select").selectOption("Group A");
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByTestId("bulk-assign").click();
  await expect(page.getByTestId("bulk-unknown")).toContainText("1 results unknown");
  await expect(page.getByTestId("bulk-failed-details")).toContainText("1 (update failed)");
  expect(writes.map((call) => call.ids.length)).toEqual([200, 1]);
  // unknown 未对账：Assign 必须禁用（禁止对账前重发），且不再产生新 PATCH。
  await expect(page.getByTestId("bulk-assign")).toBeDisabled();
  await page.getByTestId("bulk-reconcile").click();
  // 404 落为 missing 并继续（不抛错）：0 已在原组、0 待处理、1 missing。
  await expect(page.getByTestId("bulk-reconciled")).toContainText("1 missing");
  // missing（详情已确认不存在）不并入重试：仅保留最初那条已知失败。
  await expect(page.getByTestId("bulk-count")).toHaveText("1 selected");
  await expect(page.getByTestId("bulk-assign")).toBeEnabled();
  expect(writes.length).toBe(2);
});

test("#538 legacy: clearing the selection during an in-flight PATCH still registers unknown (no re-dispatch)", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  await mockObjects(page, {
    campaigns: [campaign(1), campaign(2)],
    groups: [{ id: "g-vip", name: "VIP", notes: "" }],
  });
  const writes: string[][] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let firstSeen!: () => void;
  const sawFirst = new Promise<void>((resolve) => (firstSeen = resolve));
  await page.route("**/api/admin/campaigns/bulk-group", async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as { ids?: string[] };
    writes.push(body.ids ?? []);
    if (writes.length === 1) {
      firstSeen();
      await gate;
      return json(route, 502, { ok: false, error: "synthetic interruption" });
    }
    return json(route, 200, { ok: true, updated: (body.ids ?? []).length, failed: [] });
  });
  await page.goto("/campaigns");
  await page.getByRole("checkbox", { name: "选择 c1", exact: true }).check();
  await page.getByRole("checkbox", { name: "选择 c2", exact: true }).check();
  await page.getByTestId("bulk-group-select").selectOption("VIP");
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByTestId("bulk-assign").click();
  await sawFirst; // 第一分片 PATCH 已在飞
  await page.getByTestId("bulk-clear").click(); // PATCH 期间清空选择（epoch 变化）
  release(); // 502 回执
  // 未知写入账本独立于选择代次：pending 提示出现；重选同 ID 后 Assign 仍禁用且无第二次 PATCH。
  await expect(page.getByTestId("bulk-unknown-pending")).toBeVisible();
  await page.getByRole("checkbox", { name: "选择 c1", exact: true }).check();
  await expect(page.getByTestId("bulk-assign")).toBeDisabled();
  // 分组下拉同样被未对账账本锁住（排除“仅因目标组为空而禁用”的歧义）。
  await expect(page.getByTestId("bulk-group-select")).toBeDisabled();
  await expect.poll(() => writes.length).toBe(1);
});

test("#438 selects a signed destination and copies the generated channel URL", async ({ page }) => {
  await mockObjects(page, {
    campaigns: [{ ...campaign(1), id: "1", state: "active", default_offer_id: "o1" }],
    offers: [{ id: "o1", name: "Offer A", url: "https://a.example", status: "active" }],
  });
  const requests: unknown[] = [];
  await page.route("**/api/admin/tracking-links", (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const token = body.offerId === "o1" ? "fixture-signed" : null;
    return json(route, 200, {
      ok: true,
      url: "https://t.demo.example/c/" + (token ?? "1"),
      token,
      campaignId: "1",
      offerId: "o1",
      issuedAt: new Date().toISOString(),
    });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => sessionStorage.setItem("copied-link", value) },
    });
  });
  await page.goto("/campaigns/1");
  await page.getByRole("button", { name: "Tracking", exact: true }).click();
  const builder = page.getByTestId("outbound-tracking-builder");
  const link = builder.getByTestId("outbound-tracking-url");
  await builder.getByTestId("outbound-signed-mode").click();
  await builder.getByRole("combobox", { name: "Fallback offer", exact: true }).selectOption("o1");
  await builder.getByTestId("outbound-tracking-sign").click();
  const expected = "https://t.demo.example/c/fixture-signed";
  await expect(link).toHaveValue(expected);
  await builder.getByTestId("outbound-tracking-copy").click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("copied-link"))).toBe(expected);
  expect(requests).toEqual([{ campaignId: "1" }, { campaignId: "1", offerId: "o1" }]);
});

test("header tracking link appends the traffic source's macros and copies in one click", async ({ page }) => {
  await mockObjects(page, {
    campaigns: [{ ...campaign(1), id: "1", state: "active", default_offer_id: "o1", default_source_id: "s1" }],
    offers: [{ id: "o1", name: "Offer A", url: "https://a.example", status: "active" }],
    sources: [
      {
        id: "s1",
        name: "PropellerAds",
        status: "active",
        api_config: JSON.stringify([
          { name: "sub_id_1", value: "{zoneid}" },
          { name: "external_id", value: "{clickid}" },
          { name: "sub_id_12", value: "{removed}" },
        ]),
      },
    ],
  });
  await page.route("**/api/admin/tracking-links", (route) =>
    json(route, 200, {
      ok: true,
      url: "https://t.demo.example/c/1",
      token: null,
      campaignId: "1",
      offerId: "o1",
      issuedAt: new Date().toISOString(),
    }),
  );
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => sessionStorage.setItem("copied-link", value) },
    });
  });
  await page.goto("/campaigns/1");
  const expected = "https://t.demo.example/c/1?sub_id_1={zoneid}&external_id={clickid}";
  await expect(page.getByTestId("campaign-tracking-link-url")).toHaveText(expected);
  await page.getByTestId("campaign-tracking-link-copy").click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("copied-link"))).toBe(expected);
});

test("Campaign 编辑器：5 tabs + 右栏 Flows + Create Flow 弹层", async ({ page }) => {
  const store = await mockObjects(page, {
    campaigns: [{ ...campaign(1), id: "1", default_offer_id: "o1" }],
    offers: [{ id: "o1", name: "Offer A", url: "https://a.example", campaign_id: "1", status: "active" }],
    landings: [{ id: "l1", name: "Landing A", campaign_id: "1", state: "active" }],
    flows: [],
  });
  const trackingRequests: unknown[] = [];
  await page.route("**/api/admin/tracking-links", (route) => {
    trackingRequests.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        url: "https://t.demo.example/c/1",
        token: null,
        campaignId: "1",
        offerId: "o1",
        issuedAt: "2026-11-06T00:00:00.000Z",
      }),
    });
  });
  await page.goto("/campaigns/1");

  await expect(page.getByTestId("campaign-editor")).toBeVisible();
  for (const tab of ["General", "Tracking", "Parameters", "S2S postbacks", "Notes"]) {
    await expect(page.getByRole("button", { name: tab, exact: true })).toBeVisible();
  }
  await expect(page.getByText("There are no flows yet.")).toBeVisible();

  await page.getByRole("button", { name: "Create Flow", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create Flow" });
  await expect(dialog).toBeVisible();
  for (const tab of ["Main", "Schema", "Filters", "Monitoring", "Notes"]) {
    await expect(dialog.getByRole("button", { name: tab, exact: true })).toBeVisible();
  }
  await dialog.getByLabel("Flow name").fill("Flow 1");
  await expect(dialog.getByLabel("Offer", { exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel("Landing", { exact: true })).toHaveCount(0);
  await dialog.getByTestId("new-flow-type-forced").click();
  await dialog.getByRole("button", { name: "Schema", exact: true }).click();
  // All targets belong to the selected Schema mode.
  const offerSelect = dialog.getByTestId("new-flow-offer-select");
  await expect(offerSelect).toBeVisible();
  await pickRelation(dialog, "Offer", "Offer A");
  await pickRelation(dialog, "Landing", "Landing A");
  await dialog.getByText("Advanced legacy delivery", { exact: true }).click();
  await dialog.getByLabel("Legacy delivery").selectOption("preload");
  await dialog.getByLabel("Add rotation row").click();
  await pickRelation(dialog, "Row 1 landing", "Landing A");
  await pickRelation(dialog, "Row 1 offer", "Offer A");

  await dialog.getByRole("button", { name: "Monitoring", exact: true }).click();
  await dialog.getByRole("checkbox", { name: "Monitoring", exact: true }).check();

  await dialog.getByRole("button", { name: "Filters", exact: true }).click();
  await dialog.getByTestId("flow-filters-add").click();
  await dialog.getByLabel("Filter type 1").selectOption("country");
  await dialog.getByLabel("Filter values 1").fill("US, CA");

  await dialog.getByRole("button", { name: "Notes", exact: true }).click();
  await dialog.getByLabel("Notes").fill("flow note");
  await dialog.getByRole("button", { name: "Apply" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("campaign-flows")).toContainText("Flow 1");
  await expect(page.getByTestId("campaign-flows")).toContainText("Forced");
  expect(store.flows[0]).toMatchObject({
    schema_type: "preload",
    notes: "flow note",
    monitoring: 1,
    rows: [{ landing_id: "l1", offer_id: "o1", weight: 100, position: 0 }],
  });

  expect(JSON.parse(String(store.flows[0].filters))).toMatchObject({
    version: 2,
    mode: "AND",
    rows: [{ type: "country", values: ["US", "CA"], mode: "IS" }],
  });

  await page.getByRole("button", { name: "Tracking", exact: true }).click();
  await expect(page.getByTestId("tracking-link-button")).toBeVisible();
  await expect(page.getByTestId("campaign-fallback-help")).toContainText("仅作兜底");

  // The reusable Campaign entry does not freeze its current default Offer into the request.
  await page.getByTestId("tracking-link-button").click();
  await expect(page.getByTestId("tracking-link-url")).toHaveValue("https://t.demo.example/c/1");
  expect(trackingRequests.length).toBeGreaterThanOrEqual(1);
  expect(trackingRequests.every((request) => JSON.stringify(request) === JSON.stringify({ campaignId: "1" }))).toBe(
    true,
  );
  await expect(page.getByTestId("tracking-link-panel")).toContainText("已保存的 Campaign / Flow 配置");
  await expect(page.getByTestId("tracking-link-panel")).toContainText("无需手动填写");

  // #71：Tracking method 切换（JS link / landing code），aria-pressed 反映选中态。
  const jsBtn = page.getByTestId("tracking-method-js");
  const codeBtn = page.getByTestId("tracking-method-code");
  await expect(jsBtn).toBeVisible();
  await expect(codeBtn).toBeVisible();
  await expect(jsBtn).toHaveAttribute("aria-pressed", "true");
  await codeBtn.click();
  await expect(codeBtn).toHaveAttribute("aria-pressed", "true");
  await expect(jsBtn).toHaveAttribute("aria-pressed", "false");
  await jsBtn.click();
  await expect(jsBtn).toHaveAttribute("aria-pressed", "true");

  // Outbound credentials are generated per click, never derived from the public entry path.
  const urlQuery = page.getByTestId("tracking-url-query");
  await expect(urlQuery).toBeVisible();
  await expect(urlQuery).toContainText("subid=%7BclickToken%7D");
  await expect(urlQuery).not.toContainText("token=");
  await expect(urlQuery).not.toContainText("se_referrer=");
  await page.getByLabel("传递 se_referrer").check();
  await expect(urlQuery).toContainText("se_referrer=%7Breferrer%7D");
  await page.getByLabel("用 <title> 作关键词").check();
  await expect(urlQuery).toContainText("keyword=%7Bkeyword%7D");
  await page.getByLabel("透传查询参数").check();
  await expect(urlQuery).not.toContainText("q_params=");
  await expect(page.getByTestId("tracking-query-forwarding")).toContainText("透传允许的实际入站参数");
  await expect(page.getByTestId("tracking-copy-button")).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => sessionStorage.setItem("tracking-copied", value) },
    });
  });
  await page.getByTestId("tracking-copy-button").click();
  await expect(page.getByTestId("tracking-copy-button")).toHaveText("已复制");
  expect(await page.evaluate(() => sessionStorage.getItem("tracking-copied"))).toBe("https://t.demo.example/c/1");

  // #71：三开关 Save 后回读一致（PUT 合并进 mock store，重新挂载后 checked 反映存储值）。
  await page.getByTestId("entity-form-submit").click();
  await page.goto("/campaigns/1");
  await page.getByRole("button", { name: "Tracking", exact: true }).click();
  await expect(page.getByLabel("传递 se_referrer")).toBeChecked();
  await expect(page.getByLabel("用 <title> 作关键词")).toBeChecked();
  await expect(page.getByLabel("透传查询参数")).toBeChecked();
});

for (const name of ["campaigns", "offers", "domains"] as const) {
  test(`#195 ${name} detail failure blocks shared editor writes`, async ({ page }) => {
    await mockObjects(page, {});
    const writes: string[] = [];
    await page.route(new RegExp(`/api/admin/${name}/protected$`), (route) => {
      if (route.request().method() !== "GET") writes.push(route.request().method());
      return json(route, 500, { ok: false, error: "detail unavailable" });
    });
    await page.goto(`/${name}/protected`);
    await expect(page.getByRole("alert")).toContainText("detail unavailable");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await expect(page.getByTestId("entity-form")).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

test("#195 failed Flow detail blocks editor saves and cloning", async ({ page }) => {
  await mockObjects(page, {
    campaigns: [campaign(1)],
    flows: [{ id: "f1", name: "Protected Flow", campaign_id: "c1", state: "active" }],
  });
  let failed = true;
  const writes: string[] = [];
  await page.route(/\/api\/admin\/flows\/f1$/, async (route) => {
    if (route.request().method() !== "GET") {
      writes.push(route.request().method());
      return route.fallback();
    }
    if (failed) return json(route, 500, { ok: false, error: "schema read failed" });
    return json(route, 200, {
      ok: true,
      row: { id: "f1", name: "Protected Flow", campaign_id: "c1", state: "active", schema_rows: [] },
    });
  });
  await page.route(/\/api\/admin\/flows(?:\?.*)?$/, (route) => {
    if (route.request().method() === "POST") writes.push("POST");
    return route.fallback();
  });
  await page.goto("/flows/f1");
  await expect(page.getByRole("alert")).toContainText("schema read failed");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await expect(page.getByTestId("entity-form")).toHaveCount(0);
  expect(writes).toEqual([]);
  failed = false;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByLabel("Flow name")).toHaveValue("Protected Flow");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  failed = true;
  await page.goto("/campaigns/c1");
  await page.getByTestId("campaign-flow-clone-f1").click();
  await expect(page.getByRole("alert")).toContainText("schema read failed");
  expect(writes).toEqual([]);
});

test("#105/#161 Campaign Flows 面板：运营列 + 行级 Edit/Clone/Archive 与 Unicode 名称截断", async ({ page }) => {
  const longFlowName = `${"a".repeat(192)}😀`;
  await mockObjects(page, {
    campaigns: [campaign(1)],
    offers: [{ id: "o1", name: "Offer A", url: "https://a.example", campaign_id: "c1" }],
    landings: [],
    flows: [
      {
        id: "f1",
        name: longFlowName,
        campaign_id: "c1",
        offer_id: "o1",
        is_default: 0,
        weight: 60,
        position: 1,
        state: "active",
      },
      {
        id: "f2",
        name: "Flow Paused",
        campaign_id: "c1",
        offer_id: "o1",
        is_default: 1,
        weight: 40,
        position: 2,
        state: "inactive",
      },
    ],
  });
  // #105：运营列数据源——AE 按 flowId 聚合（Clicks/UC/Bots）。
  await page.route("**/api/report/group**", (r) =>
    json(r, 200, {
      ok: true,
      dims: ["flowId"],
      rows: [
        { values: ["f1"], clicks: 123, uniques: 100, bots: 23, cost: 0 },
        { values: ["f2"], clicks: 7, uniques: 5, bots: 2, cost: 0 },
      ],
      has_more: false,
    }),
  );

  // 克隆路径取证层（叠在 mockObjects 之上，fallback 回落）：
  // ① f1 详情注入 schema_rows（验证 Clone 读取单条并随行携带 rows）；
  // ② 捕获 POST /flows 请求体（验证 rows 携带 + is_default 归零 + 名称截断后缀）。
  const detailRe = /^https?:\/\/[^/]+\/api\/admin\/flows\/f1(\?.*)?$/;
  const detailHandler = (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return json(route, 200, {
      ok: true,
      row: {
        id: "f1",
        name: longFlowName,
        campaign_id: "c1",
        offer_id: "o1",
        is_default: 0,
        state: "active",
        schema_rows: [{ landing_id: null, offer_id: "o1", weight: 60, position: 0 }],
      },
    });
  };
  await page.route(detailRe, detailHandler);
  const cloneBodies: Array<Record<string, unknown>> = [];
  const postRe = /^https?:\/\/[^/]+\/api\/admin\/flows(\?.*)?$/;
  const postHandler = async (route: Route) => {
    if (route.request().method() === "POST") {
      cloneBodies.push((await route.request().postDataJSON()) as Record<string, unknown>);
    }
    return route.fallback();
  };
  await page.route(postRe, postHandler);

  await page.goto("/campaigns/c1");

  const table = page.getByTestId("campaign-flows");
  await expect(table).toBeVisible();
  // 运营列：Weight/Position/Status。
  await expect(table).toContainText("Weight");
  await expect(table).toContainText("Position");
  await expect(table).toContainText("Status");
  await expect(page.getByTestId("campaign-flow-status-f2")).toContainText("Inactive");
  await expect(page.getByTestId("campaign-flow-status-f1")).toContainText("Active");
  // Clicks/UC/Bots 来自 AE 聚合。
  await expect(page.getByTestId("campaign-flow-clicks-f1")).toHaveText("123");
  await expect(page.getByTestId("campaign-flow-uniques-f1")).toHaveText("100");
  await expect(page.getByTestId("campaign-flow-bots-f1")).toHaveText("23");
  await expect(page.getByTestId("campaign-flow-clicks-f2")).toHaveText("7");
  await expect(page.getByTestId("campaign-flow-bots-f2")).toHaveText("2");

  // Clone f1（带 rotation 行）：请求体随行携带 rows + is_default 归零 + (copy) 后缀。
  const cloneThroughPanel = async (id: string) => {
    const created = page.waitForResponse(
      (response) => postRe.test(response.url()) && response.request().method() === "POST",
    );
    await page.getByTestId(`campaign-flow-clone-${id}`).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const { row } = (await response.json()) as { row: { id: string; state: string } };
    expect(row.id).not.toBe(id);
    expect(row.state).toBe("inactive");
    const copy = page.getByTestId(`campaign-flow-row-${row.id}`);
    await expect(copy).toBeVisible();
    return copy;
  };
  await cloneThroughPanel("f1");
  expect(cloneBodies).toHaveLength(1);
  expect(cloneBodies[0].name).toBe(`${"a".repeat(192)} (copy)`);
  expect(cloneBodies[0].name).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  expect(cloneBodies[0].is_default).toBe(0);
  expect(cloneBodies[0].rows).toHaveLength(1);

  // Clone f2（Default）：副本在面板降级为 Regular（不继承 Default/Forced，防抢流量）。
  const defaultCopy = await cloneThroughPanel("f2");
  expect(cloneBodies[1].is_default).toBe(0);
  await expect(defaultCopy.getByRole("combobox", { name: /Flow type for/ })).toHaveValue("0");

  // 取证层退出，后续 PUT/GET 走 mockObjects 原桩。
  await page.unroute(detailRe, detailHandler);
  await page.unroute(postRe, postHandler);

  // Shared editor stays inside its Campaign and refreshes the panel after saving.
  await page.getByTestId("campaign-flow-edit-f1").click();
  await expect(page).toHaveURL(/\/campaigns\/c1\?flow=f1$/);
  const flowEditor = page.getByRole("dialog", { name: "Flow #f1", exact: true });
  await expect(flowEditor.getByTestId("entity-form")).toBeVisible();
  await flowEditor.getByLabel("Flow name").fill("Flow Renamed");
  page.once("dialog", (dialog) => void dialog.accept());
  await flowEditor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/campaigns\/c1$/);
  await expect(table).toContainText("Flow Renamed");

  // Archive：确认后行从面板与 /flows 列表消失，但详情仍可读（软删除，验收第 1 条后半）。
  page.on("dialog", (d) => d.accept());
  await expect(page.getByTestId("campaign-flow-row-f1")).toBeVisible();
  await page.getByTestId("campaign-flow-archive-f1").click();
  await expect(page.getByTestId("campaign-flow-row-f1")).toHaveCount(0);
  await page.goto("/flows");
  await expect(page.getByTestId("entity-table")).not.toContainText("Flow Renamed");
  await expect(page.getByTestId("entity-table")).toContainText("Flow Paused (copy)");
  await page.goto("/flows/f1");
  await expect(page.getByLabel("Flow name")).toHaveValue("Flow Renamed");
});

test("B3 archiving a Flow still used by Campaigns names the referencing Campaigns", async ({ page }) => {
  await mockObjects(page, {
    campaigns: [campaign(1)],
    flows: [{ id: "f1", name: "Shared Flow", campaign_id: "c1", campaign_ids: ["c1", "c2"], is_default: 0 }],
  });
  // 服务端归档保护（B2a）：Flow 仍被 Campaign 关联 → 409 + referencedBy，行不得消失。
  await page.route(/\/api\/admin\/flows\/f1$/, (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    return json(route, 409, {
      ok: false,
      status: 409,
      error: "Flow is referenced by Campaigns; detach it before archiving",
      referencedBy: ["c1", "c2"],
    });
  });

  await page.goto("/campaigns/c1");
  page.on("dialog", (d) => d.accept());
  await expect(page.getByTestId("campaign-flow-row-f1")).toBeVisible();
  await page.getByTestId("campaign-flow-archive-f1").click();

  const error = page.getByTestId("flow-action-error");
  await expect(error).toBeVisible();
  // 只报「失败」不够：必须点名引用方并给出下一步。
  await expect(error).toContainText("Used by Campaigns: c1, c2");
  await expect(error).toContainText("Detach");
  // 归档失败不得乐观删行。
  await expect(page.getByTestId("campaign-flow-row-f1")).toBeVisible();
});

test("Offer 弹层：800px + tabs + Settings 字段；状态过滤生效", async ({ page }) => {
  await mockObjects(page, {
    offers: [
      {
        id: "o1",
        name: "Offer A",
        url: "https://a.example",
        currency: "USD",
        payout: 2,
        status: "active",
        notes: null,
      },
      {
        id: "o2",
        name: "Offer B",
        url: "https://b.example",
        currency: "USD",
        payout: 3,
        status: "paused",
        notes: null,
      },
    ],
  });
  await page.goto("/offers");

  const table = page.getByTestId("entity-table");
  // #464：新增 Group/Country/Aff. Network，Capacity 转可选 → 12 数据列 + 复选框 + 行操作 = 14。
  await expect(table.locator("thead th")).toHaveCount(14);
  // #464：Capacity 现为可选列，默认不展示；仍须存在于列配置中。
  await expect(table.locator("thead th[data-col-key='capacity']")).toHaveCount(0);
  await page.getByTestId("filter-state").selectOption("paused");
  await expect(page.getByTestId("entity-table").locator("tbody tr:not([data-testid=entity-totals])")).toHaveCount(1);
  await expect(page.getByTestId("entity-table")).toContainText("Offer B");

  await page.getByTestId("object-create").click();
  const dialog = page.getByRole("dialog", { name: "Create Offer" });
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(Math.round(box?.width ?? 0)).toBe(800);
  for (const tab of ["Main", "Settings", "Values", "Notes"]) {
    await expect(dialog.getByRole("button", { name: tab, exact: true })).toBeVisible();
  }
  await dialog.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(dialog.getByLabel("Group")).toBeVisible();
  await expect(dialog.getByLabel("Affiliate network ID")).toBeVisible();
  // 默认 offer_type=local 时不展示 Redirect type；切到 redirect 后才出现。
  await expect(dialog.getByLabel("Redirect type")).toHaveCount(0);
  await dialog.getByLabel("Offer type").selectOption("redirect");
  await expect(dialog.getByLabel("Redirect type")).toBeVisible();
  await dialog.getByRole("button", { name: "Main", exact: true }).click();
  await expect(dialog.getByLabel("Offer name")).toBeVisible();
});

test("Domains 列表：域名链接、诊断列与区间；Sources 过滤启用（#39/#436）", async ({ page }) => {
  await mockObjects(page, {
    domains: [
      { id: "d1", hostname: "demo.example.com", campaign_id: null, is_primary: 1, status: "paused" },
      { id: "d2", hostname: "active.example.com", campaign_id: null, is_primary: 0, status: "active" },
    ],
    sources: [
      { id: "s1", name: "Source A", type: "manual", state: "paused", api_config: null },
      { id: "s2", name: "Source B", type: "manual", state: "active", api_config: null },
    ],
  });

  await page.goto("/domains");
  await expect(page.getByTestId("object-create")).toHaveText("添加");
  const domains = page.getByTestId("entity-table");
  const header = (key: string) => domains.locator(`thead th[data-col-key="${key}"]`);
  // #460：默认列收敛，index/is_ssl/error_status/next_check_at 转为可选列。
  for (const key of ["check_status", "registrar", "dns_provider"]) {
    await expect(header(key)).toBeVisible();
  }
  for (const key of ["index", "is_ssl", "error_status", "next_check_at"]) {
    await expect(header(key)).toHaveCount(0);
  }
  await expect(header("dns_nameservers")).toHaveCount(0);
  await page.getByTestId("column-picker").click();
  await page.getByTestId("col-toggle-dns_nameservers").check();
  await expect(header("dns_nameservers")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: "demo.example.com" })).toHaveAttribute("href", "/domains/d1");
  await expect(page.getByTestId("page-range")).toHaveText("1 - 2 of 2");

  const filterPaused = async (entity: string, testId: string) => {
    const filtered = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === `/api/admin/${entity}` && url.searchParams.get("state") === "paused";
    });
    await page.getByTestId(testId).selectOption("paused");
    expect((await filtered).ok()).toBe(true);
    await expect(page.getByTestId("page-range")).toHaveText("1 - 1 of 1");
  };
  await filterPaused("domains", "filter-state");
  await expect(domains).toContainText("demo.example.com");
  await expect(domains).not.toContainText("active.example.com");

  await page.goto("/sources");
  const sources = page.getByTestId("entity-table");
  await expect(sources).toContainText("Source B");
  await filterPaused("sources", "filter-state");
  await expect(sources).toContainText("Source A");
  await expect(sources).not.toContainText("Source B");
});

test("Campaign Lists：结构化编辑黑/白名单、前端校验、保存提交（F7 #9）", async ({ page }) => {
  const store = await mockObjects(page, {
    campaigns: [
      {
        ...campaign(1),
        list_mode: "blacklist",
        blacklist: null,
        whitelist: null,
        block_redirect: null,
      },
    ],
    flows: [],
  });
  await page.goto("/campaigns/c1");
  await page.getByRole("button", { name: "Lists", exact: true }).click();
  await expect(page.getByTestId("campaign-lists")).toBeVisible();
  await expect(page.getByText("No rules.")).toHaveCount(2);

  // 非法 IP：错误可见且保存被禁用
  await page.getByTestId("blacklist-add").click();
  await page.getByLabel("Blacklist rule 1 value").fill("not-an-ip");
  await expect(page.getByTestId("blacklist-error-0")).toContainText("IPv4");
  const save = page.getByRole("button", { name: "Save", exact: true }).first();
  await expect(save).toBeDisabled();

  // 切到其它 tab：非法态仍阻塞保存，并给出回到 Lists 的入口
  await page.getByRole("button", { name: "General", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Lists");
  await expect(save).toBeDisabled();
  await page.getByRole("button", { name: "Lists", exact: true }).first().click();

  // 修正为合法规则；补白名单与跳转
  await page.getByLabel("Blacklist rule 1 value").fill("CN");
  await page.getByLabel("Blacklist rule 1 type").selectOption("country");
  await page.getByTestId("whitelist-add").click();
  await page.getByLabel("Whitelist rule 1 type").selectOption("ua");
  await page.getByLabel("Whitelist rule 1 value").fill("Googlebot");
  await page.getByTestId("list-mode").selectOption("whitelist");
  await page.getByTestId("list-block-redirect").fill("https://blocked.example/x");
  await expect(save).toBeEnabled();
  await save.click();

  await expect.poll(() => store.campaigns[0].block_redirect).toBe("https://blocked.example/x");
  expect(store.campaigns[0].list_mode).toBe("whitelist");
  expect(JSON.parse(String(store.campaigns[0].blacklist))).toEqual([{ type: "country", value: "CN" }]);
  expect(JSON.parse(String(store.campaigns[0].whitelist))).toEqual([{ type: "ua", value: "Googlebot" }]);
});

// #136: Browser component regression with stateful API interception, not a real-backend write test.
test("#136 Click filtering lists：命名、作用域与保存回读", async ({ page }) => {
  const store = await mockObjects(page, {
    campaigns: [
      {
        ...campaign(1),
        list_mode: "blacklist",
        blacklist: JSON.stringify([{ type: "country", value: "CN" }]),
        whitelist: null,
        block_redirect: null,
      },
      { ...campaign(2), list_mode: "blacklist", blacklist: null, whitelist: null, block_redirect: null },
    ],
  });
  await page.goto("/campaigns");
  const sidebar = page.getByLabel("主导航");
  await sidebar.getByTestId("app-nav-reports").click();
  await expect(sidebar.getByRole("button", { name: "Black and White Lists", exact: true })).toHaveCount(0);
  await sidebar.getByTestId("app-nav-action-blacklist").click();
  const dialog = page.getByRole("dialog", { name: "Click filtering lists", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Campaign", { exact: true }).selectOption("c1");
  await expect(dialog.getByTestId("click-filtering-help")).toContainText(
    "Filter incoming campaign clicks by IP/CIDR, country, User-Agent or referrer.",
  );
  await expect(dialog.getByTestId("click-filtering-help")).toContainText(
    "These rules do not collect or export resource lists for advertising networks.",
  );
  await expect(dialog.getByText(/Blocked clicks are never counted in reports/)).toBeVisible();
  await expect(dialog.getByLabel("Blacklist rule 1 value")).toHaveValue("CN");
  await dialog.getByLabel("Blacklist rule 1 value").fill("DE");
  const request = page.waitForRequest(
    (r) => new URL(r.url()).pathname === "/api/admin/campaigns/c1" && r.method() === "PUT",
  );
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  expect((await request).postDataJSON()).toMatchObject({
    name: "Campaign 01",
    blacklist: JSON.stringify([{ type: "country", value: "DE" }]),
    whitelist: null,
    list_mode: "blacklist",
    block_redirect: null,
  });
  await expect(dialog).toBeHidden();

  // The renamed action remains discoverable through global search.
  const search = page.getByLabel("全局搜索");
  await search.fill("Click filtering lists");
  await search.press("Enter");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Campaign", { exact: true }).selectOption("c1");
  await expect(dialog.getByLabel("Blacklist rule 1 value")).toHaveValue("DE");
  await dialog.getByLabel("Campaign", { exact: true }).selectOption("c2");
  await expect(dialog.getByText("No rules.", { exact: true })).toHaveCount(2);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(store.campaigns[1].blacklist).toBeNull();

  await page.goto("/campaigns/c1");
  await page.getByRole("button", { name: "Lists", exact: true }).click();
  await expect(page.getByTestId("click-filtering-help")).toContainText("Filter incoming campaign clicks");
  await expect(page.getByLabel("Blacklist rule 1 value")).toHaveValue("DE");
});

test("#26 列拖拽调序/调宽、键盘替代与持久化/重置", async ({ page }) => {
  await mockObjects(page, { campaigns: Array.from({ length: 5 }, (_, i) => campaign(i + 1)) });
  await page.goto("/campaigns");

  const table = page.getByTestId("entity-table");
  await expect(table.locator("thead th[data-col-key]")).toHaveCount(10);
  const keys = () =>
    table.locator("thead th[data-col-key]").evaluateAll((els) => els.map((e) => e.getAttribute("data-col-key")));
  expect(await keys()).toEqual([
    "id",
    "name",
    "source",
    "clicks",
    "conversions",
    "revenue",
    "cost",
    "profit",
    "roi",
    "group",
  ]);

  // 拖拽调序：Source 拖到 Name 之后。
  const dragSrc = (await page.locator("button[data-drag-key='source']").boundingBox())!;
  const dragDst = (await table.locator("th[data-col-key='name']").boundingBox())!;
  await page.mouse.move(dragSrc.x + dragSrc.width / 2, dragSrc.y + dragSrc.height / 2);
  await page.mouse.down();
  await page.mouse.move(dragDst.x + 20, dragDst.y + dragDst.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(keys)
    .toEqual(["id", "source", "name", "clicks", "conversions", "revenue", "cost", "profit", "roi", "group"]);

  await page.reload();
  await expect(page.getByTestId("entity-table").locator("thead th[data-col-key]").nth(1)).toHaveAttribute(
    "data-col-key",
    "source",
  );

  // 拖拽调宽：Name 列 +80px，刷新后保持。
  const nameTh = page.getByTestId("entity-table").locator("th[data-col-key='name']");
  const before = Math.round((await nameTh.boundingBox())!.width);
  const handle = page.getByTestId("col-resize-name");
  const hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + 3, hb.y + 8);
  await page.mouse.down();
  await page.mouse.move(hb.x + 83, hb.y + 8, { steps: 6 });
  await page.mouse.up();
  const widened = Math.round((await nameTh.boundingBox())!.width);
  expect(widened).toBeGreaterThanOrEqual(before + 70);
  expect(widened).toBeLessThanOrEqual(before + 90);

  await page.reload();
  await expect
    .poll(async () =>
      Math.round((await page.getByTestId("entity-table").locator("th[data-col-key='name']").boundingBox())!.width),
    )
    .toBeGreaterThanOrEqual(before + 70);

  // 键盘替代：Alt+→ 把 Source 移到 Name 之后（回到默认前两列顺序）。
  await page.locator("button[data-drag-key='source']").focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect
    .poll(async () =>
      page
        .getByTestId("entity-table")
        .locator("thead th[data-col-key]")
        .evaluateAll((els) => els.slice(0, 3).map((e) => e.getAttribute("data-col-key"))),
    )
    .toEqual(["id", "name", "source"]);

  // 重置：顺序/宽度恢复默认，刷新后保持。
  await page.getByTestId("column-picker").click();
  await page.getByRole("button", { name: "Reset" }).click();
  await expect
    .poll(async () =>
      page
        .getByTestId("entity-table")
        .locator("thead th[data-col-key]")
        .evaluateAll((els) => els.slice(0, 3).map((e) => e.getAttribute("data-col-key"))),
    )
    .toEqual(["id", "name", "source"]);
  await expect.poll(async () => Math.round((await nameTh.boundingBox())!.width)).toBeLessThanOrEqual(before + 5);

  await page.reload();
  await expect
    .poll(async () =>
      page
        .getByTestId("entity-table")
        .locator("thead th[data-col-key]")
        .evaluateAll((els) => els.slice(0, 3).map((e) => e.getAttribute("data-col-key"))),
    )
    .toEqual(["id", "name", "source"]);
});

test("#22 Groups：创建 Group → 对象分配 → 列表按 Group 过滤", async ({ page }) => {
  const store = await mockObjects(page, {
    campaigns: [campaign(1), campaign(2)],
  });

  await page.goto("/campaigns");
  await page.getByTestId("groups-link").click();
  await expect(page).toHaveURL(/\/groups$/);

  await page.getByTestId("object-create").click();
  const dialog = page.getByRole("dialog", { name: "Create Group" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Name").fill("VIP");
  await dialog.getByLabel("Notes").fill("high value");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/groups$/);
  await expect(page.getByTestId("entity-table")).toContainText("VIP");
  expect(store.groups).toHaveLength(1);
  expect(store.groups[0]).toMatchObject({ name: "VIP", notes: "high value" });

  // 对象分配：Campaign 编辑器的 Group 下拉来自 Groups 对象。
  await page.goto("/campaigns/c2");
  await page.getByRole("button", { name: "General", exact: true }).click();
  await pickRelation(page, "分组", "VIP");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect.poll(() => store.campaigns.find((c) => c.id === "c2")?.group_name).toBe("VIP");

  // 列表过滤：只保留命中 Group 的行，状态写回 URL。
  await page.goto("/campaigns");
  await page.getByTestId("filter-group").selectOption("VIP");
  const table = page.getByTestId("entity-table");
  await expect(table.locator("tbody tr:not([data-testid=entity-totals])")).toHaveCount(1);
  await expect(table).toContainText("Campaign 02");
  await expect(page.getByTestId("page-range")).toHaveText("1 - 1 of 1");
  await expect.poll(() => new URL(page.url()).searchParams.get("group")).toBe("VIP");

  await page.reload();
  await expect(page.getByTestId("filter-group")).toHaveValue("VIP");
  await expect(page.getByTestId("entity-table")).toContainText("Campaign 02");
});

test("#23 批量动作条：跨页选择、全选/反选、批量分配 Group", async ({ page }) => {
  // 夹具固定语言：本用例按英文结果文案断言（中文断言见 campaigns-page zh 用例）。
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  const store = await mockObjects(page, {
    campaigns: Array.from({ length: 30 }, (_, i) => campaign(i + 1)),
    groups: [{ id: "g-vip", name: "VIP", notes: "" }],
  });
  await page.goto("/campaigns");
  const list = page.getByTestId("object-list-campaigns");
  await expect(page.getByTestId("bulk-bar")).toHaveCount(0);

  // 跨页选择：第 1 页选 c1，翻到第 2 页选 c26，计数累计；返回第 1 页勾选状态保持。
  await page.getByRole("checkbox", { name: "选择 c1", exact: true }).check();
  await expect(page.getByTestId("bulk-count")).toHaveText("1 selected");
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26 - 30 of 30");
  await page.getByRole("checkbox", { name: "选择 c26", exact: true }).check();
  await expect(page.getByTestId("bulk-count")).toHaveText("2 selected");
  await page.getByRole("button", { name: "Previous page" }).click();
  await expect(page.getByRole("checkbox", { name: "选择 c1", exact: true })).toBeChecked();

  // 搜索（过滤器）变更会清空选择，避免对不可见行执行批量动作。
  await list.getByLabel("Search").fill("Campaign 01");
  await expect(page.getByTestId("bulk-bar")).toHaveCount(0);
  await list.getByLabel("Search").fill("");
  await expect(page.getByTestId("bulk-bar")).toHaveCount(0);

  // 反选本页：25 行中选中 1 行 → 24 行。
  await page.getByRole("checkbox", { name: "选择 c1", exact: true }).check();
  await page.getByTestId("bulk-invert-page").click();
  await expect(page.getByTestId("bulk-count")).toHaveText("24 selected");
  await page.getByTestId("bulk-clear").click();
  await expect(page.getByTestId("bulk-bar")).toHaveCount(0);

  // 全选匹配行：跨页取全量（上限 5000），随后批量分配。
  await page.getByRole("checkbox", { name: "选择 c1", exact: true }).check();
  await expect(page.getByTestId("bulk-select-all")).toHaveText("Select all 30");
  await page.getByTestId("bulk-select-all").click();
  await expect(page.getByTestId("bulk-count")).toHaveText("30 selected");
  await page.getByTestId("bulk-group-select").selectOption("VIP");
  page.once("dialog", async (d) => {
    expect(d.message()).toContain("30 selected objects");
    expect(d.message()).toContain("VIP");
    await d.accept();
  });
  await page.getByTestId("bulk-assign").click();
  await expect(page.getByTestId("bulk-result")).toHaveText("Assigned 30 of 30");
  await expect(page.getByTestId("bulk-bar")).toHaveCount(0);
  expect(store.campaigns.every((c) => c.group_name === "VIP")).toBe(true);

  // 批量结果可由 Group 过滤器复核。
  await page.getByTestId("filter-group").selectOption("VIP");
  await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 30");
});

test("#23 批量分配部分失败：显示成功/失败计数并保留失败项", async ({ page }) => {
  // 夹具固定语言：本用例按英文结果文案断言（中文断言见 campaigns-page zh 用例）。
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  await mockObjects(page, {
    campaigns: [campaign(1), campaign(2)],
    groups: [{ id: "g-vip", name: "VIP", notes: "" }],
  });
  // 后注册优先：模拟 c2 已被并发归档，服务端返回部分成功。
  await page.route(/\/api\/admin\/campaigns\/bulk-group$/, (route) =>
    json(route, 200, { ok: true, updated: 1, failed: [{ id: "c2", reason: "not found" }] }),
  );

  await page.goto("/campaigns");
  await page.getByRole("checkbox", { name: "选择 c1", exact: true }).check();
  await page.getByRole("checkbox", { name: "选择 c2", exact: true }).check();
  await page.getByTestId("bulk-group-select").selectOption("VIP");
  page.once("dialog", (d) => void d.accept());
  await page.getByTestId("bulk-assign").click();

  await expect(page.getByTestId("bulk-result")).toHaveText("Assigned 1 of 2; 1 failed");
  await expect(page.getByTestId("bulk-result")).toHaveAttribute("role", "alert");
  await expect(page.getByTestId("bulk-count")).toHaveText("1 selected");
  await expect(page.getByRole("checkbox", { name: "选择 c1", exact: true })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "选择 c2", exact: true })).toBeChecked();
});

test("#63 Replace Domain：批量换 offers.url 的 host，path/query 保留，非法行跳过", async ({ page }) => {
  const store = await mockObjects(page, {
    offers: [
      {
        id: "o1",
        name: "Offer A",
        url: "https://old-domain.com/path?a=1",
        currency: "USD",
        payout: 2,
        status: "active",
        notes: null,
      },
      {
        id: "o2",
        name: "Offer B",
        url: "https://old-domain.com/lander",
        currency: "USD",
        payout: 3,
        status: "active",
        notes: null,
      },
      {
        id: "o3",
        name: "Offer C",
        url: "https://new-domain.com/keep?q=2",
        currency: "USD",
        payout: 0,
        status: "active",
        notes: null,
      },
      { id: "o4", name: "Offer D", url: "not-a-url", currency: "USD", payout: 0, status: "active", notes: null },
    ],
  });
  await page.goto("/offers");

  for (const id of ["o1", "o2", "o3", "o4"]) {
    await page.getByRole("checkbox", { name: `选择 ${id}`, exact: true }).check();
  }
  await expect(page.getByTestId("bulk-count")).toHaveText("4 selected");
  // bulk-bar 条件渲染：仅 selected.length > 0 时出现，断言必须在勾选之后。
  await expect(page.getByTestId("bulk-replace-domain-input")).toBeVisible();

  await page.getByTestId("bulk-replace-domain-input").fill("new-domain.com");
  page.once("dialog", async (d) => {
    // 预览：4 行中 o1/o2 会替换（2 applied）；o3 host 已是目标、o4 非法 URL → 2 skipped。
    expect(d.message()).toContain("Replace domain in 2 of 4 selected offers");
    expect(d.message()).toContain("2 skipped");
    expect(d.message()).toContain("Path and query are preserved");
    await d.accept();
  });
  await page.getByTestId("bulk-replace-domain").click();

  // 结果含 skipped 明细：o3 host 已是目标、o4 非法 URL。
  await expect(page.getByTestId("replace-domain-result")).toHaveText(
    "Replaced domain in 2 offer(s); 2 failed: o3 (host already replaced), o4 (invalid URL)",
  );
  // PUT 载荷：仅替换 host，path/query 保留。
  expect(store.offers.find((r) => r.id === "o1")?.url).toBe("https://new-domain.com/path?a=1");
  expect(store.offers.find((r) => r.id === "o2")?.url).toBe("https://new-domain.com/lander");
  // host 已替换/非法 URL 的行不被改动。
  expect(store.offers.find((r) => r.id === "o3")?.url).toBe("https://new-domain.com/keep?q=2");
  expect(store.offers.find((r) => r.id === "o4")?.url).toBe("not-a-url");
  // 成功替换的行移出选择；结果明细列出的行（skipped o3/o4）保留选中，与 #62 部分失败语义一致。
  await expect(page.getByTestId("bulk-count")).toHaveText("2 selected");
  await expect(page.getByRole("checkbox", { name: "选择 o1", exact: true })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "选择 o2", exact: true })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "选择 o3", exact: true })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "选择 o4", exact: true })).toBeChecked();
});

test("#63 Replace Domain：landings 不提供该动作（无 url 字段）", async ({ page }) => {
  await mockObjects(page, {
    landings: [{ id: "l1", name: "Landing A", type: "local", campaign_id: null, html: null }],
  });
  await page.goto("/landings");
  await page.getByRole("checkbox", { name: "选择 l1", exact: true }).check();
  await expect(page.getByTestId("bulk-replace-domain-input")).toHaveCount(0);
  await expect(page.getByTestId("bulk-replace-domain")).toHaveCount(0);
});

test("#25 行级 Export 与行级报表入口", async ({ page }) => {
  await mockObjects(page, { campaigns: [campaign(1), campaign(2)] });
  await page.goto("/campaigns");

  const row = page.getByTestId("entity-table").locator("tbody tr").first();
  await expect(row).toContainText("Campaign 01");

  // 行级 Export：文件名带行 ID，CSV 表头 = 可见列、正文只有该行。
  const csvPromise = page.waitForEvent("download");
  await row.getByTestId("row-export-c1").click();
  const download = await csvPromise;
  expect(download.suggestedFilename()).toBe("campaigns-c1.csv");

  // 行级报表：跳 Create report，按同一 dim/value 预填并自动查询。
  await row.getByTestId("row-report-c1").click();
  await expect(page).toHaveURL(/\/reports\/create\?dim=campaignId&value=c1$/);
  await expect(page.getByRole("heading", { name: "Report", exact: true })).toBeVisible();
  await expect(page.getByTestId("report-table")).toContainText("c1");
});

test("#25 URL 状态刷新复现；非法参数回退默认", async ({ page }) => {
  await mockObjects(page, { campaigns: Array.from({ length: 30 }, (_, i) => campaign(i + 1)) });

  // 合法 URL：搜索/状态/页码/页大小/排序刷新后保持。
  await page.goto("/campaigns?q=Campaign&state=active&page=1&size=25&sort=name&order=asc");
  const list = page.getByTestId("object-list-campaigns");
  await expect(list.getByLabel("搜索")).toHaveValue("Campaign");
  await expect(list.getByTestId("filter-state")).toHaveValue("active");
  await expect(page.getByTestId("page-range")).toHaveText("26 - 30 of 30");
  await expect(page.getByTestId("entity-table").locator("th[aria-sort='ascending']")).toContainText("名称");
  await expect(page.getByTestId("entity-table").locator("tbody tr").first()).toContainText("Campaign 26");

  await page.reload();
  await expect(list.getByLabel("搜索")).toHaveValue("Campaign");
  await expect(page.getByTestId("page-range")).toHaveText("26 - 30 of 30");

  // 非法 URL：size/sort/order/page/state 全部回退默认并被规范化掉。
  await page.goto("/campaigns?size=999&sort=evil&order=sideways&page=-3&state=bogus");
  await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 30");
  await expect(list.getByLabel("搜索")).toHaveValue("");
  await expect(list.getByTestId("filter-state")).toHaveValue("");
  await expect(page.getByTestId("entity-table").locator("th[aria-sort]")).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).search).toBe("");
});

test("#539 legacy fallback exposes all supported page sizes and sends the selected limit", async ({ page }) => {
  const requests: URL[] = [];
  await mockObjects(page, { campaigns: Array.from({ length: 30 }, (_, i) => campaign(i + 1)) });
  await page.addInitScript(() => localStorage.setItem("campaigns.ui", "legacy"));
  page.on("request", (request) => {
    if (request.url().includes("/api/admin/campaigns?")) requests.push(new URL(request.url()));
  });

  await page.goto("/campaigns");
  const size = page.getByRole("combobox", { name: "每页条数" });
  await expect(size.locator("option")).toHaveText(["25", "50", "100", "250", "500", "1000"]);
  await size.selectOption("500");
  await expect.poll(() => new URL(page.url()).searchParams.get("size")).toBe("500");
  await expect.poll(() => requests.at(-1)?.searchParams.get("limit")).toBe("500");
  await expect(page.getByTestId("page-range")).toHaveText("1 - 30 of 30");

  const requestCountBeforeReload = requests.length;
  await page.reload();
  await expect.poll(() => requests.length).toBeGreaterThan(requestCountBeforeReload);
  await expect.poll(() => requests.at(-1)?.searchParams.get("limit")).toBe("500");
  await expect(page.getByRole("combobox", { name: "每页条数" })).toHaveValue("500");
  await expect(page.getByTestId("page-range")).toHaveText("1 - 30 of 30");
});

test("#47 时间区间入 URL：刷新保持、非法值回退", async ({ page }) => {
  await mockObjects(page, {
    offers: [
      {
        id: "o1",
        name: "Offer A",
        url: "https://a.example",
        currency: "USD",
        payout: 2,
        status: "active",
        notes: null,
      },
    ],
  });
  await page.goto("/offers");
  await expect(page.getByRole("button", { name: "时间范围" })).toContainText("Today");
  // #53：触发按钮 → 弹层预设按钮（DateRange 组件替代裸 select）。
  await page.getByRole("button", { name: "时间范围" }).click();
  await page.getByRole("button", { name: "Last 7 days" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("7d");

  await page.reload();
  await expect(page.getByRole("button", { name: "时间范围" })).toContainText("Last 7 days");
  await expect.poll(() => new URL(page.url()).searchParams.get("range")).toBe("7d");

  // 非法值回退默认并被规范化掉。
  await page.goto("/offers?range=bogus");
  await expect(page.getByRole("button", { name: "时间范围" })).toContainText("Today");
  await expect.poll(() => new URL(page.url()).search).toBe("");
});

// #140 component regression: API fixtures only; SQL/AE contracts have separate integration coverage.
for (const entity of ["sources", "networks"] as const) {
  test("#140 " + entity + ": type counters, ratios and filter-linked totals", async ({ page }) => {
    await mockObjects(page, {
      [entity]: [
        { id: "1", name: "Metric Alpha", status: "active" },
        { id: "2", name: "Metric Beta", status: "active" },
      ],
    });
    const dim = entity === "sources" ? "sourceId" : "networkId";
    const rows = [
      {
        [dim]: "1",
        clicks: 10,
        uniques: 5,
        conversions: 4,
        sales: 1,
        leads: 2,
        rejected: 3,
        cost: 5,
        revenue: 20,
        profit: 15,
        roi: 3,
        epc: 2,
        cpc: 0.5,
        offers: 2,
      },
      {
        [dim]: "2",
        clicks: 20,
        uniques: 8,
        conversions: 2,
        sales: 2,
        leads: 0,
        rejected: 1,
        cost: 15,
        revenue: 10,
        profit: -5,
        roi: -1 / 3,
        epc: 0.5,
        cpc: 0.75,
        offers: 1,
      },
    ];
    const entities: Array<{ id: string; name: string; status: string }> = [
      { id: "1", name: "Metric Alpha", status: "active" },
      { id: "2", name: "Metric Beta", status: "active" },
    ];
    await page.route(entity === "sources" ? "**/api/report/over**" : "**/api/report/networks**", (route) => {
      const url = new URL(route.request().url());
      const visibleIds = new Set(
        entities
          .filter(
            (row) =>
              (!url.searchParams.get("q") ||
                row.name.toLowerCase().includes(url.searchParams.get("q")!.toLowerCase())) &&
              (!url.searchParams.get("state") || row.status === url.searchParams.get("state")),
          )
          .map((row) => row.id),
      );
      return json(route, 200, { ok: true, rows: rows.filter((row) => visibleIds.has(String(row[dim]))) });
    });
    await page.goto("/" + entity);
    const table = page.getByTestId("entity-table");
    // 列名随语言切换，索引一律按 data-col-key 解析。
    const index = async (key: string) => {
      await expect(table.locator(`thead th[data-col-key="${key}"]`)).toBeVisible();
      const columnIndex = await table
        .locator("thead th")
        .evaluateAll((ths, k) => ths.findIndex((th) => th.getAttribute("data-col-key") === k), key);
      expect(columnIndex, `Missing metric column: ${key}`).toBeGreaterThanOrEqual(0);
      return columnIndex;
    };
    const alpha = table
      .locator("tbody tr")
      .filter({ has: page.getByRole("cell", { name: "Metric Alpha", exact: true }) });
    for (const [label, value] of [
      ["sales", "1"],
      ["leads", "2"],
      ["rejected", "3"],
      ["cpc", "$0.50"],
    ])
      await expect(alpha.locator("td").nth(await index(label))).toHaveText(value);
    const totals = page.getByTestId("entity-totals");
    await expect(totals.locator("td").nth(await index("clicks"))).toHaveText("30");
    await expect(totals.locator("td").nth(await index("sales"))).toHaveText("3");
    await expect(totals.locator("td").nth(await index("roi"))).toHaveText("50.00%");
    if (entity === "networks") await expect(totals.locator("td").nth(await index("offers"))).toHaveText("3");
    await page
      .getByTestId(`object-list-${entity}`)
      .getByRole("textbox", { name: "搜索", exact: true })
      .fill("Metric Alpha");
    await expect(table.locator("tbody tr:not([data-testid=entity-totals])")).toHaveCount(1);
    await expect(totals.locator("td").nth(await index("clicks"))).toHaveText("10");
    await expect(totals.locator("td").nth(await index("roi"))).toHaveText("300.00%");
    await page
      .getByTestId(`object-list-${entity}`)
      .getByRole("textbox", { name: "搜索", exact: true })
      .fill("no matching entity");
    await expect(table.locator("tbody tr:not([data-testid=entity-totals])")).toHaveCount(1);
    await expect(totals.locator("td").nth(await index("clicks"))).toHaveText("0");
  });
}

async function showSourceToneMetrics(page: Page) {
  await page.getByTestId("column-picker").click();
  for (const key of ["revenue", "profit", "roi"]) {
    await page.getByTestId(`col-toggle-${key}`).check();
  }
}

test("#223 tone metrics and row export show unavailable on initial report failure", async ({ page }) => {
  await mockObjects(page, { sources: [{ id: "s1", name: "Source Alpha", status: "active" }] });
  await page.route("**/api/report/over**", (route) => json(route, 502, { ok: false, error: "metrics unavailable" }));
  await page.goto("/sources");
  await showSourceToneMetrics(page);

  const table = page.getByTestId("entity-table");
  const alpha = table.locator("tbody tr").filter({ hasText: "Source Alpha" });
  await expect(page.getByTestId("query-error-metrics")).toContainText("统计加载失败");
  for (const key of ["revenue", "profit", "roi"]) {
    const index = await table
      .locator("thead th")
      .evaluateAll((ths, k) => ths.findIndex((th) => th.getAttribute("data-col-key") === k), key);
    expect(index, `Missing metric column: ${key}`).toBeGreaterThanOrEqual(0);
    await expect(alpha.locator("td").nth(index)).toHaveText("—");
    await expect(page.getByTestId("entity-totals").locator("td").nth(index)).toHaveText("—");
  }

  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("row-export-s1").click();
  const download = await downloadPromise;
  const exported = readFileSync(await download.path(), "utf8");
  const [headerLine, valueLine] = exported.trim().split(/\r?\n/);
  const headers = headerLine.split(",");
  const values = valueLine.split(",");
  for (const label of ["Revenue", "Profit/Loss", "ROI (confirmed)"]) {
    const index = headers.indexOf(label);
    expect(index, `Missing exported metric column: ${label}`).toBeGreaterThanOrEqual(0);
    expect(values[index], `Unexpected exported value for ${label}`).toBe("—");
  }
});

test("#223 tone metrics clear prior values after a failed report refetch", async ({ page }) => {
  await mockObjects(page, { sources: [{ id: "s1", name: "Source Alpha", status: "active" }] });
  let requests = 0;
  await page.route("**/api/report/over**", (route) => {
    requests += 1;
    return requests === 1
      ? json(route, 200, {
          ok: true,
          rows: [{ sourceId: "s1", clicks: 10, conversions: 2, cost: 5, revenue: 20, profit: 15, roi: 3 }],
        })
      : json(route, 502, { ok: false, error: "metrics unavailable" });
  });
  await page.goto("/sources");
  await showSourceToneMetrics(page);

  const table = page.getByTestId("entity-table");
  const alpha = table.locator("tbody tr").filter({ hasText: "Source Alpha" });
  const revenueIndex = await table
    .locator("thead th")
    .evaluateAll((ths) => ths.findIndex((th) => th.textContent?.trim() === "收入"));
  expect(revenueIndex, "Missing revenue metric column").toBeGreaterThanOrEqual(0);
  await expect(alpha.locator("td").nth(revenueIndex)).toHaveText("▲ $20.00");
  await page.getByRole("button", { name: "刷新" }).click();
  await expect(page.getByTestId("query-error-metrics")).toContainText("统计加载失败");
  await expect(alpha.locator("td").nth(revenueIndex)).toHaveText("—");
  await expect(page.getByTestId("entity-totals").locator("td").nth(revenueIndex)).toHaveText("—");
});

test("#223 successful empty metric report keeps genuine zero values", async ({ page }) => {
  await mockObjects(page, { sources: [{ id: "s1", name: "Source Alpha", status: "active" }] });
  await page.route("**/api/report/over**", (route) => json(route, 200, { ok: true, rows: [] }));
  await page.goto("/sources");
  await showSourceToneMetrics(page);

  const table = page.getByTestId("entity-table");
  const alpha = table.locator("tbody tr").filter({ hasText: "Source Alpha" });
  for (const [key, expected] of [
    ["revenue", "0"],
    ["profit", "0"],
    ["roi", "0"],
  ]) {
    const index = await table
      .locator("thead th")
      .evaluateAll((ths, k) => ths.findIndex((th) => th.getAttribute("data-col-key") === k), key);
    expect(index, `Missing metric column: ${key}`).toBeGreaterThanOrEqual(0);
    await expect(alpha.locator("td").nth(index)).toHaveText(expected);
  }
});

test("#440 Flow custom Bot UA patterns editor saves and loads correctly", async ({ page }) => {
  const store = await mockObjects(page, {
    flows: [
      {
        id: "f-bot",
        name: "Bot Test Flow",
        campaign_id: "c1",
        type: "regular",
        state: "active",
        custom_bot_ua_patterns: JSON.stringify([
          { pattern: "custombot/\\d+", enabled: true, comment: "Custom bot" },
          { pattern: "testcrawler", enabled: false, comment: "Disabled crawler" },
        ]),
      },
    ],
  });
  await page.goto("/flows/f-bot");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByText("Custom Bot UA Patterns").scrollIntoViewIfNeeded();

  // 已有两条模式
  await expect(page.getByTestId("bot-ua-row-0")).toBeVisible();
  await expect(page.getByTestId("bot-ua-row-1")).toBeVisible();

  // 加一条新模式
  await page.getByTestId("add-bot-ua-pattern").click();
  await page.getByTestId("bot-ua-pattern-2").fill("newagent/[0-9]");
  await page.getByTestId("bot-ua-comment-2").fill("New agent");
  await page.getByTestId("bot-ua-enabled-2").check();

  // 保存
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => store.flows.length).toBe(1);
  const saved = store.flows[0];
  expect(saved.custom_bot_ua_patterns).toBeTruthy();
  const patterns = JSON.parse(saved.custom_bot_ua_patterns as string);
  expect(patterns).toHaveLength(3);
  expect(patterns[2]).toMatchObject({ pattern: "newagent/[0-9]", enabled: true, comment: "New agent" });
});

test("#538 legacy campaigns bulk state/clone/delete run on the shared store with one request each", async ({
  page,
}) => {
  const store = await mockObjects(page, {
    campaigns: [
      { id: "1", name: "C1", state: "inactive" },
      { id: "2", name: "C2", state: "active" },
    ],
  });
  const stateBodies: unknown[] = [];
  await page.route("**/api/admin/campaigns/bulk-state", async (route) => {
    const body = (await route.request().postDataJSON()) as { ids: string[]; state: string };
    stateBodies.push(body);
    for (const id of body.ids) {
      const row = store.campaigns.find((r) => String(r.id) === id);
      if (row) row.state = body.state;
    }
    return json(route, 200, { ok: true, updated: body.ids.length, failed: [] });
  });
  await page.route("**/api/admin/campaigns/bulk-clone", async (route) => {
    const body = (await route.request().postDataJSON()) as { ids: string[] };
    for (const id of body.ids) {
      const row = store.campaigns.find((r) => String(r.id) === id);
      if (row) store.campaigns.push({ ...row, id: `copy-${id}`, name: `${String(row.name)} (copy)` });
    }
    return json(route, 200, { ok: true, updated: body.ids.length, failed: [] });
  });
  await page.route("**/api/admin/campaigns/bulk-delete", async (route) => {
    const body = (await route.request().postDataJSON()) as { ids: string[] };
    for (const id of body.ids) {
      const index = store.campaigns.findIndex((r) => String(r.id) === id);
      if (index >= 0) store.campaigns.splice(index, 1);
    }
    return json(route, 200, { ok: true, updated: body.ids.length, failed: [] });
  });
  await page.goto("/campaigns?ui=legacy");
  const selectFirst = () => page.locator('tbody input[type="checkbox"]').first().check();
  await selectFirst();
  await expect(page.getByTestId("bulk-enable")).toBeVisible();
  await expect(page.getByTestId("bulk-disable")).toBeVisible();
  await expect(page.getByTestId("bulk-clone")).toBeVisible();
  await expect(page.getByTestId("bulk-delete")).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByTestId("bulk-disable").click();
  await expect.poll(() => stateBodies.length).toBe(1);
  expect(stateBodies[0]).toEqual({ ids: ["1"], state: "inactive" });
  // 本套 fixture 默认 zh-CN（playwright locale），结果文案断言中文键。
  await expect(page.getByTestId("bulk-result")).toContainText("已更新状态 1 / 1");

  // 成功后清空选择 → 重新勾选再 Clone。
  await expect(page.getByTestId("bulk-bar")).toHaveCount(0);
  await selectFirst();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByTestId("bulk-clone").click();
  await expect(page.getByTestId("bulk-result")).toContainText("已复制 1 / 1");
  expect(store.campaigns).toHaveLength(3); // C1 + C2 + copy

  // 删除确认说明归档语义（zh 文案）；取消 = 零删除。
  await expect(page.getByTestId("bulk-bar")).toHaveCount(0);
  await selectFirst();
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("归档");
    await dialog.dismiss();
  });
  await page.getByTestId("bulk-delete").click();
  expect(store.campaigns).toHaveLength(3);
  await expect(page.getByTestId("bulk-count")).toHaveText("1 selected");
});

test("#540 legacy sources With clicks narrows the server request and restores from URL", async ({ page }) => {
  await mockObjects(page, {
    sources: [
      { id: "1", name: "Source A", status: "active" },
      { id: "2", name: "Source B", status: "active" },
    ],
  });
  // clicks=1 时只返回有窗口内点击的来源（服务端语义）。
  await page.route("**/api/admin/sources?**", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("clicks") === "1") {
      return json(route, 200, { ok: true, total: 1, rows: [{ id: "2", name: "Source B", status: "active" }] });
    }
    return route.fallback();
  });
  await page.goto("/sources?ui=legacy");
  await expect(page.getByTestId("entity-table")).toContainText("Source A");
  await expect(page.getByTestId("filter-clicks")).toBeVisible();
  const scoped = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === "/api/admin/sources" &&
      url.searchParams.get("clicks") === "1" &&
      Boolean(url.searchParams.get("since_iso")) &&
      Boolean(url.searchParams.get("until_iso"))
    );
  });
  await page.getByTestId("filter-clicks").getByRole("checkbox").check();
  await scoped;
  await expect(page.getByTestId("entity-table")).not.toContainText("Source A");
  await expect(page.getByTestId("entity-table")).toContainText("Source B");
  await expect.poll(() => new URL(page.url()).searchParams.get("clicks")).toBe("1");

  await page.reload();
  await expect(page.getByTestId("filter-clicks").getByRole("checkbox")).toBeChecked();
  await expect(page.getByTestId("entity-table")).not.toContainText("Source A");

  await page.getByTestId("filter-clicks").getByRole("checkbox").uncheck();
  await expect(page.getByTestId("entity-table")).toContainText("Source A");
  await expect.poll(() => new URL(page.url()).searchParams.get("clicks")).toBeNull();
});

test("#538 legacy bulk Report navigates to the shared report with an in-list filter", async ({ page }) => {
  await mockObjects(page, { campaigns: [campaign(1), campaign(2), campaign(3)] });
  await page.goto("/campaigns?ui=legacy");
  await page.locator('tbody input[type="checkbox"]').nth(0).check();
  await page.locator('tbody input[type="checkbox"]').nth(1).check();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByTestId("bulk-report").click();
  await expect(page).toHaveURL(/\/reports\/create\?dims=campaignId&filter_campaignId=in%3A/);
  expect(new URL(page.url()).searchParams.get("filter_campaignId")).toMatch(/^in:c1,c2$/);
});

test("#554 legacy keyboard column resize steps by 16px and persists", async ({ page }) => {
  await mockObjects(page, { campaigns: [campaign(1)] });
  await page.goto("/campaigns?ui=legacy");
  const separator = page.getByTestId("col-resize-name");
  await separator.focus();
  const before = Number(await separator.getAttribute("aria-valuenow"));
  await page.keyboard.press("ArrowLeft");
  await expect(separator).toHaveAttribute("aria-valuenow", String(before - 16));
  const stored = await page.evaluate(() => localStorage.getItem("entity.columns.campaigns.v1"));
  expect(stored).toContain(`"name":${before - 16}`);
});

test("#617 legacy domains row recheck entry is available to writable roles", async ({ page }) => {
  await mockObjects(page, {
    domains: [
      { id: "d1", hostname: "demo.example.com", status: "active", campaign_id: null, is_primary: 0, cf_status: null },
    ],
  });
  await page.goto("/domains?ui=legacy");
  await expect(page.getByTestId("row-recheck-d1")).toBeVisible();
});

test("#552 legacy groups occupancy count column renders totals from row data", async ({ page }) => {
  await mockObjects(page, {
    groups: [
      {
        id: "1",
        name: "Group A",
        notes: "",
        occupancy: {
          total: 2,
          byEntity: { campaigns: 1, offers: 1, landings: 0, domains: 0, sources: 0, networks: 0 },
        },
      },
      {
        id: "2",
        name: "Group B",
        notes: "",
        occupancy: {
          total: 0,
          byEntity: { campaigns: 0, offers: 0, landings: 0, domains: 0, sources: 0, networks: 0 },
        },
      },
    ],
  });
  await page.goto("/groups?ui=legacy");
  await expect(page.getByTestId("group-occupancy-1")).toHaveText("2");
  await expect(page.getByTestId("group-occupancy-2")).toHaveText("0");
});
