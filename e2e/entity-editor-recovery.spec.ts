import { expect, test } from "@playwright/test";

import { mockEditorApi } from "./entity-editor-helpers";

// #1540 实体编辑器（EntityEditor）行为恢复：查询失败重试、同实体路由参数切换、Enter 提交守卫、
// 非法历史 JSON repair、Tab 写入 URL。全部使用 entity-editor-helpers 的固定 store + 标准信封。

test.describe("#1540 F-EDITOR-01 查询失败三态与重试", () => {
  test("landing 详情 503：显示错误 + Retry、不渲染可提交空表单；重试成功回填原对象", async ({ page }) => {
    await mockEditorApi(page, {
      landings: [{ id: "l1", name: "Landing One", type: "local", state: "active", html: "<h1>One</h1>" }],
    });
    let fail = true;
    await page.route("**/api/admin/landings/l1", async (route) => {
      if (route.request().method() === "GET" && fail)
        return route.fulfill({ status: 503, json: { ok: false, status: 503, error: "landing detail unavailable" } });
      await route.fallback();
    });
    await page.goto("/landings/l1");
    await expect(page.getByTestId("landing-page-editor")).toBeVisible();
    // 失败态：错误可见 + Retry，且不存在可编辑字段/可提交表单。
    await expect(page.getByText("landing detail unavailable")).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await expect(page.getByTestId("field-landings-name")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    // 重试成功后回填原对象（loader 仅在 seenQData===null 时 hydrate）。
    fail = false;
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByTestId("field-landings-name")).toHaveValue("Landing One");
    await expect(page.getByText("landing detail unavailable")).toHaveCount(0);
  });
});

