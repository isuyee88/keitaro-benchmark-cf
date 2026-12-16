import { test, expect, type Page, type Route } from "@playwright/test";

import {
  mockCampaignClickApiMetadata,
  mockNotificationsApi,
  mockOfferCapacityApi,
  mockSettingsApi,
  pickRelation,
} from "./helpers";

// F7 #3/#15–#21：对象编辑器字段补齐的 UI 契约。
// 数据为脱敏 fixture；SQL/校验语义由 src/routes/admin.test.ts 覆盖。

type Row = Record<string, unknown>;

const ENTITY_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)(\?[^/]*)?$/;
const ITEM_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)\/([^/?]+)$/;

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** 模板字段是就地搜索下拉：聚焦 → 输入过滤词 → 点选项（不是原生 select）。 */
async function pickTemplate(page: Page, label: string, query: string, option: RegExp, expectLabel: string) {
  const input = page.getByRole("combobox", { name: label });
  await input.click();
  await input.fill(query);
  await page.getByRole("option", { name: option }).click();
  await expect(input).toHaveValue(expectLabel);
}

async function mockEntities(page: Page, seed: Partial<Record<string, Row[]>>) {
  await mockNotificationsApi(page);
  await mockCampaignClickApiMetadata(page);
  await mockOfferCapacityApi(page);
  await page.route("**/api/admin/auth/me**", (route) =>
    json(route, 200, { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
  );
  const store: Record<string, Row[]> = {
    campaigns: [],
    offers: [],
    flows: [],
    landings: [],
    sources: [],
    networks: [],
    domains: [],
    groups: [],
    ...Object.fromEntries(
      Object.entries(seed).map(([k, v]) => [
        k,
        (v ?? []).map((r) => ({
          ...(k === "offers"
            ? { status: "active" }
            : k === "landings"
              ? { state: "active" }
              : k === "flows"
                ? { campaign_count: 1 }
                : {}),
          ...r,
        })),
      ]),
    ),
  };

  await page.route("**/api/admin/auth/me**", (r) =>
    json(r, 200, { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
  );

  await page.route(ITEM_RE, async (route) => {
    const parts = new URL(route.request().url()).pathname.split("/");
    const name = parts[3];
    const id = decodeURIComponent(parts[4]);
    const rows = store[name] ?? [];
    const idx = rows.findIndex((r) => String(r.id) === id);
    if (idx < 0) return json(route, 404, { ok: false, status: 404, error: "not found" });
    const method = route.request().method();
    if (method === "PUT") {
      const body = (await route.request().postDataJSON()) as Row;
      rows[idx] = {
        ...rows[idx],
        ...body,
        ...(name === "flows" && Array.isArray(body.rows) ? { schema_rows: body.rows } : {}),
      };
      return json(route, 200, { ok: true, row: rows[idx] });
    }
    return json(route, 200, { ok: true, row: rows[idx] });
  });

  const zipMeta: Record<string, { name: string; size: number; uploadedAt: string }> = {};
  await page.route("**/api/admin/landings/*/zip", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[4];
    if (route.request().method() === "POST") {
      zipMeta[id] = { name: "lp.zip", size: 4, uploadedAt: new Date().toISOString() };
      return json(route, 200, { ok: true, zip: zipMeta[id] });
    }
    return json(route, 200, { ok: true, zip: zipMeta[id] ?? null });
  });

  // #106-S1：flows 编辑页 tasksQ 探针（GET …/flows/:id/monitoring-tasks）——
  // 未 mock 会打真 preview → requireAdmin 401 → clearToken → /login 重定向拖垮既有用例。
  // 106-S1 专测内后注册的专用 handler 按 Playwright last-wins 覆盖本桩。
  await page.route("**/api/admin/flows/*/monitoring-tasks**", async (route) => {
    if (route.request().method() === "GET") return json(route, 200, { ok: true, tasks: [] });
  });

  await page.route(ENTITY_RE, async (route) => {
    const name = new URL(route.request().url()).pathname.split("/")[3];
    const rows = store[name] ?? (store[name] = []);
    if (route.request().method() === "POST") {
      const body = (await route.request().postDataJSON()) as Row;
      if (name === "flows") {
        // Inline Schema cases create no tasks; nonempty drafts use the dedicated Monitoring fixture.
        if (!Array.isArray(body.monitoring_tasks) || body.monitoring_tasks.length !== 0)
          return json(route, 501, { ok: false, error: "This fixture only supports Flow creation without tasks" });
        const numericIds = rows.map((row) => Number(row.id)).filter((id) => Number.isSafeInteger(id) && id > 0);
        const { create_request_id: _requestId, monitoring_tasks: _tasks, ...fields } = body;
        const row = { ...fields, id: String(Math.max(0, ...numericIds) + 1) };
        rows.push(row);
        return json(route, 201, { ok: true, row, monitoring_tasks: [] });
      }
      const row = { id: `${name}-${rows.length + 1}`, ...body };
      rows.push(row);
      return json(route, 201, { ok: true, row });
    }
    return json(route, 200, { ok: true, limit: 200, offset: 0, rows });
  });

  await page.route("**/api/report/networks**", (route) => json(route, 200, { ok: true, rows: [] }));
  await page.route("**/api/report/over**", (route) => json(route, 200, { ok: true, rows: [] }));
  await page.route("**/api/report/group**", (route) => json(route, 200, { ok: true, rows: [] }));
  // Source/Network 的 template 字段是就地搜索下拉，选项来自 settings 模板库。
  await mockSettingsApi(page);

  return store;
}

for (const target of [
  { entity: "offers", label: "Offer name", extra: { url: "https://example.test", daily_cap: null } },
  { entity: "sources", label: "Name", extra: { type: "manual" } },
]) {
  test(`#207 ${target.entity} reopens saved detail without reverting the previous edit`, async ({ page }) => {
    const store = await mockEntities(page, {
      [target.entity]: [{ id: "cache-1", name: "Before edit", status: "paused", ...target.extra }],
    });
    await page.goto(`/${target.entity}/cache-1`);
    await expect(page.getByLabel(target.label, { exact: true })).toHaveValue("Before edit");
    await page.getByLabel(target.label, { exact: true }).fill("After edit");
    if (target.entity === "offers") await page.getByLabel("Daily cap").fill("0");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("link", { name: "After edit", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "After edit", exact: true }).click();
    await expect(page.getByLabel(target.label, { exact: true })).toHaveValue("After edit");
    if (target.entity === "offers") await expect(page.getByLabel("Daily cap")).toHaveValue("0");
    await page.getByLabel(target.label, { exact: true }).fill("Second edit");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("link", { name: "Second edit", exact: true })).toBeVisible();
    expect(store[target.entity][0].name).toBe("Second edit");
    if (target.entity === "offers") expect(store.offers[0].daily_cap).toBe(0);
  });
}

test("#209 Flow reopens complete schema after a partial mutation response", async ({ page }) => {
  const store = await mockEntities(page, {
    campaigns: [{ id: "c1", name: "Campaign" }],
    offers: [{ id: "o1", name: "Offer", url: "https://example.test" }],
    flows: [
      {
        id: "f-cache",
        name: "Flow schema",
        campaign_id: "c1",
        state: "inactive",
        schema_rows: [{ landing_id: null, offer_id: "o1", weight: 70, position: 0 }],
      },
    ],
  });
  await page.route("**/api/admin/flows/f-cache", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as Row;
      const { schema_rows: _oldRows, ...previous } = store.flows[0];
      const row = { ...previous, ...body };
      store.flows[0] = { ...row, schema_rows: body.rows };
      return json(route, 200, { ok: true, row });
    }
    return json(route, 200, { ok: true, row: store.flows[0] });
  });
  await page.goto("/flows/f-cache");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByLabel("Row 1 weight")).toHaveValue("70");
  await page.getByLabel("Row 1 weight").fill("30");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("entity-modal")).toHaveCount(0);
  await page.getByRole("link", { name: "Flow schema", exact: true }).click();
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByLabel("Row 1 weight")).toHaveValue("30");
  await expect(page.getByLabel("Row 1 offer")).toHaveValue("Offer");
});

