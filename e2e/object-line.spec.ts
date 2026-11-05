import { test, expect, type Page, type Route } from "@playwright/test";

// M6.3 对象线：列表模板（工具条/统计列/搜索/分页/Export）+ 编辑器弹层（tabs/800px）
// + Campaign 整页分栏与 Create Flow 弹层。数据全部为脱敏 fixture。

type Row = Record<string, unknown>;

const ENTITY_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains)(\?[^/]*)?$/;
const ITEM_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains)\/([^/?]+)$/;

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function mockObjects(page: Page, seed: Partial<Record<string, Row[]>>) {
  const store: Record<string, Row[]> = {
    campaigns: [],
    offers: [],
    flows: [],
    landings: [],
    sources: [],
    networks: [],
    domains: [],
    ...Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, (v ?? []).map((r) => ({ ...r }))])),
  };

  await page.route("**/api/admin/auth/me**", (r) =>
    json(r, 200, { ok: true, sub: "admin", iat: 1, exp: 9999999999 })
  );

  await page.route(ITEM_RE, async (route) => {
    const parts = new URL(route.request().url()).pathname.split("/");
    const name = parts[3];
    const id = decodeURIComponent(parts[4]);
    const rows = store[name] ?? [];
    const idx = rows.findIndex((r) => String(r.id) === id);
    if (idx < 0) return json(route, 404, { ok: false, status: 404, error: "not found" });
    const method = route.request().method();
    if (method === "DELETE") {
      rows.splice(idx, 1);
      return json(route, 200, { ok: true, archived: true });
    }
    if (method === "PUT") {
      rows[idx] = { ...rows[idx], ...((await route.request().postDataJSON()) as Row) };
      return json(route, 200, { ok: true, row: rows[idx] });
    }
    return json(route, 200, { ok: true, row: rows[idx] });
  });

  await page.route(ENTITY_RE, async (route) => {
    const url = new URL(route.request().url());
    const name = url.pathname.split("/")[3];
    const rows = store[name] ?? (store[name] = []);
    if (route.request().method() === "POST") {
      const row = {
        id: `${name}-${rows.length + 1}`,
        created_at: "",
        updated_at: "",
        ...((await route.request().postDataJSON()) as Row),
      };
      rows.push(row);
      return json(route, 201, { ok: true, row });
    }
    // #24：桩按服务端语义处理 limit/offset/q/state/sort/order，返回过滤后总数。
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 100)));
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0));
    const text = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const state = url.searchParams.get("state") ?? "";
    const sort = url.searchParams.get("sort") ?? "created_at";
    const dir = url.searchParams.get("order") === "asc" ? 1 : -1;
    const searchKey = name === "domains" ? "hostname" : "name";
    const filtered = rows
      .filter((r) => (text ? String(r[searchKey] ?? "").toLowerCase().includes(text) : true))
      .filter((r) => (state ? String(r.state ?? r.status ?? "") === state : true))
      .slice()
      .sort((a, b) => {
        const av = a[sort] == null ? "" : String(a[sort]);
        const bv = b[sort] == null ? "" : String(b[sort]);
        return av === bv ? 0 : (av < bv ? -1 : 1) * dir;
      });
    return json(route, 200, {
      ok: true,
      limit,
      offset,
      total: filtered.length,
      rows: filtered.slice(offset, offset + limit),
    });
  });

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
  await expect(table.locator("thead th")).toHaveCount(13); // 复选框 + 12 列
  await expect(table.locator("thead")).toContainText("ROI (confirmed)");
  await expect(table.locator("tbody tr")).toHaveCount(25);
  await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 30");
  await expect(page.getByTestId("object-create")).toHaveText("Create");
  await expect(page.getByRole("button", { name: "Groups" })).toBeDisabled();

  const first = table.locator("tbody tr").first();
  await expect(first).toContainText("Campaign 01");
  await expect(first).toContainText("2"); // Flows
  await expect(first).toContainText("1,234");
  await expect(first).toContainText("$12.50");
  await expect(first).toContainText("300.00%");

  const search = page.getByTestId("object-list-campaigns").getByLabel("搜索");
  await search.fill("Campaign 30");
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await expect(page.getByTestId("page-range")).toHaveText("1 - 1 of 1");

  await search.fill("");
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(page.getByTestId("page-range")).toHaveText("26 - 30 of 30");

  // #24：表头排序走服务端（sort/order 进请求），排序后回到第 1 页。
  await table.locator("button[data-sort-key='name']").click();
  await expect(table.locator("th[aria-sort='ascending']")).toContainText("Name");
  await expect(table.locator("tbody tr").first()).toContainText("Campaign 01");
  await table.locator("button[data-sort-key='name']").click();
  await expect(table.locator("th[aria-sort='descending']")).toContainText("Name");
  await expect(table.locator("tbody tr").first()).toContainText("Campaign 30");
  await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 30");

  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("export").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("campaigns-24h.csv");
  expect(store.campaigns).toHaveLength(30);
  await expect(page.getByTestId("column-picker")).toBeVisible();
});