test.describe("#1540 F-EDITOR-03 同实体路由参数切换重置全部编辑态", () => {
  test("offers o1 → o2（同实例 SPA 切换）：表单/标题/保存载荷指向新对象，旧对象不会被写入", async ({ page }) => {
    const fixture = await mockEditorApi(page, {
      offers: [
        { id: "o1", name: "Offer One", url: "https://example.com/o1", status: "active" },
        { id: "o2", name: "Offer Two", url: "https://example.com/o2", status: "active" },
      ],
    });
    let savedPath = "";
    fixture.saveHook = async (request) => {
      savedPath = new URL(request.url()).pathname;
      return undefined;
    };
    await page.goto("/offers/o1");
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Offer One");
    // 真实 SPA 路由切换（同 route element 复用，不会整页刷新）。
    await page.evaluate(() => {
      window.history.pushState({}, "", "/offers/o2");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(page).toHaveURL(/\/offers\/o2$/);
    await expect(page.getByRole("heading", { name: "Offer #o2", exact: true })).toBeVisible();
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Offer Two");
    await page.getByTestId("field-offers-name").fill("Offer Two Edited");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => fixture.saveRequests.length).toBe(1);
    expect(savedPath).toMatch(/\/api\/admin\/offers\/o2$/);
    expect(fixture.saveRequests[0]).toMatchObject({
      method: "PUT",
      name: "offers",
      body: { name: "Offer Two Edited" },
    });
    // 浏览器后退 → 旧对象重新 hydrate（编辑态不残留 o2 的值）。
    await page.goBack();
    await expect(page).toHaveURL(/\/offers\/o1$/);
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Offer One");
  });
});

test.describe("#1540 F-FORM-01 Enter 提交守卫", () => {
  test("Campaign Lists 规则无效时 Enter 不发写请求；修正后同一 Enter 正常提交", async ({ page }) => {
    const fixture = await mockEditorApi(page, {
      campaigns: [
        { id: "1", name: "Campaign One", state: "active", blacklist: "", whitelist: "", default_offer_id: "" },
      ],
    });
    await page.goto("/campaigns/1");
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    // "Lists" 在无效名单时还有总提示里的快捷按钮；tab 本身的按钮用 .first()。
    await page.getByRole("button", { name: "Lists", exact: true }).first().click();
    await page.getByTestId("blacklist-add").click();
    await page.getByLabel("Blacklist rule 1 value").fill("not-an-ip");
    await expect(page.getByTestId("blacklist-error-0")).toBeVisible();
    await expect(page.getByTestId("entity-form-submit")).toBeDisabled();
    // 回到 General，在被 form 包裹的字段里按 Enter（隐式提交路径）。
    await page.getByRole("button", { name: "General", exact: true }).click();
    await page.getByTestId("field-campaigns-alias").press("Enter");
    await page.waitForTimeout(200);
    expect(fixture.saveRequests).toHaveLength(0);
    // 修正后 Enter 仍可提交（键盘可达性保留）。
    await page.getByRole("button", { name: "Lists", exact: true }).first().click();
    await page.getByLabel("Blacklist rule 1 value").fill("1.2.3.0/24");
    await page.getByRole("button", { name: "General", exact: true }).click();
    await page.getByTestId("field-campaigns-alias").press("Enter");
    await expect.poll(() => fixture.saveRequests.length).toBe(1);
    expect(fixture.saveRequests[0]).toMatchObject({ method: "PUT", name: "campaigns" });
  });

  test("保存 pending 期间重复 Enter 不产生第二次请求", async ({ page }) => {
    const fixture = await mockEditorApi(page, {
      campaigns: [{ id: "1", name: "Campaign One", state: "active", default_offer_id: "" }],
    });
    let entered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fixture.saveHook = async () => {
      entered();
      await gate;
      return undefined;
    };
    await page.goto("/campaigns/1");
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    await page.getByTestId("entity-form-submit").click();
    await enteredPromise;
    // pending 中两次 Enter：saveDisabled / saveGate 均须阻止第二次 mutate。
    await page.getByTestId("field-campaigns-alias").press("Enter");
    await page.getByTestId("field-campaigns-alias").press("Enter");
    expect(fixture.saveRequests).toHaveLength(1);
    release();
    await expect(page.getByTestId("entity-form-submit")).toBeEnabled();
    await expect.poll(() => fixture.saveRequests.length).toBe(1);
  });

  test("Flow 前端校验未通过（非法 Direct URL）时 Enter 不发 PUT；修复后正常提交", async ({ page }) => {
    const fixture = await mockEditorApi(page, {
      flows: [
        {
          id: "f1",
          name: "Flow One",
          state: "inactive",
          is_default: 0,
          campaign_count: 1,
          landing_offer_mode: "paired",
          schema_revision: "r1",
          schema_rows: [],
        },
      ],
    });
    await page.goto("/flows/f1?tab=Schema");
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
    await page.getByRole("radio", { name: "Direct URL", exact: true }).check();
    await page.getByTestId("flow-direct-url").fill("ftp://not-https.example/x");
    await expect(page.getByTestId("flow-schema-error")).toBeVisible();
    await page.getByRole("button", { name: "Main", exact: true }).click();
    await page.getByTestId("field-flows-name").press("Enter");
    await page.waitForTimeout(200);
    expect(fixture.saveRequests).toHaveLength(0);
    await page.getByRole("button", { name: "Schema", exact: true }).click();
    await page.getByTestId("flow-direct-url").fill("https://safe.example/path");
    await page.getByRole("button", { name: "Main", exact: true }).click();
    await page.getByTestId("field-flows-name").press("Enter");
    await expect.poll(() => fixture.saveRequests.length).toBe(1);
    expect(fixture.saveRequests[0]).toMatchObject({ method: "PUT", name: "flows" });
  });
});

test.describe("#1540 F-FORM-03 非法历史 JSON 不静默清空", () => {
  test("source api_config 损坏：显示 repair，编辑其他字段不会清空原文；显式修复后可保存", async ({ page }) => {
    const fixture = await mockEditorApi(page, {
      sources: [{ id: "s1", name: "Source One", status: "active", api_config: "{broken" }],
    });
    await page.goto("/sources/s1");
    await expect(page.getByTestId("object-editor")).toBeVisible();
    await expect(page.getByTestId("rows-parameter-repair")).toBeVisible();
    const repairInput = page.getByLabel("Parameter rows JSON (repair)");
    await expect(repairInput).toHaveValue("{broken");
    // #1540/F-CROSS-14：repair 错误与修复输入框程序化关联。
    await expect(repairInput).toHaveAttribute("aria-invalid", "true");
    const repairDescribedBy = await repairInput.getAttribute("aria-describedby");
    expect(repairDescribedBy).toBeTruthy();
    await expect(page.locator(`[id="${repairDescribedBy}"]`)).toContainText("could not be read as JSON");
    // 编辑其他字段 → 原文保持（不会被空数组覆盖）。
    await page.getByTestId("field-sources-name").fill("Source Renamed");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => fixture.saveRequests.length).toBe(1);
    expect(fixture.saveRequests[0]).toMatchObject({
      method: "PUT",
      name: "sources",
      body: { name: "Source Renamed", api_config: "{broken" },
    });
    // 修复为合法 JSON → 结构化编辑器恢复，保存写回规范化值。
    await page.getByLabel("Parameter rows JSON (repair)").fill('[{"name":"api_key","value":"secret"}]');
    await expect(page.getByLabel("Parameter name 1")).toHaveValue("api_key");
    await expect(page.getByTestId("rows-parameter-repair")).toHaveCount(0);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => fixture.saveRequests.length).toBe(2);
    expect(fixture.saveRequests[1]).toMatchObject({ method: "PUT", name: "sources" });
    const body = fixture.saveRequests[1].body as { api_config?: string };
    expect(JSON.parse(String(body.api_config))).toEqual([{ name: "api_key", value: "secret" }]);
  });

  test("Campaign Lists 损坏：显示 repair 而不是空表；修复后恢复结构化编辑", async ({ page }) => {
    await mockEditorApi(page, {
      campaigns: [{ id: "1", name: "Campaign One", state: "active", blacklist: "not-json", whitelist: "" }],
    });
    await page.goto("/campaigns/1");
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    await page.getByRole("button", { name: "Lists", exact: true }).first().click();
    await expect(page.getByTestId("campaign-lists-repair")).toBeVisible();
    const blacklistRepair = page.getByLabel("Blacklist JSON (repair)");
    await expect(blacklistRepair).toHaveValue("not-json");
    await expect(blacklistRepair).toHaveAttribute("aria-invalid", "true");
    await expect(blacklistRepair).toHaveAttribute("aria-describedby", "campaign-lists-repair-error");
    await expect(page.locator("#campaign-lists-repair-error")).toContainText("Saved list JSON could not be read");
    await page.getByLabel("Blacklist JSON (repair)").fill('[{"type":"ip","value":"1.2.3.0/24"}]');
    await expect(page.getByTestId("campaign-lists-repair")).toHaveCount(0);
    await expect(page.getByTestId("blacklist-section")).toBeVisible();
  });
});