test("#209 reopening stale detail waits for refresh before allowing edits", async ({ page }) => {
  const store = await mockEntities(page, {
    offers: [{ id: "delayed", name: "Before edit", url: "https://example.test", status: "paused" }],
  });
  let releaseDetail: (() => void) | undefined;
  await page.route("**/api/admin/offers/delayed", async (route) => {
    if (route.request().method() === "PUT") {
      store.offers[0] = { ...store.offers[0], ...route.request().postDataJSON() };
      return json(route, 200, { ok: true, row: store.offers[0] });
    }
    if (store.offers[0].name === "After edit") {
      await new Promise<void>((resolve) => {
        releaseDetail = resolve;
      });
    }
    return json(route, 200, { ok: true, row: store.offers[0] });
  });
  await page.goto("/offers/delayed");
  await page.getByLabel("Offer name", { exact: true }).fill("After edit");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("link", { name: "After edit", exact: true }).click();
  try {
    await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Offer name", { exact: true })).toHaveCount(0);
  } finally {
    releaseDetail?.();
  }
  await expect(page.getByLabel("Offer name", { exact: true })).toHaveValue("After edit");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});

test("#15 Campaign General/Parameters/S2S 保存后刷新仍在", async ({ page }) => {
  const store = await mockEntities(page, {
    campaigns: [{ id: "c1", name: "Campaign 1", state: "active", default_offer_id: null }],
    groups: [{ id: "g1", name: "Group A" }],
    domains: [{ id: "dom-1", hostname: "campaign.example.test" }],
    sources: [{ id: "fb-ads", name: "Facebook Ads" }],
  });
  await page.goto("/campaigns/c1");

  await pickRelation(page, "域名", "campaign.example.test");
  await page.getByLabel("别名").fill("cmp-alias");
  await pickRelation(page, "分组", "Group A");
  await pickRelation(page, "流量来源", "Facebook Ads");
  const rotation = page.getByLabel("Flow 轮换", { exact: true });
  await expect(rotation).toHaveValue("weighted");
  await expect(rotation.locator("option")).toHaveText([
    "Weight-based",
    "Position-based (first match)",
    "Random (equal weight)",
  ]);
  await rotation.selectOption({ label: "Random (equal weight)" });
  await expect(rotation).toHaveValue("random");
  await page.getByLabel("成本模式").selectOption("cpa");
  await page.getByLabel("成本", { exact: true }).fill("12.5");

  await page.getByRole("button", { name: "Parameters", exact: true }).click();
  await page.getByRole("button", { name: "Add Parameter" }).click();
  await page.getByLabel("Parameter name 1").fill("utm_source");
  await page.getByLabel("Parameter value 1").fill("fb");

  // #72：S2S postbacks 结构化行——URL + Method select + Statuses 多选 + 参数矩阵预置位。
  await page.getByRole("button", { name: "S2S postbacks", exact: true }).click();
  await page.getByRole("button", { name: "Add S2S postback" }).click();
  await page.getByLabel("S2S postback name 1").fill("approved");
  await page.getByLabel("S2S postback URL 1").fill("https://post.example/cb");
  await page.getByLabel("S2S postback Method 1").selectOption("POST");
  await page.getByLabel("S2S postback 1 statuses").getByRole("button", { name: "sale", exact: true }).click();
  await page.getByLabel("S2S postback 1 statuses").getByRole("button", { name: "lead", exact: true }).click();
  // Add row 已自动展开参数矩阵（对齐 Keitaro：Add a postback 时参数区直接可见），无需再点 Toggle。
  await page.getByRole("button", { name: "Keyword", exact: true }).click();
  await page.getByRole("button", { name: "Cost", exact: true }).click();
  await page.getByLabel("S2S postback param value 1.1").fill("{keyword}");
  await page.getByLabel("S2S postback param value 1.2").fill("{cost}");

  const [campaignWrite] = await Promise.all([
    page.waitForRequest(
      (request) => request.method() === "PUT" && new URL(request.url()).pathname === "/api/admin/campaigns/c1",
    ),
    page.getByTestId("entity-form-submit").click(),
  ]);
  expect(campaignWrite.postDataJSON().flow_rotation).toBe("random");
  await expect.poll(() => store.campaigns[0]?.alias).toBe("cmp-alias");

  const saved = store.campaigns.find((r) => r.id === "c1")!;
  expect(saved).toMatchObject({
    domain_id: "dom-1",
    alias: "cmp-alias",
    group_name: "Group A",
    default_source_id: "fb-ads",
    flow_rotation: "random",
    cost_model: "cpa",
    cost: 12.5,
  });
  expect(JSON.parse(String(saved.parameters))).toEqual([{ name: "utm_source", value: "fb" }]);
  // #72：扩展键持久化——GET 默认不写键（省字节），POST/非空 statuses/非空 params 才落 JSON。
  expect(JSON.parse(String(saved.s2s_postbacks))).toEqual([
    {
      name: "approved",
      value: "https://post.example/cb",
      method: "POST",
      statuses: ["sale", "lead"],
      params: [
        { name: "Keyword", value: "{keyword}" },
        { name: "Cost", value: "{cost}" },
      ],
    },
  ]);

  await page.reload();
  await expect(page.getByLabel("域名")).toHaveValue("campaign.example.test");
  await expect(page.getByLabel("别名")).toHaveValue("cmp-alias");
  await expect(page.getByLabel("Flow 轮换")).toHaveValue("random");
  await expect(page.getByLabel("Flow 轮换").locator("option:checked")).toHaveText("Random (equal weight)");
  await expect(page.getByLabel("成本", { exact: true })).toHaveValue("12.5");

  // #72：reload 后 Method/Statuses/参数矩阵回读一致。
  await page.getByRole("button", { name: "S2S postbacks", exact: true }).click();
  await expect(page.getByLabel("S2S postback URL 1")).toHaveValue("https://post.example/cb");
  await expect(page.getByLabel("S2S postback Method 1")).toHaveValue("POST");
  await expect(
    page.getByLabel("S2S postback 1 statuses").getByRole("button", { name: "sale", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByLabel("S2S postback 1 statuses").getByRole("button", { name: "lead", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Toggle S2S postback 1 params" }).click();
  await expect(page.getByLabel("S2S postback param name 1.1")).toHaveValue("Keyword");
  await expect(page.getByLabel("S2S postback param value 1.1")).toHaveValue("{keyword}");
  await expect(page.getByLabel("S2S postback param name 1.2")).toHaveValue("Cost");
  await expect(page.getByLabel("S2S postback param value 1.2")).toHaveValue("{cost}");
});

test("#16 Offer Settings/Values 与 #18/#19 Source/Network 字段保存后读回", async ({ page }) => {
  const store = await mockEntities(page, {
    offers: [
      { id: "o1", name: "Offer 1", url: "https://offer.example/o", currency: "USD", payout: 5, status: "active" },
    ],
    sources: [{ id: "s1", name: "Source 1", type: "manual" }],
    networks: [{ id: "n1", name: "Network 1", status: "active" }],
    groups: [{ id: "g1", name: "Group O" }],
  });

  await page.goto("/offers/o1");
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  await pickRelation(page, "Group", "Group O");
  await pickRelation(page, "Affiliate network ID", "Network 1");
  await expect(page.getByLabel("Redirect type")).toHaveCount(0);
  await page.getByLabel("Offer type").selectOption("redirect");
  const redirect = page.getByLabel("Redirect type", { exact: true });
  await expect(redirect).toBeVisible();
  await expect(redirect).toHaveValue("302");
  await expect(redirect.locator("option")).toHaveText([
    "HTTP 301 — Permanent redirect",
    "HTTP 302 — Temporary redirect",
    "HTML meta refresh",
    "JavaScript redirect",
    "REMOTE — resolve next URL from remote page",
    "FormSubmit — auto-submitting POST form",
    "CURL — show page without redirect",
  ]);
  await redirect.selectOption({ label: "HTTP 301 — Permanent redirect" });
  await expect(redirect).toHaveValue("301");
  await page.getByRole("button", { name: "Add Setting" }).click();
  await page.getByLabel("Setting name 1").fill("use_https");
  await page.getByLabel("Setting value 1").fill("1");
  await page.getByRole("button", { name: "Values", exact: true }).click();
  await page.getByRole("button", { name: "Add Value" }).click();
  await page.getByLabel("Value name 1").fill("payout");
  await page.getByLabel("Value value 1").fill("3.5");
  const [offerWrite] = await Promise.all([
    page.waitForRequest(
      (request) => request.method() === "PUT" && new URL(request.url()).pathname === "/api/admin/offers/o1",
    ),
    page.getByRole("button", { name: "Save", exact: true }).click(),
  ]);
  expect(offerWrite.postDataJSON().redirect_type).toBe("301");
  // #1148：整页编辑器编辑保存后停留（仅 isNew 返回列表）；断言仍在编辑器路由。
  await expect(page).toHaveURL(/\/offers\/[^/]+$/);
  expect(store.offers[0].redirect_type).toBe("301");

  await page.goto("/offers/o1");
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Group")).toHaveValue("Group O");
  await expect(page.getByLabel("Redirect type")).toHaveValue("301");
  await expect(page.getByLabel("Redirect type").locator("option:checked")).toHaveText("HTTP 301 — Permanent redirect");
  await expect(page.getByLabel("Setting name 1")).toHaveValue("use_https");

  await page.goto("/sources/s1");
  await pickTemplate(page, "From template", "roller", /RollerAds/, "RollerAds");
  // 选模板即套用其槽位参数（fixture: cost / src_clid / campaignid）。
  await expect(page.getByLabel("Parameter name 1")).toHaveValue("cost");
  await expect(page.getByLabel("Parameter value 3")).toHaveValue("campaignid");
  await page.getByLabel("Traffic loss (%)").fill("12.5");
  await page.getByLabel("S2S postback URL").fill("https://track.example/s2s");
  await page.getByRole("button", { name: "Add Parameter" }).click();
  await page.getByLabel("Parameter name 4").fill("account");
  await page.getByLabel("Parameter value 4").fill("ref-1");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/sources$/);
  expect(store.sources[0]).toMatchObject({
    template: "rollerads",
    traffic_loss: 12.5,
    s2s_postback: "https://track.example/s2s",
  });
  expect(JSON.parse(String(store.sources[0].api_config))).toHaveLength(4);

  // #68：Source 参数行 reload 读回——再开编辑器，4 行 key-value 还原（含模板带出的 3 行 + 手加 1 行）。
  await page.goto("/sources/s1");
  await expect(page.getByLabel("Parameter name 1")).toHaveValue("cost");
  await expect(page.getByLabel("Parameter name 4")).toHaveValue("account");
  await expect(page.getByLabel("Parameter value 4")).toHaveValue("ref-1");
  await expect(page.getByLabel("From template")).toHaveValue("RollerAds");
  await expect(page.getByLabel("Traffic loss (%)")).toHaveValue("12.5");

  await page.goto("/networks/n1");
  await pickTemplate(page, "Template", "mobi", /MOBIPIUM/, "MOBIPIUM");
  // 联盟模板只带出 autoClickId 参数（fixture: trk=trk={mc_click_id}）。
  await expect(page.getByLabel("Offer parameter name 1")).toHaveValue("trk");
  await page.getByLabel("Postback URL").fill("https://net.example/postback");
  await page.getByRole("button", { name: "Add Offer parameter" }).click();
  await page.getByLabel("Offer parameter name 2").fill("aff_sub");
  await page.getByLabel("Offer parameter value 2").fill("{click_id}");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/networks$/);
  expect(store.networks[0]).toMatchObject({ template: "mobipium", postback_url: "https://net.example/postback" });

  // #68：Network Offer parameter 行 reload 读回——模板 autoClickId 1 行 + 手加 1 行还原。
  await page.goto("/networks/n1");
  await expect(page.getByLabel("Offer parameter name 1")).toHaveValue("trk");
  await expect(page.getByLabel("Offer parameter name 2")).toHaveValue("aff_sub");
  await expect(page.getByLabel("Offer parameter value 2")).toHaveValue("{click_id}");
  await expect(page.getByLabel("Template")).toHaveValue("MOBIPIUM");
  await expect(page.getByLabel("Postback URL")).toHaveValue("https://net.example/postback");

  await page.goto("/networks");
  await expect(page.getByTestId("network-metrics-note")).toBeVisible();
});

test("#17 Flow Schema/Monitoring/Notes 保存后读回", async ({ page }) => {
  const store = await mockEntities(page, {
    flows: [
      { id: "f1", name: "Flow 1", campaign_id: "c1", is_default: 0, state: "active", collect_clicks: 1, monitoring: 0 },
    ],
  });
  await page.goto("/flows/f1");

  await page.getByLabel("Collect clicks").uncheck();
  await page.getByLabel("Position").fill("7");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByTestId("advanced-legacy-delivery-toggle").click();
  await page.getByLabel("Legacy delivery").selectOption("preload");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  await page.getByRole("checkbox", { name: "Monitoring", exact: true }).check();
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await page.getByLabel("Notes").fill("flow note");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows$/);

  expect(store.flows[0]).toMatchObject({
    collect_clicks: 0,
    position: 7,
    schema_type: "preload",
    monitoring: 1,
    notes: "flow note",
  });

  await page.goto("/flows/f1");
  await expect(page.getByLabel("Collect clicks")).not.toBeChecked();
  await expect(page.getByLabel("Position")).toHaveValue("7");
});

// #73：Flow 编辑器 tabs——Filters 结构化编辑器（Add filter/AND·OR/存量 JSON 读入）、
// Schema rotation 面板骨架、Monitoring 任务空态、Forced 三态 radio。
test("#73 Flow 编辑器：Filters 结构化行编辑 + rotation 面板 + Monitoring 空态", async ({ page }) => {
  const store = await mockEntities(page, {
    offers: [{ id: "o1", name: "Offer A", url: "https://a.example", campaign_id: "c1" }],
    landings: [{ id: "l1", name: "Landing A", campaign_id: "c1" }],
    flows: [
      {
        id: "f1",
        name: "Flow 1",
        campaign_id: "c1",
        offer_id: "o1",
        landing_id: "l1",
        is_default: 2,
        state: "active",
        weight: 100,
        position: 0,
        collect_clicks: 1,
        schema_type: "redirect",
        monitoring: 0,
        // 存量 4 维 JSON：兼容读入结构化行，保存回 JSON。
        filters: '{"country":["US","DE"]}',
        notes: null,
        // #104-S1：GET /:id 附带 schema_rows（flow_schema_rows 快照）。
        schema_rows: [{ landing_id: "l1", offer_id: "o1", weight: 100, position: 0 }],
      },
    ],
  });
  await page.goto("/flows/f1");

  await expect(page.getByLabel("Offer", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  // Targets live in the selected Schema panel.
  await expect(page.getByLabel("Offer", { exact: true })).toBeVisible();

  // Filters tab：存量 country JSON → 结构化行。
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const editor = page.getByTestId("flow-filters-editor");
  await expect(editor).toBeVisible();
  await expect(page.getByLabel("Filter type 1")).toHaveValue("country");
  await expect(page.getByLabel("Filter values 1")).toHaveValue("US, DE");

  // Flow v2 permits repeated types; a new row uses the default country type.
  await page.getByTestId("flow-filters-add").click();
  await expect(page.getByLabel("Filter type 2")).toHaveValue("country");
  await page.getByLabel("Filter type 2").selectOption("keyword");
  await page.getByLabel("Filter values 2").fill("vpn");
  // Logical relation AND/OR 切换。
  await page.getByTestId("flow-filters-mode-or").click();
  await expect(page.getByTestId("flow-filters-mode-or")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("flow-filters-mode-and").click();

  // Uniqueness 行：IS/IS NOT 下拉（#138 per-row mode）选 IS NOT。
  await page.getByTestId("flow-filters-add").click();
  await page.getByLabel("Filter type 3").selectOption("uniqueness");
  await page.getByLabel("Filter mode 3").selectOption("reject");

  // Schema tab：rotation 面板可见，#104-S1 多行编辑器读入存量行。
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByTestId("flow-rotation-panel")).toBeVisible();
  await expect(page.getByTestId("flow-rows-editor")).toBeVisible();
  await expect(page.getByLabel("Row 1 landing")).toHaveValue("Landing A");
  await expect(page.getByLabel("Row 1 offer")).toHaveValue("Offer A");
  await expect(page.getByLabel("Row 1 weight")).toHaveValue("100");
  await expect(page.getByTestId("flow-rotation-panel")).toContainText("Direct URL");

  // Monitoring tab：任务空态文案。
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  await expect(page.getByTestId("flow-monitoring-empty")).toHaveText("There are no tasks for monitoring yet.");

  // Forced radio 选中（is_default=2 读入）。
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await expect(page.getByTestId("flow-type-forced")).toBeChecked();

  // Save → 提交 is_default=2 + v2 rows（显式 IS_NOT，重复类型保持独立）。
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows$/);
  expect(store.flows[0]).toMatchObject({ is_default: 2 });
  const saved = JSON.parse(String(store.flows[0].filters));
  expect(saved).toMatchObject({
    version: 2,
    mode: "AND",
    rows: [
      { type: "country", values: ["US", "DE"], mode: "IS" },
      { type: "keyword", values: ["vpn"], mode: "IS" },
      { type: "uniqueness", values: ["true"], mode: "IS_NOT" },
    ],
  });

  // 读回：结构化行与 mode 一致。
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByLabel("Filter type 1")).toHaveValue("country");
  await expect(page.getByLabel("Filter type 3")).toHaveValue("uniqueness");
  await expect(page.getByTestId("flow-filters-mode-and")).toHaveAttribute("aria-pressed", "true");
});

// #142：Country 过滤器 Insert from a list —— 所选 geo profile 展开进 values（并集），
// 保存后 v2 rows 含展开集（该测试的投影使用合法 ISO2 国家码）。
test("#142 Flow Country 过滤器 Insert from a list（geo profile 展开进 filters JSON）", async ({ page }) => {
  const settingsReads: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/admin/settings") settingsReads.push(request.url());
  });
  const store = await mockEntities(page, {
    flows: [
      {
        id: "f2",
        name: "Flow Geo",
        campaign_id: "c1",
        offer_id: "o1",
        landing_id: null,
        is_default: 0,
        state: "active",
        weight: 100,
        position: 0,
        collect_clicks: 1,
        schema_type: "redirect",
        monitoring: 0,
        filters: '{"country":["FR"]}',
        notes: null,
      },
    ],
  });
  await page.route("**/api/runtime/geo-profiles", (route) =>
    route.fulfill({
      json: {
        ok: true,
        items: [{ id: "usa-canada", name: "USA and Canada", countries: ["US", "CA"] }],
      },
    }),
  );
  await page.goto("/flows/f2");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByLabel("Filter values 1")).toHaveValue("FR");
  // Insert from a list → usa-canada 展开并入（FR 保留，并集去重）。
  await page.getByLabel("Insert from a list 1").selectOption("usa-canada");
  await expect(page.getByLabel("Filter values 1")).toHaveValue("FR, US, CA");
  expect(settingsReads).toHaveLength(0);
  // #138：per-row IS NOT（非 uniqueness 维）→ v2 row mode。
  await page.getByLabel("Filter mode 1").selectOption("reject");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows$/);
  const saved = JSON.parse(String(store.flows[0].filters));
  expect(saved).toMatchObject({ version: 2, rows: [{ type: "country", values: ["FR", "US", "CA"], mode: "IS_NOT" }] });
  // 回显：重开后 IS NOT 不丢（否则再保存静默翻回 accept）。
  await page.goto("/flows/f2");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByLabel("Filter values 1")).toHaveValue("FR, US, CA");
  await expect(page.getByLabel("Filter mode 1")).toHaveValue("reject");
});

