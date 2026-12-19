import { expect, test, type Page } from "@playwright/test";

import { mockEditorApi } from "./entity-editor-helpers";

// #612（C05）：编辑器关闭或离开前保护未保存草稿。9 例 = 3 出口（Esc/关闭/浏览器后退）
// ×2（继续编辑/放弃）+ 干净关闭 + 成功保存 + 模拟保存失败；遮罩、慢保存期间继续编辑、
// 顶层+内嵌 Flow 组合守卫（真实入口）附列。
// 确认语义：(#718/#874) 离开确认已由原生 window.confirm 收敛为 Mantine ConfirmDialog——
// role=dialog「未保存的更改」，confirm-accept=放弃并离开，confirm-cancel=继续编辑。
// 因此不再有 page.on("dialog") 事件：一律等待真实弹窗再点击；「不应提示」也必须断言弹窗确实未出现
// （否则原生 dialog 监听在 Mantine 弹窗下永远是空数组，会把误弹变成假绿）。

async function openNewOffer(page: Page) {
  await page.goto("/offers");
  await expect(page.getByTestId("object-list-offers")).toBeVisible();
  await page.getByTestId("object-create").click();
  await expect(page).toHaveURL(/\/offers\/new$/);
  await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
}

/** 编辑树离开确认（唯一：整棵编辑树只渲染一个 SingleLeaveBlocker）。 */
function leaveConfirm(page: Page) {
  return page.getByRole("dialog", { name: "未保存的更改", exact: true });
}

/** 导航被 useBlocker 拦住后才异步渲染弹窗：先等真实弹窗可见，再断言同一时刻只有一个。 */
async function expectLeaveConfirm(page: Page) {
  const dialog = leaveConfirm(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCount(1);
  return dialog;
}

/** 继续编辑：点 cancel（blocker.reset），留在编辑器。 */
async function continueEditing(page: Page) {
  await (await expectLeaveConfirm(page)).getByTestId("confirm-cancel").click();
  await expect(leaveConfirm(page)).toBeHidden();
}

/** 放弃并离开：点 accept（blocker.proceed）。 */
async function discardChanges(page: Page) {
  await (await expectLeaveConfirm(page)).getByTestId("confirm-accept").click();
}

/** 「不应提示」必须能捕捉异步出现的弹窗：给渲染窗口后再断言 0 个。 */
async function expectNoLeaveConfirm(page: Page) {
  await page.waitForTimeout(250);
  await expect(leaveConfirm(page)).toHaveCount(0);
}

test.describe("#612 未保存草稿离开保护", () => {
  test("Esc + 继续编辑：留在弹窗，输入逐字保留，发出请求 0", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    await page.keyboard.press("Escape");
    await continueEditing(page);
    await expect(page).toHaveURL(/\/offers\/new$/);
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Draft Name");
    expect(fixture.saveRequests).toEqual([]);
  });

  test("Esc + 放弃：离开弹窗", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    await page.keyboard.press("Escape");
    await discardChanges(page);
    await expect(page).toHaveURL(/\/offers$/);
  });

  test("关闭按钮 + 继续编辑：留在弹窗，输入保留", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await continueEditing(page);
    await expect(page).toHaveURL(/\/offers\/new$/);
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Draft Name");
  });

  test("关闭按钮 + 放弃：离开弹窗", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await discardChanges(page);
    await expect(page).toHaveURL(/\/offers$/);
  });

  test("浏览器后退 + 继续编辑：留在弹窗，输入保留", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    await page.evaluate(() => history.back());
    await continueEditing(page);
    await expect(page).toHaveURL(/\/offers\/new$/);
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Draft Name");
  });

  test("浏览器后退 + 放弃：回到列表", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    await page.evaluate(() => history.back());
    await discardChanges(page);
    await expect(page).toHaveURL(/\/offers$/);
  });

  // #1148：整页编辑器无 modal 遮罩（不再有点击外部关闭的语义）；遮罩出口测试随旧弹层布局移除，
  // 三个离开出口仍覆盖：Esc / Cancel(关闭按钮) / 浏览器后退。

  test("干净关闭（未改动）：无确认直接离开", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/offers$/);
    await expect(leaveConfirm(page)).toHaveCount(0);
  });

  test("成功保存：无确认直接离开", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Saved Offer");
    await page.getByTestId("field-offers-url").fill("https://example.com/x");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page).toHaveURL(/\/offers$/);
    await expect(leaveConfirm(page)).toHaveCount(0);
  });

  test("模拟保存失败：错误可见且仍停留，草稿保持，离开仍被保护", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    fixture.saveHook = async () => ({ status: 400, body: { ok: false, status: 400, error: "boom" } });
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    await page.getByTestId("field-offers-url").fill("https://example.com/x");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByTestId("entity-form-error")).toContainText("boom");
    expect(fixture.saveRequests).toHaveLength(1);
    await expect(page).toHaveURL(/\/offers\/new$/);
    await page.keyboard.press("Escape");
    await continueEditing(page);
    await expect(page).toHaveURL(/\/offers\/new$/);
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Draft Name");
  });
});