test.describe("#1540 F-EDITOR-04 Tab 写入 URL", () => {
  test("?tab=Filters 深链恢复；切 Monitoring 写 URL，刷新/后退保持", async ({ page }) => {
    await mockEditorApi(page, {
      flows: [
        {
          id: "f1",
          name: "Flow One",
          state: "inactive",
          is_default: 0,
          campaign_count: 1,
          landing_offer_mode: "paired",
          schema_revision: "r1",
          schema_rows: [],
        },
      ],
    });
    await page.goto("/flows/f1?tab=Filters");
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
    await expect(page.getByTestId("flow-filters-editor")).toBeVisible();
    await page.getByRole("button", { name: "Monitoring", exact: true }).click();
    await expect(page).toHaveURL(/\/flows\/f1\?tab=Monitoring$/);
    // 刷新恢复当前 Tab。
    await page.reload();
    await expect(page.getByRole("button", { name: "Monitoring", exact: true })).toHaveAttribute("aria-pressed", "true");
    // Filters 面板仍挂载但 tab 未激活时 hidden（不是卸载），因此断言 hidden 而非 count=0。
    await expect(page.getByTestId("flow-filters-editor")).toBeHidden();
    // 后退恢复上一个 Tab。
    await page.goBack();
    await expect(page).toHaveURL(/\/flows\/f1\?tab=Filters$/);
    await expect(page.getByTestId("flow-filters-editor")).toBeVisible();
    await expect(page.getByRole("button", { name: "Monitoring", exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });
});