async function mockGeoProfileFlow(page: Page) {
  await mockEntities(page, {
    flows: [
      {
        id: "253",
        name: "Geo filter fixture",
        campaign_id: "1",
        state: "inactive",
        schema_type: "redirect",
        filters: '{"country":["FR"],"__mode":"OR","__negate":["country"]}',
      },
    ],
  });
  const settings = await mockSettingsApi(page);
  const control = {
    status: 200,
    body: undefined as unknown,
    hold: false,
    held: [] as Route[],
    calls: 0,
    settingsReads: [] as string[],
  };
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/admin/settings") control.settingsReads.push(request.url());
  });
  await page.route("**/api/runtime/geo-profiles", async (route) => {
    control.calls++;
    if (control.hold) {
      control.held.push(route);
      return;
    }
    return json(
      route,
      control.status,
      control.body === undefined ? { ok: true, items: settings.data.settings.geo_profiles.items } : control.body,
    );
  });
  return { control, settings };
}

test("#253 Geo profile loading is explicit and leaves manual filters intact", async ({ page }) => {
  const { control } = await mockGeoProfileFlow(page);
  control.hold = true;
  await page.goto("/flows/253");
  expect(control.calls).toBe(0);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByTestId("flow-filters-editor").getByRole("status")).toContainText("Loading Geo profiles");
  await expect(page.getByLabel("Filter values 1")).toHaveValue("FR");
  await page.getByLabel("Filter values 1").fill("FR, DE");
  await expect.poll(() => control.held.length).toBe(1);
  await control.held[0].fulfill({ json: { ok: true, items: [] } });
  await expect(page.getByTestId("flow-filters-editor").getByRole("status")).toContainText("No Geo profiles available");
  await expect(page.getByLabel("Filter values 1")).toHaveValue("FR, DE");
  await expect(page.getByLabel("Filter mode 1")).toHaveValue("reject");
  expect(control.settingsReads).toHaveLength(0);
});