test.describe("#612 慢保存期间继续编辑（基线=提交瞬间快照）", () => {
  test("Campaign 提交 A、响应前改 B：服务端保存 A，完成后 B 仍 dirty，离开触发确认", async ({ page }) => {
    const fixture = await mockEditorApi(page, {
      campaigns: [{ id: "1", name: "Campaign One", state: "active", default_offer_id: "", default_source_id: "" }],
    });
    let entered!: () => void;
    let release!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fixture.saveHook = async () => {
      entered(); // 事件 gate：PUT 已进入 handler（请求已发出）后才继续
      await gate; // 挂起直到测试放行
      return undefined; // 放行后走默认 200 续
    };
    await page.goto("/campaigns/1");
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    await page.getByLabel("Campaign name").fill("A");
    await page.getByTestId("entity-form-submit").click();
    await enteredPromise;
    await page.getByLabel("Campaign name").fill("B"); // 响应前继续编辑
    release();
    await expect(page.getByTestId("entity-form-submit")).toBeEnabled(); // 成功回调完成、提交按钮恢复
    await expect.poll(() => fixture.saveRequests.length).toBe(1);
    expect(fixture.saveRequests[0]).toMatchObject({ method: "PUT", name: "campaigns", body: { name: "A" } });
    await page.keyboard.press("Escape"); // 整页 Esc：leaveTo=/campaigns
    await continueEditing(page); // 取消后仍在编辑页（B 仍 dirty）
    await expect(page).toHaveURL(/\/campaigns\/1$/);
    await expect(page.getByLabel("Campaign name")).toHaveValue("B");
  });
});

test.describe("#612 编辑树组合守卫（顶层 + 内嵌 Flow 实例，真实入口）", () => {
  const SEED = {
    campaigns: [{ id: "1", name: "Campaign One", state: "active", default_offer_id: "", default_source_id: "" }],
    flows: [{ id: "f1", name: "Flow 1", campaign_id: "1", state: "active", is_default: 1 }],
  };

  test("脏父 + 干净子：打开内嵌 Flow 与关闭均不提示（父仍挂载）", async ({ page }) => {
    await mockEditorApi(page, SEED);
    await page.goto("/campaigns/1");
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    await page.getByLabel("Campaign name").fill("Campaign A"); // 父脏
    // 真实入口打开 ?flow=f1 内嵌编辑（不是伪造 popstate）。
    await page.getByTestId("campaign-flow-edit-f1").click();
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
    await expectNoLeaveConfirm(page); // 父脏但未离开编辑树：不提示
    // 干净子 Esc 关闭回父：仍不提示（父仍挂载、子不脏）。
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("fullpage-entity-editor")).toBeHidden();
    await expect(page).toHaveURL(/\/campaigns\/1$/);
    await expectNoLeaveConfirm(page);
    await expect(page.getByLabel("Campaign name")).toHaveValue("Campaign A");
  });

  test("干净父 + 脏子：关闭内嵌需确认，确认后回父", async ({ page }) => {
    await mockEditorApi(page, SEED);
    await page.goto("/campaigns/1");
    await page.getByTestId("campaign-flow-edit-f1").click(); // 真实入口（父干净）
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
    await page.getByTestId("field-flows-name").fill("Flow A"); // 子脏
    await page.keyboard.press("Escape");
    await discardChanges(page);
    await expect(page).toHaveURL(/\/campaigns\/1$/);
    await expect(page.getByTestId("fullpage-entity-editor")).toBeHidden();
  });

  test("真离开编辑树：脏父点导航仍提示（组合树仅离开时拦）", async ({ page }) => {
    await mockEditorApi(page, SEED);
    await page.goto("/campaigns/1");
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    await page.getByLabel("Campaign name").fill("Campaign A"); // 父脏
    await page.locator('a[href="/offers"]').first().click(); // 真实离开编辑树
    await discardChanges(page);
    await expect(page).toHaveURL(/\/offers$/);
  });
});