test("Campaign 编辑器：5 tabs + 右栏 Flows + Create Flow 弹层", async ({ page }) => {
  await mockObjects(page, {
    campaigns: [campaign(1)],
    flows: [],
  });
  await page.goto("/campaigns/c1");

  await expect(page.getByTestId("campaign-editor")).toBeVisible();
  for (const tab of ["General", "Tracking", "Parameters", "S2S postbacks", "Notes"]) {
    await expect(page.getByRole("button", { name: tab, exact: true })).toBeVisible();
  }
  await expect(page.getByText("There are no flows yet.")).toBeVisible();

  await page.getByRole("button", { name: "Create Flow", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create Flow" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Flow name").fill("Flow 1");
  await dialog.getByLabel("Offer ID").fill("o1");
  await dialog.getByRole("button", { name: "Apply" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("campaign-flows")).toContainText("Flow 1");
  await expect(page.getByTestId("campaign-flows")).toContainText("Regular");

  await page.getByRole("button", { name: "Tracking", exact: true }).click();
  await expect(page.getByTestId("tracking-link-button")).toBeVisible();
});

test("Offer 弹层：800px + tabs + Settings 字段；状态过滤生效", async ({ page }) => {
  await mockObjects(page, {
    offers: [
      { id: "o1", name: "Offer A", url: "https://a.example", currency: "USD", payout: 2, status: "active", notes: null },
      { id: "o2", name: "Offer B", url: "https://b.example", currency: "USD", payout: 3, status: "paused", notes: null },
    ],
  });
  await page.goto("/offers");

  await expect(page.getByTestId("entity-table").locator("thead th")).toHaveCount(11); // 复选框 + 10 列
  await page.getByLabel("All states").selectOption("paused");
  await expect(page.getByTestId("entity-table").locator("tbody tr")).toHaveCount(1);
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

test("Domains 列表：Add/6 列/域名链接/区间；Sources 过滤禁用", async ({ page }) => {
  await mockObjects(page, {
    domains: [{ id: "d1", hostname: "demo.example.com", campaign_id: null, is_primary: 1 }],
    sources: [{ id: "s1", name: "Source A", type: "manual", api_config: null }],
  });

  await page.goto("/domains");
  await expect(page.getByTestId("object-create")).toHaveText("Add");
  const domains = page.getByTestId("entity-table");
  await expect(domains.locator("thead th")).toHaveCount(7); // 复选框 + 6 列
  await expect(domains.locator("thead")).toContainText("Index page");
  await expect(page.getByRole("link", { name: "demo.example.com" })).toBeVisible();
  await expect(page.getByTestId("page-range")).toHaveText("1 - 1 of 1");

  await page.goto("/sources");
  await expect(page.getByLabel("All states")).toBeDisabled();
  await expect(page.getByTestId("entity-table")).toContainText("Source A");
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