for (const failure of ["service", "null", "empty"] as const) {
  test(`#253 Geo profile ${failure} state preserves manual country editing without Settings fallback`, async ({
    page,
  }) => {
    const { control } = await mockGeoProfileFlow(page);
    control.status = failure === "service" ? 503 : 200;
    control.body =
      failure === "service"
        ? { ok: false, error: "Unavailable" }
        : { ok: true, items: failure === "empty" ? [] : null };
    await page.goto("/flows/253");
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    const editor = page.getByTestId("flow-filters-editor");
    if (failure === "empty") await expect(editor.getByRole("status")).toContainText("No Geo profiles available");
    else await expect(editor.getByRole("alert")).toContainText("Geo profiles could not be loaded");
    await expect(page.getByLabel("Insert from a list 1")).toHaveCount(0);
    await page.getByLabel("Filter values 1").fill("FR, CH");
    await expect(page.getByLabel("Filter values 1")).toHaveValue("FR, CH");
    await expect(page.getByLabel("Filter mode 1")).toHaveValue("reject");
    expect(control.calls).toBe(1);
    expect(control.settingsReads).toHaveLength(0);
    if (failure === "service") {
      control.status = 200;
      control.body = { ok: true, items: [{ id: "ch", name: "Swiss", countries: ["CH", "DE"] }] };
      await editor.getByRole("button", { name: "Reload Geo profiles" }).click();
      await page.getByLabel("Insert from a list 1").selectOption("ch");
      await expect(page.getByLabel("Filter values 1")).toHaveValue("FR, CH, DE");
      expect(control.calls).toBe(2);
    }
  });
}

test("#253 saving Geo profiles invalidates the narrow projection within the same SPA session", async ({ page }) => {
  const { control } = await mockGeoProfileFlow(page);
  await page.goto("/flows/253");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByLabel("Insert from a list 1")).toContainText("USA and Canada");
  expect(control.calls).toBe(1);
  expect(control.settingsReads).toHaveLength(0);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByTestId("app-nav-maintenance").click();
  await page.getByTestId("app-sidebar").locator('a[href="/maintenance/geo-profiles"]').click();
  await page.getByTestId("geo-profile-create").click();
  const dialog = page.getByRole("dialog", { name: "Geo profile" });
  await dialog.getByLabel("Name", { exact: true }).fill("Fresh DACH");
  await dialog.getByLabel("Countries", { exact: true }).selectOption(["DE", "AT", "CH"]);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const beforeReturn = control.settingsReads.length;
  await page.goBack();
  await page.getByRole("link", { name: "Geo filter fixture", exact: true }).click();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByLabel("Insert from a list 1")).toContainText("Fresh DACH");
  expect(control.calls).toBe(2);
  expect(control.settingsReads.length).toBe(beforeReturn);
});

// #138：新增过滤器类型可保存——sourceid/subid 键须过服务端小写白名单（camelCase 即 400）。
test("#138 新过滤器类型保存：Traffic source / Sub ID / Limit clicks 落 filters JSON", async ({ page }) => {
  const store = await mockEntities(page, {
    flows: [
      {
        id: "f3",
        name: "Flow NewTypes",
        campaign_id: "c1",
        offer_id: "o1",
        landing_id: null,
        is_default: 0,
        state: "active",
        weight: 100,
        position: 0,
        collect_clicks: 1,
        schema_type: "redirect",
        monitoring: 0,
        filters: '{"country":["US"]}',
        notes: null,
      },
    ],
  });
  await page.goto("/flows/f3");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Filter type 1").selectOption("sourceid");
  await page.getByLabel("Filter values 1").fill("fb");
  await page.getByTestId("flow-filters-add").click();
  await page.getByLabel("Filter type 2").selectOption("subid");
  await page.getByLabel("Filter values 2").fill("s-1");
  await page.getByTestId("flow-filters-add").click();
  await page.getByLabel("Filter type 3").selectOption("limit_clicks");
  await page.getByLabel("Filter values 3").fill("1000");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows$/);
  const saved = JSON.parse(String(store.flows[0].filters));
  expect(saved).toMatchObject({
    version: 2,
    mode: "AND",
    rows: [
      { type: "sourceid", values: ["fb"] },
      { type: "subid", values: ["s-1"] },
      { type: "limit_clicks", values: ["1000"], window: "rolling_24h" },
    ],
  });
  expect(saved.rows.some((row: { type: string }) => row.type === "country")).toBe(false);
});