test.describe("#612 Domains 批量追加（moreHosts 脏 + 稳定行身份清理）", () => {
  test("空白追加行不误报；有效追加触发离开保护", async ({ page }) => {
    await mockEditorApi(page);
    await page.goto("/domains");
    await page.getByTestId("object-create").click();
    await expect(page).toHaveURL(/\/domains\/new$/);
    await expect(page.getByTestId("object-editor")).toBeVisible();
    await page.getByRole("button", { name: "Add more", exact: true }).click();
    // 仅空白追加行：非空有效草稿才 dirty，空白 UI 行不拦截。
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/domains$/);
    await expect(leaveConfirm(page)).toHaveCount(0);
    // 有效追加行：离开被拦截，继续编辑后行保留。
    await page.getByTestId("object-create").click();
    await expect(page).toHaveURL(/\/domains\/new$/);
    await expect(page.getByTestId("object-editor")).toBeVisible();
    await page.getByRole("button", { name: "Add more", exact: true }).click();
    await page.getByLabel("Add more domain 2").fill("b.example.com");
    await page.keyboard.press("Escape");
    await continueEditing(page);
    await expect(page).toHaveURL(/\/domains\/new$/);
    await expect(page.getByLabel("Add more domain 2")).toHaveValue("b.example.com");
  });

  test("批量部分成功：成功且值相同的行被清、失败行保留、重试只写失败行（防重复提交）", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    fixture.saveHook = async (_request, body, name) => {
      if (name !== "domains") return undefined;
      const hostname = String((body as { hostname?: unknown }).hostname ?? "");
      if (hostname === "fail.example.com") {
        return { status: 400, body: { ok: false, status: 400, error: "invalid hostname" } };
      }
      return undefined;
    };
    await page.goto("/domains/new");
    await expect(page.getByTestId("object-editor")).toBeVisible();
    await page.getByTestId("field-domains-hostname").fill("ok.example.com");
    await page.getByRole("button", { name: "Add more", exact: true }).click();
    await page.getByLabel("Add more domain 2").fill("fail.example.com");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    // 批量失败由 domain-batch-result 的真实 alert 行显示（非单条 save 的 entity-form-error）。
    await expect(page.getByTestId("domain-batch-result").getByRole("alert")).toContainText("Failed: fail.example.com");
    // 失败行保留；成功的主 hostname 输入已清。
    await expect(page.getByLabel("Add more domain 2")).toHaveValue("fail.example.com");
    await expect(page.getByTestId("field-domains-hostname")).toHaveValue("");
    // 修正失败行后重试：只写失败行一次（无重复提交）。
    await page.getByLabel("Add more domain 2").fill("retry.example.com");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByLabel("Add more domain 2")).toHaveCount(0); // 成功行被清
    // 顺序写完成后再计数（首次 POST 开始后立即计数会读到中间态）。
    await expect
      .poll(() => fixture.saveRequests.filter((r) => r.method === "POST" && r.name === "domains").length)
      .toBe(3);
    const posts = fixture.saveRequests.filter((r) => r.method === "POST" && r.name === "domains");
    expect(posts).toHaveLength(3); // ok + fail + retry 各一次
    expect(posts[1]).toMatchObject({ method: "POST", name: "domains", body: { hostname: "fail.example.com" } });
    expect(posts[2]).toMatchObject({ method: "POST", name: "domains", body: { hostname: "retry.example.com" } });
  });

  test("primary 为空 + 首行空白：只消费首个非空追加行一次（无重复 POST）", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    await page.goto("/domains/new");
    await expect(page.getByTestId("object-editor")).toBeVisible();
    await page.getByRole("button", { name: "Add more", exact: true }).click(); // 行2 空白
    await page.getByRole("button", { name: "Add more", exact: true }).click(); // 行3 空白
    await page.getByLabel("Add more domain 3").fill("only.example.com"); // 首行为空、第三行有效
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect
      .poll(() => fixture.saveRequests.filter((r) => r.method === "POST" && r.name === "domains").length)
      .toBe(1);
    const posts = fixture.saveRequests.filter((r) => r.method === "POST" && r.name === "domains");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ method: "POST", name: "domains", body: { hostname: "only.example.com" } });
    await expect(page.getByLabel("Add more domain 3")).toHaveCount(0);
  });

  test("删除前一行后：稳定 id 串位保护——上移行失败保留、新插同名成功行清除", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    let attempts = 0;
    fixture.saveHook = async (_request, body, name) => {
      if (name !== "domains") return undefined;
      attempts += 1;
      const hostname = String((body as { hostname?: unknown }).hostname ?? "");
      // 首个命名行（上移后的原第二行）失败，随后的同名新插行成功。
      if (hostname === "dup.example.com" && attempts === 1) {
        return { status: 400, body: { ok: false, status: 400, error: "duplicate dev" } };
      }
      return undefined;
    };
    await page.goto("/domains/new");
    await expect(page.getByTestId("object-editor")).toBeVisible();
    await page.getByRole("button", { name: "Add more", exact: true }).click();
    await page.getByLabel("Add more domain 2").fill("dup.example.com");
    await page.getByRole("button", { name: "Add more", exact: true }).click();
    await page.getByLabel("Add more domain 3").fill("dup.example.com");
    // pending 删除第 2 行 → 原第三行（同名）上移到 index0；再新插同名行（不同 id）。
    await page.getByLabel("Remove more domain 2").click();
    await page.getByRole("button", { name: "Add more", exact: true }).click();
    await page.getByLabel("Add more domain 3").fill("dup.example.com");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    // 顺序写完成后再计数（首次 POST 开始后立即计数会读到中间态）。
    await expect
      .poll(() => fixture.saveRequests.filter((r) => r.method === "POST" && r.name === "domains").length)
      .toBe(2);
    const posts = fixture.saveRequests.filter((r) => r.method === "POST" && r.name === "domains");
    expect(posts).toHaveLength(2); // 上移行 + 新插行各一次（同名两行不合并、不按 hostname 集合串位）
    // 上移行（首次 dup）失败 → 保留；新插同名成功行（值相同按 id 匹配）被清。
    await expect(page.getByLabel("Add more domain 2")).toHaveValue("dup.example.com");
    await expect(page.getByLabel("Add more domain 3")).toHaveCount(0);
  });
  test("主域名有效且无追加行 / 仅空白追加行：真实点击 Add → POST 1 并正常退出", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    // 场景 1：仅主域名（无追加行）——恢复普通单条保存路径。
    await page.goto("/domains/new");
    await expect(page.getByTestId("object-editor")).toBeVisible();
    await page.getByTestId("field-domains-hostname").fill("primary-only.example.com");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect
      .poll(() => fixture.saveRequests.filter((r) => r.method === "POST" && r.name === "domains").length)
      .toBe(1);
    expect(fixture.saveRequests[0]).toMatchObject({
      method: "POST",
      name: "domains",
      body: { hostname: "primary-only.example.com" },
    });
    await expect(page.getByTestId("object-editor")).toBeHidden(); // 正常成功退出
    await expect(page).toHaveURL(/\/domains$/);
    // 场景 2：主域名 + 仅空白追加行——原生 validity 不受空白行影响，实际只 POST 主域名一次。
    await page.goto("/domains/new");
    await expect(page.getByTestId("object-editor")).toBeVisible();
    await page.getByTestId("field-domains-hostname").fill("primary-with-blank.example.com");
    await page.getByRole("button", { name: "Add more", exact: true }).click();
    await expect(page.getByLabel("Add more domain 2")).toHaveValue("");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect
      .poll(() => fixture.saveRequests.filter((r) => r.method === "POST" && r.name === "domains").length)
      .toBe(2);
    expect(fixture.saveRequests[1]).toMatchObject({
      method: "POST",
      name: "domains",
      body: { hostname: "primary-with-blank.example.com" },
    });
    await expect(page.getByTestId("object-editor")).toBeHidden();
  });
  test("全部为空（主域名与追加行均空）：Add 禁用且不发请求", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    await page.goto("/domains/new");
    await expect(page.getByTestId("object-editor")).toBeVisible();
    const add = page.getByRole("button", { name: "Add", exact: true });
    await expect(add).toBeDisabled(); // 初始全空
    await page.getByRole("button", { name: "Add more", exact: true }).click(); // 仅空白追加行
    await expect(page.getByLabel("Add more domain 2")).toHaveValue("");
    await expect(add).toBeDisabled();
    // 有效追加行才可提交；清空后再次禁用。
    await page.getByLabel("Add more domain 2").fill("x.example.com");
    await expect(add).toBeEnabled();
    await page.getByLabel("Add more domain 2").fill("");
    await expect(add).toBeDisabled();
    expect(fixture.saveRequests).toEqual([]);
  });
});