// #104-S1：Flow 多行 rotation——编辑器增删行 + Save 提交 rows 键（空数组=清行），
// 读回经 schema_rows 回显。分流抽签语义由 click.test.ts 覆盖，此处保 UI 契约。
test("#104-S1 Flow 多行 rotation 编辑与保存回读", async ({ page }) => {
  const store = await mockEntities(page, {
    offers: [{ id: "o1", name: "Offer A", url: "https://a.example", campaign_id: "c1" }],
    landings: [{ id: "l1", name: "Landing A", campaign_id: "c1" }],
    flows: [
      {
        id: "f1",
        name: "Flow Rows",
        campaign_id: "c1",
        offer_id: "o1",
        landing_id: null,
        is_default: 0,
        state: "active",
        weight: 100,
        position: 0,
        collect_clicks: 1,
        schema_type: "redirect",
        monitoring: 0,
        filters: null,
        notes: null,
        schema_rows: [{ landing_id: "l1", offer_id: "o1", weight: 70, position: 0 }],
      },
    ],
  });
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Schema", exact: true }).click();

  const editor = page.getByTestId("flow-rows-editor");
  await expect(editor).toBeVisible();
  await expect(page.getByLabel("Row 1 landing")).toHaveValue("Landing A");
  await expect(page.getByLabel("Row 1 weight")).toHaveValue("70");

  // Add rotation row → 第二行（weight 100、position 按行序），改 landing 留空=继承 flow 顶层。
  await page.getByRole("button", { name: "Add rotation row" }).click();
  await expect(page.getByLabel("Row 2 weight")).toHaveValue("100");
  await pickRelation(page, "Row 2 offer", "Offer A");
  await page.getByLabel("Row 2 weight").fill("30");

  // Remove row 1 → 剩余行重排为 Row 1（原第 2 行）。
  await page.getByRole("button", { name: "Remove row 1" }).click();
  await expect(page.getByLabel("Row 1 offer")).toHaveValue("Offer A");
  await expect(page.getByLabel("Row 1 weight")).toHaveValue("30");

  // 保存 → PUT body 含 rows 键（整组替换口径）。position=1 是原行序（删除不重排，后端按 position 排序）。
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows$/);
  expect(Array.isArray(store.flows[0].rows)).toBe(true);
  expect(store.flows[0].rows).toEqual([{ landing_id: null, offer_id: "o1", weight: 30, position: 1 }]);
});

// #104-S2：Flow Direct URL——无 rows 时可存 https URL 并随 PUT 提交；与 rows 并存时互斥拦截。
test("#104-S2 Flow Schema 显式切换 Direct URL 后清空 inactive targets", async ({ page }) => {
  // 1) 无 rows 的 flow：填 Direct URL → 保存 → body 携带 direct_url。
  const store = await mockEntities(page, {
    flows: [
      {
        id: "f1",
        name: "Flow Direct",
        campaign_id: "c1",
        offer_id: "o1",
        landing_id: null,
        is_default: 0,
        state: "active",
        weight: 100,
        position: 0,
        collect_clicks: 1,
        schema_type: "redirect",
        direct_url: null,
        monitoring: 0,
        filters: null,
        notes: null,
      },
    ],
  });
  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByRole("radio", { name: "Direct URL", exact: true }).check();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await expect(page.getByLabel("Offer", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Landing", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await expect(page.getByLabel("Offer", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Landing", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByTestId("flow-direct-url").fill("https://d.example/x");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows$/);
  expect(store.flows[0].direct_url).toBe("https://d.example/x");
  expect(store.flows[0]).toMatchObject({ rows: [], action_type: null, offer_id: null, landing_id: null });

  // Switching modes clears incompatible targets immediately, before a successful save can hide the conflict.
  const store2 = await mockEntities(page, {
    flows: [
      {
        id: "f2",
        name: "Flow Mutex",
        campaign_id: "c1",
        offer_id: "o1",
        landing_id: null,
        is_default: 0,
        state: "active",
        weight: 100,
        position: 0,
        collect_clicks: 1,
        schema_type: "redirect",
        direct_url: null,
        monitoring: 0,
        filters: null,
        notes: null,
        schema_rows: [{ landing_id: null, offer_id: "o1", weight: 100, position: 0 }],
      },
    ],
  });
  await page.goto("/flows/f2");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  const saveBtn = page.getByRole("button", { name: "Save", exact: true });
  await expect(saveBtn).toBeEnabled();

  await page.getByRole("radio", { name: "Direct URL", exact: true }).check();
  await expect(saveBtn).toBeDisabled();
  await page.getByTestId("flow-direct-url").fill("https://d.example/y");
  await page.getByRole("radio", { name: "Landing pages & offers", exact: true }).check();
  await expect(page.getByLabel("Row 1 offer")).toHaveCount(0);
  await expect(page.getByLabel("Offer", { exact: true })).toHaveValue("");
  expect(store2.flows[0].direct_url).toBe(null);
  await page.getByRole("radio", { name: "Direct URL", exact: true }).check();
  await expect(page.getByTestId("flow-direct-url")).toHaveValue("");
  await expect(page.getByLabel("Offer", { exact: true })).toHaveCount(0);
  await expect(saveBtn).toBeDisabled();
  await page.getByTestId("flow-direct-url").fill("https://d.example/y");
  await expect(saveBtn).toBeEnabled();
  await saveBtn.click();
  await expect(page).toHaveURL(/\/flows$/);
  expect(store2.flows[0]).toMatchObject({ rows: [], direct_url: "https://d.example/y", action_type: null });
  await page.goto("/flows/f2");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByRole("radio", { name: "Direct URL", exact: true })).toBeChecked();
  await expect(page.getByTestId("flow-rows-editor")).toHaveCount(0);
});

// #104-S3：Flow Action——选 show_html 出 payload 文本域、保存回读；do_nothing 无 payload 框。
test("#299 #104-S3 Flow Action readable labels preserve values and payload", async ({ page }) => {
  const store = await mockEntities(page, {
    flows: [
      {
        id: "f3",
        name: "Flow Action",
        campaign_id: "c1",
        offer_id: "o1",
        landing_id: null,
        is_default: 0,
        state: "active",
        weight: 100,
        position: 0,
        collect_clicks: 1,
        schema_type: "redirect",
        direct_url: null,
        action_type: null,
        action_payload: null,
        monitoring: 0,
        filters: null,
        notes: null,
      },
    ],
  });
  await page.goto("/flows/f3");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await page.getByRole("radio", { name: "Action", exact: true }).check();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  // 默认无 action → payload 框不存在；选 do_nothing 也不出现。
  const typeSel = page.getByTestId("flow-action-type");
  await expect(typeSel.locator("option")).toHaveText([
    "Choose an Action",
    "Show as text",
    "Show as HTML",
    "404 NotFound",
    "Do nothing",
    "Send to campaign",
  ]);
  expect(
    await typeSel.locator("option").evaluateAll((options) => options.map((option) => option.getAttribute("value"))),
  ).toEqual(["", "show_text", "show_html", "show_404", "do_nothing", "send_to_campaign"]);
  await expect(typeSel).toHaveValue("");
  await expect(page.getByTestId("flow-action-payload")).toHaveCount(0);
  await typeSel.selectOption("do_nothing");
  await expect(page.getByTestId("flow-action-payload")).toHaveCount(0);

  // 选 show_html → payload 框出现，填内容保存 → PUT body 携带 action_type/action_payload。
  await typeSel.selectOption("show_html");
  await page.getByTestId("flow-action-payload").fill("<b>Action LP</b>");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/flows$/);
  expect(store.flows[0].action_type).toBe("show_html");
  expect(store.flows[0].action_payload).toBe("<b>Action LP</b>");
  expect(store.flows[0]).toMatchObject({ direct_url: null, rows: [], offer_id: null, landing_id: null });
  await page.goto("/flows/f3");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByRole("radio", { name: "Action", exact: true })).toBeChecked();
  await expect(page.getByTestId("flow-action-payload")).toHaveValue("<b>Action LP</b>");
});

for (const context of ["standalone", "Campaign inline"] as const) {
  test(`#299 ${context} creation shows readable Action options and counts unsaved filter rows only`, async ({
    page,
  }) => {
    await mockEntities(page, { campaigns: [{ id: "c1", name: "Count campaign", state: "inactive" }] });
    const inline = context === "Campaign inline";
    await page.goto(inline ? "/campaigns/c1" : "/flows/new");
    if (inline) await page.getByRole("button", { name: "Create Flow", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const filters = dialog.getByRole("button", { name: "Filters", exact: true });
    const monitoring = dialog.getByRole("button", { name: "Monitoring", exact: true });
    await expect(filters).toHaveText("Filters (0)");
    await expect(filters).toHaveAccessibleDescription("0 filters");
    await expect(monitoring).toHaveText("Monitoring (0)");
    await expect(monitoring).toHaveAccessibleDescription("0 monitoring tasks");
    await dialog.getByRole("button", { name: "Schema", exact: true }).click();
    await dialog.getByRole("radio", { name: "Action", exact: true }).check();
    const action = dialog.getByTestId("flow-action-type");
    await expect(action.locator("option")).toHaveText([
      "Choose an Action",
      "Show as text",
      "Show as HTML",
      "404 NotFound",
      "Do nothing",
      "Send to campaign",
    ]);
    expect(
      await action.locator("option").evaluateAll((options) => options.map((option) => option.getAttribute("value"))),
    ).toEqual(["", "show_text", "show_html", "show_404", "do_nothing", "send_to_campaign"]);
    await filters.click();
    await dialog.getByTestId("flow-filters-add").click();
    await expect(dialog.getByLabel("Filter values 1")).toHaveValue("");
    await expect(filters).toHaveText("Filters (1)");
    await expect(filters).toHaveAccessibleDescription("1 filter");
    await monitoring.click();
    await dialog.getByRole("checkbox", { name: "Monitoring", exact: true }).check();
    await expect(monitoring).toHaveText("Monitoring (0)");
    await expect(monitoring).toHaveAccessibleDescription("0 monitoring tasks");
    await filters.click();
    await expect(dialog.getByLabel("Filter values 1")).toHaveValue("");
    await expect(filters).toHaveText("Filters (1)");
    await dialog.getByRole("button", { name: "Remove filter 1", exact: true }).click();
    await expect(filters).toHaveText("Filters (0)");
    await expect(filters).toHaveAccessibleDescription("0 filters");
  });
}

test("#299 #104 legacy and imported Schema conflicts retain every target until an explicit mode choice", async ({
  page,
}) => {
  const store = await mockEntities(page, {
    flows: [
      {
        id: "legacy",
        name: "Legacy schema",
        state: "inactive",
        direct_url: "https://",
        action_type: "show_text",
        action_payload: "old action",
        offer_selection: "after_click",
        schema_type: "preload",
        schema_rows: [{ offer_id: "o1", weight: 70, position: 0 }],
      },
    ],
  });
  await page.goto("/flows/legacy");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByTestId("flow-schema-error")).toContainText("Existing click behavior: Action (Show as text)");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  const snapshot = page.getByTestId("flow-conflict-targets");
  await expect(snapshot).toContainText("https://");
  await expect(snapshot).toContainText("old action");
  await expect(snapshot).toContainText("Offer: o1 · Weight: 70");
  await expect(snapshot).toContainText("after_click");
  await expect(page.getByTestId("flow-direct-url")).toHaveCount(0);
  await expect(page.getByTestId("flow-action-type")).toHaveCount(0);
  await expect(page.getByTestId("flow-rows-editor")).toHaveCount(0);
  const imported = {
    entity: "flows",
    flow: {
      name: "Imported conflict",
      direct_url: "https://new.example/path",
      action_type: "show_html",
      action_payload: "<p>imported</p>",
      schema_type: "preload",
      schema_rows: [{ offer_id: "o2", weight: 33, position: 2 }],
    },
  };
  await page
    .getByLabel("Import flow JSON")
    .setInputFiles({ name: "flow.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(imported)) });
  await expect(page.getByTestId("flow-schema-error")).toContainText("Existing click behavior: Direct URL");
  await expect(snapshot).toContainText("https://new.example/path");
  await expect(snapshot).toContainText("<p>imported</p>");
  await expect(snapshot).toContainText("Offer: o2 · Weight: 33");
  expect(store.flows[0].name).toBe("Legacy schema");
  await page.getByRole("radio", { name: "Action", exact: true }).check();
  await expect(snapshot).toHaveCount(0);
  await expect(page.getByTestId("flow-direct-url")).toHaveCount(0);
  await expect(page.getByTestId("flow-rows-editor")).toHaveCount(0);
  await expect(page.getByTestId("flow-action-payload")).toHaveValue("<p>imported</p>");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/api/admin/flows/legacy") && response.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(page).toHaveURL(/\/flows$/);
  expect(store.flows[0]).toMatchObject({
    name: "Imported conflict",
    direct_url: null,
    action_type: "show_html",
    action_payload: "<p>imported</p>",
    rows: [],
    schema_type: "preload",
    offer_selection: "before_click",
  });
  await page.goto("/flows/legacy");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.getByRole("radio", { name: "Action", exact: true })).toBeChecked();
  await expect(page.getByTestId("flow-schema-error")).toHaveCount(0);
});

for (const mode of ["Direct URL", "Action"] as const) {
  test(`#104 Campaign inline Schema ${mode} uses the same mode validation and target payload`, async ({ page }) => {
    const store = await mockEntities(page, { campaigns: [{ id: "c1", name: "Schema campaign", state: "inactive" }] });
    await page.goto("/campaigns/c1");
    await page.getByRole("button", { name: "Create Flow", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Flow name", { exact: true }).fill(`Inline ${mode}`);
    await dialog.getByRole("button", { name: "Schema", exact: true }).click();
    await expect(dialog.getByRole("radio", { name: "Landing pages & offers", exact: true })).toBeChecked();
    await expect(dialog.getByLabel("Offer selection").locator('option[value="after_click"]')).toHaveAttribute(
      "disabled",
      "",
    );
    await dialog.getByRole("button", { name: "Add rotation row", exact: true }).click();
    await dialog.getByRole("radio", { name: mode, exact: true }).check();
    const apply = dialog.getByRole("button", { name: "Apply", exact: true });
    await expect(apply).toBeDisabled();
    await expect(dialog.getByTestId("flow-rows-editor")).toHaveCount(0);
    await expect(dialog.getByLabel("Offer", { exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel("Landing", { exact: true })).toHaveCount(0);
    if (mode === "Direct URL") await dialog.getByTestId("flow-direct-url").fill("https://inline.example/path");
    else await dialog.getByLabel("Action type", { exact: true }).selectOption("do_nothing");
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(dialog).toBeHidden();
    expect(store.flows[0]).toMatchObject({
      campaign_id: "c1",
      rows: [],
      offer_id: null,
      landing_id: null,
      offer_selection: "before_click",
      direct_url: mode === "Direct URL" ? "https://inline.example/path" : null,
      action_type: mode === "Action" ? "do_nothing" : null,
      action_payload: null,
    });
  });
}

test("#20 Landing Group/Folder/ZIP/Preview 与 #21 Domain 字段", async ({ page }) => {
  const store = await mockEntities(page, {
    landings: [{ id: "l1", name: "Landing 1", type: "local", html: "<html><body>LP</body></html>" }],
    groups: [
      { id: "g1", name: "Group L" },
      { id: "g2", name: "Group D" },
    ],
    domains: [
      {
        id: "d1",
        hostname: "d.example.com",
        is_primary: 0,
        status: "active",
        crawlers: 1,
        admin_dashboard: 0,
        https_only: 1,
        index_page: "disabled",
      },
    ],
  });

  await page.goto("/landings/l1");
  await pickRelation(page, "Group", "Group L");
  await page.getByLabel("Folder").fill("promo/2026");
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByTestId("landing-preview")).toBeVisible();

  await page.getByLabel("Landing ZIP").setInputFiles({
    name: "lp.zip",
    mimeType: "application/zip",
    buffer: (globalThis as unknown as { Buffer: { from(a: number[]): unknown } }).Buffer.from([
      0x50, 0x4b, 0x03, 0x04,
    ]) as never,
  });
  await expect(page.getByTestId("landing-zip-meta")).toContainText("lp.zip");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/landings$/);
  expect(store.landings[0]).toMatchObject({ group_name: "Group L", folder: "promo/2026" });

  await page.goto("/domains/d1");
  await pickRelation(page, "Group", "Group D");
  await page.getByLabel("Status").selectOption("paused");
  await page.getByLabel("Crawlers").uncheck();
  await page.getByLabel("Admin dashboard").check();
  await page.getByLabel("HTTPS-only").uncheck();
  await page.getByLabel("Index page").selectOption("redirect");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/domains$/);

  await expect(page.getByTestId("entity-table")).toContainText("Group D");
  await expect(page.getByTestId("entity-table")).toContainText("paused");
  // #460 收敛了 domains 默认列：Admin dashboard / Index page 现为可选列，
  // 不再断言它们出现在默认表格里；改为重开记录断言取值已持久化。
  await page.goto("/domains/d1");
  await expect(page.getByLabel("Admin dashboard")).toBeChecked();
  await expect(page.getByLabel("Index page")).toHaveValue("redirect");
});

test("#69 Domains 批量创建：Add more 两 hostname → 两条 POST → 列表两行可见", async ({ page }) => {
  const store = await mockEntities(page, { groups: [] });

  await page.goto("/domains/new");
  const dialog = page.getByTestId("object-editor");
  await expect(dialog).toBeVisible();

  // 首 hostname 走主表单；Add more 追加第 2 行。
  await dialog.getByLabel("Domain", { exact: true }).fill("alpha.example.com");
  await dialog.getByLabel("Add more", { exact: true }).click();
  await dialog.getByLabel("Add more domain 2").fill("beta.example.com");

  const posts: string[] = [];
  await page.route("**/api/admin/domains", (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Row;
      posts.push(String(body.hostname));
      const row = { id: `domains-${posts.length}`, ...body };
      store.domains.push(row);
      return json(route, 201, { ok: true, row });
    }
    return json(route, 200, { ok: true, limit: 200, offset: 0, rows: store.domains });
  });

  // 普通弹层提交按钮文案 = ui.submitLabel（domains = "Add"），无 entity-form-submit testid（仅 campaign 整页编辑器有）。
  await dialog.getByRole("button", { name: "Add", exact: true }).click();

  // 两条 POST（首行 alpha + 第 2 行 beta），批次明细显示两条 created。
  await expect.poll(() => posts.sort()).toEqual(["alpha.example.com", "beta.example.com"]);
  await expect(page.getByTestId("domain-batch-result")).toContainText("alpha.example.com");
  await expect(page.getByTestId("domain-batch-result")).toContainText("beta.example.com");
  await expect(page.getByTestId("domain-batch-result")).toContainText("Created");

  // 关闭弹层回列表，mock store 两行可见（真实后端由 rows 闭环承载）。
  await page.getByRole("button", { name: "关闭" }).click();
  await expect(page).toHaveURL(/\/domains$/);
  await page.goto("/domains");
  await expect(page.getByTestId("entity-table")).toContainText("alpha.example.com");
  await expect(page.getByTestId("entity-table")).toContainText("beta.example.com");
});

// #106-S1：Flow Monitoring 任务面板——Add task → Create task → Run now（结果回显）→
// Edit 回读 → Delete。mock 层专设 monitoring-tasks 嵌套路由（通用 ENTITY_RE/ITEM_RE
// 不覆盖 flows/:id/monitoring-tasks 深路径）；求值语义由 src/lib/monitoring.test.ts 覆盖。
test("#106-S1 Flow Monitoring 任务 CRUD + 手动 Run", async ({ page }) => {
  await mockEntities(page, {
    offers: [{ id: "o1", name: "Offer A", url: "https://a.example", campaign_id: "c1" }],
    landings: [{ id: "l1", name: "Landing A", campaign_id: "c1" }],
    flows: [
      {
        id: "f1",
        name: "Flow 1",
        campaign_id: "c1",
        offer_id: "o1",
        landing_id: "l1",
        is_default: 0,
        state: "active",
        weight: 100,
        position: 0,
        collect_clicks: 1,
        schema_type: "redirect",
        monitoring: 1,
        filters: null,
        notes: null,
        schema_rows: [{ landing_id: "l1", offer_id: "o1", weight: 100, position: 0 }],
      },
    ],
  });

  // monitoring-tasks 嵌套路由（store 后端）。
  const monitoringTasks: Row[] = [];
  let taskSeq = 0;
  await page.route("**/api/admin/flows/*/monitoring-tasks", async (route) => {
    const method = route.request().method();
    if (method === "POST") {
      const row = {
        id: ++taskSeq,
        last_run_at: null,
        last_result: null,
        ...((await route.request().postDataJSON()) as Row),
      };
      monitoringTasks.push(row);
      return json(route, 201, { ok: true, task: row });
    }
    return json(route, 200, { ok: true, tasks: monitoringTasks });
  });
  // 尾段 ** 兼容 run 端点 …/monitoring-tasks/1/run（多一段，* 只匹配单段会漏接）。
  await page.route("**/api/admin/flows/*/monitoring-tasks/**", async (route) => {
    const method = route.request().method();
    const taskId = Number(new URL(route.request().url()).pathname.split("/")[6]);
    const idx = monitoringTasks.findIndex((r) => Number(r.id) === taskId);
    if (idx < 0) return json(route, 404, { ok: false, status: 404, error: "not found" });
    if (method === "PUT") {
      monitoringTasks[idx] = { ...monitoringTasks[idx], ...((await route.request().postDataJSON()) as Row) };
      return json(route, 200, { ok: true, task: monitoringTasks[idx] });
    }
    if (method === "DELETE") {
      monitoringTasks.splice(idx, 1);
      return json(route, 200, { ok: true, deleted: true });
    }
    // POST run：求值回显 last_result（真实求值由 monitoring.test.ts 覆盖）。
    monitoringTasks[idx] = {
      ...monitoringTasks[idx],
      last_run_at: new Date().toISOString(),
      last_result: "met:http-200:contains",
    };
    return json(route, 200, {
      ok: true,
      run: { outcome: "met", last_result: "met:http-200:contains" },
      task: monitoringTasks[idx],
    });
  });

  await page.goto("/flows/f1");
  await page.getByRole("button", { name: "Monitoring", exact: true }).click();
  await expect(page.getByTestId("flow-monitoring-empty")).toHaveText("There are no tasks for monitoring yet.");

  // Create task：contains 条件 → 条件值输入出现。
  await page.getByTestId("monitoring-add").click();
  await page.getByTestId("monitoring-form").getByLabel("Target type").selectOption("url");
  await page.getByTestId("monitoring-form").getByLabel("Target", { exact: true }).fill("https://target.example/lp");
  await page.getByTestId("monitoring-form").getByLabel("Condition", { exact: true }).selectOption("contains");
  await page.getByTestId("monitoring-form").getByLabel("Condition value").fill("healthy");
  await page.getByTestId("monitoring-save").click();
  await expect(page.getByTestId("monitoring-task-1")).toBeVisible();
  await expect(page.getByTestId("monitoring-target-1")).toContainText("https://target.example/lp");
  await expect(page.getByTestId("monitoring-result-1")).toHaveText("never run");
  await expect.poll(() => monitoringTasks[0]?.target_value).toBe("https://target.example/lp");

  // Run now → last_result 回显（invalidate 后 refetch）。
  await page.getByTestId("monitoring-run-1").click();
  await expect(page.getByTestId("monitoring-result-1")).toContainText("met:http-200:contains");

  // Edit：条件回读。
  await page.getByTestId("monitoring-edit-1").click();
  await expect(page.getByTestId("monitoring-form").getByLabel("Target", { exact: true })).toHaveValue(
    "https://target.example/lp",
  );
  await expect(page.getByTestId("monitoring-form").getByLabel("Condition value")).toHaveValue("healthy");
  await page.getByTestId("monitoring-form").getByRole("button", { name: "Cancel" }).click();

  // Delete → 行消失回空态。
  await page.getByTestId("monitoring-delete-1").click();
  await expect(page.getByTestId("monitoring-task-1")).toHaveCount(0);
  await expect(page.getByTestId("flow-monitoring-empty")).toHaveText("There are no tasks for monitoring yet.");
});

// 0029 Schema/API 对齐 epic（#139/#135/#143/#144/#147 存储面）：编辑器新控件渲染 +
// 前端 POST body 断言新字段。zod/SQL 语义由 src/routes/admin.test.ts #schema-alignment
// read-back 覆盖（真 D1 真写/更新真/400），此处只打死「编辑器带新字段出请求」半边。
test("#schema-alignment 0029 编辑器新字段 UI：四对象控件 + POST body 携带", async ({ page }) => {
  const store = await mockEntities(page, {
    groups: [],
    campaigns: [{ id: "7", name: "Fallback campaign", state: "active" }],
  });

  const posts: Array<{ name: string; body: Row }> = [];
  await page.route(ENTITY_RE, async (route) => {
    const name = new URL(route.request().url()).pathname.split("/")[3];
    if (route.request().method() === "POST") {
      const body = (await route.request().postDataJSON()) as Row;
      posts.push({ name, body });
      const row = { id: `${name}-1`, ...body };
      (store[name] ??= []).push(row);
      return json(route, 201, { ok: true, row });
    }
    return json(route, 200, { ok: true, limit: 200, offset: 0, rows: store[name] ?? [] });
  });

  // offers：payout 结算口径 + capacity + country。
  await page.goto("/offers/new");
  const offerDialog = page.getByTestId("fullpage-entity-editor");
  await expect(offerDialog).toBeVisible();
  await offerDialog.getByLabel("Offer name", { exact: true }).fill("Offer Align");
  await offerDialog.getByLabel("URL", { exact: true }).fill("https://align.example");
  await offerDialog.getByLabel("Payout type").selectOption("CPA");
  await offerDialog.getByLabel("Payout upsell").check();
  await offerDialog.getByLabel("Conversion cap enabled").check();
  await offerDialog.getByLabel("Daily cap").fill("500");
  await offerDialog.getByLabel("Total cap", { exact: true }).fill("1500");
  await offerDialog.getByLabel("Conversion timezone").fill("America/New_York");
  // country 在 Settings tab（note-only 备注）。
  await offerDialog.getByRole("button", { name: "Settings", exact: true }).click();
  for (const code of ["US", "DE"]) {
    await offerDialog.getByRole("searchbox", { name: "Search Countries", exact: true }).fill(code);
    await offerDialog.getByRole("listbox", { name: "Countries", exact: true }).selectOption(code);
  }
  await offerDialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0].body).toMatchObject({
    country: '["US","DE"]',
    payout_type: "CPA",
    payout_upsell: 1,
    conversion_cap_enabled: 1,
    daily_cap: 500,
    total_cap: 1500,
    conversion_timezone: "America/New_York",
  });
  await expect(page).toHaveURL(/\/offers$/);

  // campaigns：tracking cookies / visitor 绑定 / 自动成本；API 凭证由独立控件管理。
  await page.goto("/campaigns/new");
  await page.getByLabel("Campaign name", { exact: true }).fill("Campaign Align");
  await expect(page.getByLabel("Token ({campaign})")).toHaveCount(0);
  await expect(page.getByTestId("campaign-click-api")).toContainText("Save this Campaign before enabling Click API");
  await page.getByLabel("绑定访客").selectOption("slo");
  // B1/A3：cost_auto 移到 Parameters 页。
  await page.getByRole("button", { name: "Parameters", exact: true }).click();
  await page.getByLabel("自动成本").check();
  await page.getByRole("button", { name: "Tracking", exact: true }).click();
  await page.getByLabel("传递 se_referrer").check();
  await page.getByLabel("用 <title> 作关键词").check();
  await page.getByLabel("透传查询参数").check();
  await page.getByTestId("entity-form-submit").click();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1].body).toMatchObject({
    cookies_ttl: null,
    token: null,
    bind_visitors: "slo",
    cost_auto: 1,
    send_se_referrer: 1,
    use_title_as_keyword: 1,
    send_query_params: 1,
  });
  await expect(page).toHaveURL(/\/campaigns$/);

  await page.goto("/campaigns/new");
  await page.getByLabel("Campaign name", { exact: true }).fill("Campaign TTL");
  await page.getByLabel("Cookies 有效期").fill("7776000");
  await page.getByTestId("entity-form-submit").click();
  await expect.poll(() => posts.length).toBe(3);
  expect(posts[2].body).toMatchObject({ cookies_ttl: 7776000 });
  await expect(page).toHaveURL(/\/campaigns$/);

  // landings：state 三态（#144）。
  await page.goto("/landings/new");
  const landingDialog = page.getByTestId("landing-page-editor");
  await expect(landingDialog).toBeVisible();
  await landingDialog.getByLabel("Name", { exact: true }).fill("Landing Align");
  await landingDialog.getByLabel("Status").selectOption("paused");
  await landingDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => posts.length).toBe(4);
  expect(posts[3].body).toMatchObject({ state: "paused" });
  await expect(page).toHaveURL(/\/landings$/);

  // domains：404 兜底成对字段 + 索引卫生（#147 面一）。
  await page.goto("/domains/new");
  const domainDialog = page.getByTestId("object-editor");
  await expect(domainDialog).toBeVisible();
  await domainDialog.getByLabel("Domain", { exact: true }).fill("align.example.com");
  await domainDialog.getByLabel("Catch not found").check();
  await pickRelation(domainDialog, "Default campaign ID", "Fallback campaign");
  await domainDialog.getByLabel("Allow indexing").check();
  await domainDialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect.poll(() => posts.length).toBe(5);
  expect(posts[4].body).toMatchObject({ catch_not_found: 1, default_campaign_id: "7", allow_indexing: 1 });
});