test.describe("#612 Flow 内嵌 Esc 抽检", () => {
  test("campaign 整页干净 Esc：无确认直接离开（内嵌 Flow 的 Esc 处理不被外层抢占，见静态哨兵）", async ({ page }) => {
    await mockEditorApi(page, {
      campaigns: [{ id: "1", name: "Campaign One", state: "active", default_offer_id: "", default_source_id: "" }],
    });
    await page.goto("/campaigns/1");
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/campaigns$/);
    await expect(leaveConfirm(page)).toHaveCount(0);
  });
});

test.describe("#1540 刷新/关标签 beforeunload 与 Create Flow 后退保护", () => {
  const beforeUnloadPrevented = (page: Page) =>
    page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
  const createDialogOf = (page: Page) => page.getByRole("dialog", { name: "Create Flow", exact: true });
  const discardDialogOf = (page: Page) => page.getByRole("dialog", { name: "放弃 Flow 草稿？", exact: true });

  test("编辑表单脏时刷新/关标签受 beforeunload 保护；保存成功后静默且监听移除", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    expect(await beforeUnloadPrevented(page)).toBe(false);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    await expect.poll(() => beforeUnloadPrevented(page)).toBe(true);
    await page.getByTestId("field-offers-url").fill("https://example.com/x");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page).toHaveURL(/\/offers$/);
    expect(await beforeUnloadPrevented(page)).toBe(false);
  });

  test("Create Flow 草稿脏时 beforeunload 生效；放弃草稿后静默", async ({ page }) => {
    await mockEditorApi(page, {
      campaigns: [{ id: "1", name: "Campaign One", state: "active", default_offer_id: "", default_source_id: "" }],
    });
    await page.goto("/campaigns/1");
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    const createDialog = createDialogOf(page);
    const discard = discardDialogOf(page);
    expect(await beforeUnloadPrevented(page)).toBe(false);
    await page.getByRole("button", { name: "Create Flow", exact: true }).click();
    await expect(createDialog).toBeVisible();
    // 仅打开未填草稿：不算未保存内容。
    expect(await beforeUnloadPrevented(page)).toBe(false);
    await createDialog.getByLabel("Flow name", { exact: true }).fill("Draft before unload");
    await expect.poll(() => beforeUnloadPrevented(page)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(discard).toBeVisible();
    await discard.getByTestId("confirm-accept").click();
    await expect(createDialog).toBeHidden();
    await expect.poll(() => beforeUnloadPrevented(page)).toBe(false);
  });

  test("Create Flow 草稿脏时浏览器后退被拦截；取消后留在 Campaign 且草稿保留", async ({ page }) => {
    await mockEditorApi(page, {
      campaigns: [{ id: "1", name: "Campaign One", state: "active", default_offer_id: "", default_source_id: "" }],
    });
    await page.goto("/campaigns");
    await expect(page.getByTestId("object-list-campaigns")).toBeVisible();
    await page.locator('a.tc-campaign-name[href="/campaigns/1"]').click();
    await expect(page).toHaveURL(/\/campaigns\/1$/);
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    const createDialog = createDialogOf(page);
    await page.getByRole("button", { name: "Create Flow", exact: true }).click();
    await createDialog.getByLabel("Flow name", { exact: true }).fill("Draft before back");
    await page.evaluate(() => history.back());
    const leave = await expectLeaveConfirm(page);
    await expect(page).toHaveURL(/\/campaigns\/1$/);
    await leave.getByTestId("confirm-cancel").click();
    await expect(leave).toBeHidden();
    await expect(createDialog).toBeVisible();
    await expect(createDialog.getByLabel("Flow name", { exact: true })).toHaveValue("Draft before back");
  });
});