test("#203 API validation identifies the invalid numeric field and preserves form values", async ({ page }) => {
  await mockEntities(page, {});
  await page.route(ENTITY_RE, async (route) => {
    if (route.request().method() === "POST") {
      return json(route, 400, {
        ok: false,
        error: "validation failed",
        issues: [{ path: "cookies_ttl", message: "Must be at least 1" }],
      });
    }
    return json(route, 200, { ok: true, rows: [], limit: 200, offset: 0 });
  });

  await page.goto("/campaigns/new");
  await page.getByLabel("Campaign name", { exact: true }).fill("Validation feedback");
  await page.getByLabel("Cookies 有效期").fill("0");
  await page.getByTestId("entity-form-submit").click();
  await expect(page.getByTestId("entity-form-error")).toContainText("cookies_ttl: Must be at least 1");
  await expect(page.getByLabel("Campaign name", { exact: true })).toHaveValue("Validation feedback");
  await expect(page.getByLabel("Cookies 有效期")).toHaveValue("0");
});

test("#203 optional numeric fields preserve null when created blank or cleared on edit", async ({ page }) => {
  const store = await mockEntities(page, {});

  await page.goto("/campaigns/new");
  await page.getByLabel("Campaign name", { exact: true }).fill("Optional TTL");
  await page.getByTestId("entity-form-submit").click();
  await expect.poll(() => store.campaigns.length).toBe(1);
  const campaign = store.campaigns[0];
  expect(campaign.cookies_ttl).toBeNull();

  await page.goto(`/campaigns/${campaign.id}`);
  await expect(page.getByLabel("Cookies 有效期")).toHaveValue("");
  await page.getByLabel("Cookies 有效期").fill("86400");
  await page.getByTestId("entity-form-submit").click();
  await expect.poll(() => store.campaigns[0].cookies_ttl).toBe(86400);
  await page.getByLabel("Cookies 有效期").fill("");
  await page.getByTestId("entity-form-submit").click();
  await expect.poll(() => store.campaigns[0].cookies_ttl).toBeNull();

  await page.goto("/offers/new");
  await page.getByLabel("Offer name", { exact: true }).fill("Optional cap");
  await page.getByLabel("URL", { exact: true }).fill("https://optional.example");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => store.offers.length).toBe(1);
  const offer = store.offers[0];
  expect(offer.daily_cap).toBeNull();

  await page.goto(`/offers/${offer.id}`);
  await expect(page.getByLabel("Daily cap")).toHaveValue("");
  await page.getByLabel("Daily cap").fill("0");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => store.offers[0].daily_cap).toBe(0);
  await page.goto(`/offers/${offer.id}`);
  await expect(page.getByLabel("Daily cap")).toHaveValue("0");
  await page.getByLabel("Daily cap").fill("");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => store.offers[0].daily_cap).toBeNull();
});
