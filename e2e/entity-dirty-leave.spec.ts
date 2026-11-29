import { expect, test, type Page } from "@playwright/test";

import { mockEditorApi } from "./entity-editor-helpers";

// #612（C05）：编辑器关闭或离开前保护未保存草稿。9 例 = 3 出口（Esc/关闭/浏览器后退）
// ×2（继续编辑/放弃）+ 干净关闭 + 成功保存 + 模拟保存失败；遮罩、慢保存期间继续编辑、
// 顶层+内嵌 Flow 组合守卫（真实入口）附列。confirm 语义：OK=放弃并离开，Cancel=继续编辑。
// dialog 事件异步到达：一律先 await expect.poll 等待真实事件再断言。

async function openNewOffer(page: Page) {
  await page.goto("/offers");
  await expect(page.getByTestId("object-list-offers")).toBeVisible();
  await page.getByTestId("object-create").click();
  await expect(page).toHaveURL(/\/offers\/new$/);
  await expect(page.getByTestId("entity-modal")).toBeVisible();
}

function dialogs(page: Page) {
  const seen: Array<"accepted" | "dismissed"> = [];
  page.on("dialog", (dialog) => {
    void dialog.message();
    seen.push("dismissed");
    void dialog.dismiss();
  });
  return seen;
}

function dialogsAutoAccept(page: Page) {
  const seen: Array<"accepted" | "dismissed"> = [];
  page.on("dialog", (dialog) => {
    void dialog.message();
    seen.push("accepted");
    void dialog.accept();
  });
  return seen;
}

test.describe("#612 未保存草稿离开保护", () => {
  test("Esc + 继续编辑：留在弹窗，输入逐字保留，发出请求 0", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    const seen = dialogs(page);
    await page.keyboard.press("Escape");
    await expect.poll(() => seen.length, `预期 1 个确认框，实得 ${seen.length}`).toBe(1);
    expect(seen).toEqual(["dismissed"]);
    await expect(page).toHaveURL(/\/offers\/new$/);
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Draft Name");
    expect(fixture.saveRequests).toEqual([]);
  });

  test("Esc + 放弃：离开弹窗", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    dialogsAutoAccept(page);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/offers$/);
  });

  test("关闭按钮 + 继续编辑：留在弹窗，输入保留", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    dialogs(page);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(page).toHaveURL(/\/offers\/new$/);
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Draft Name");
  });

  test("关闭按钮 + 放弃：离开弹窗", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    dialogsAutoAccept(page);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(page).toHaveURL(/\/offers$/);
  });

  test("浏览器后退 + 继续编辑：留在弹窗，输入保留", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    const seen = dialogs(page);
    await page.evaluate(() => history.back());
    await expect.poll(() => seen.length, `预期 1 个确认框，实得 ${seen.length}`).toBe(1);
    expect(seen).toEqual(["dismissed"]);
    await expect(page).toHaveURL(/\/offers\/new$/);
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Draft Name");
  });

  test("浏览器后退 + 放弃：回到列表", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    dialogsAutoAccept(page);
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(/\/offers$/);
  });

  test("遮罩点击 + 继续编辑：留在弹窗", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Draft Name");
    dialogs(page);
    await page.getByTestId("entity-modal-backdrop").click({ position: { x: 6, y: 6 } });
    await expect(page).toHaveURL(/\/offers\/new$/);
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Draft Name");
  });

  test("干净关闭（未改动）：无确认直接离开", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    const seen = dialogs(page);
    await page.keyboard.press("Escape");
    await expect.poll(() => seen.length).toBe(0);
    expect(seen).toEqual([]);
    await expect(page).toHaveURL(/\/offers$/);
  });

  test("成功保存：无确认直接离开", async ({ page }) => {
    await mockEditorApi(page);
    await openNewOffer(page);
    await page.getByTestId("field-offers-name").fill("Saved Offer");
    await page.getByTestId("field-offers-url").fill("https://example.com/x");
    const seen = dialogs(page);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect.poll(() => seen.length).toBe(0);
    expect(seen).toEqual([]);
    await expect(page).toHaveURL(/\/offers$/);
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
    dialogs(page);
    await page.keyboard.press("Escape");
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
    const seen: string[] = [];
    page.on("dialog", (dialog) => {
      seen.push("blocked");
      void dialog.dismiss();
    });
    await page.keyboard.press("Escape"); // 整页 Esc：leaveTo=/campaigns
    await expect.poll(() => seen.length, `预期 1 个确认框，实得 ${seen.length}`).toBe(1);
    expect(seen).toEqual(["blocked"]);
    await expect(page).toHaveURL(/\/campaigns\/1$/); // 取消后仍在编辑页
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
    const seen: string[] = [];
    page.on("dialog", (dialog) => {
      seen.push("blocked");
      void dialog.dismiss();
    });
    // 真实入口打开 ?flow=f1 内嵌编辑（不是伪造 popstate）。
    await page.getByTestId("campaign-flow-edit-f1").click();
    await expect(page.getByTestId("entity-modal")).toBeVisible();
    await page.waitForTimeout(200);
    expect(seen).toEqual([]); // 父脏但未离开编辑树：不提示
    // 干净子 Esc 关闭回父：仍不提示（父仍挂载、子不脏）。
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("entity-modal")).toBeHidden();
    await expect(page).toHaveURL(/\/campaigns\/1$/);
    await page.waitForTimeout(200);
    expect(seen).toEqual([]);
    await expect(page.getByLabel("Campaign name")).toHaveValue("Campaign A");
  });

  test("干净父 + 脏子：关闭内嵌需确认，确认后回父", async ({ page }) => {
    await mockEditorApi(page, SEED);
    await page.goto("/campaigns/1");
    await page.getByTestId("campaign-flow-edit-f1").click(); // 真实入口（父干净）
    await expect(page.getByTestId("entity-modal")).toBeVisible();
    await page.getByTestId("field-flows-name").fill("Flow A"); // 子脏
    const seen: string[] = [];
    page.on("dialog", (dialog) => {
      seen.push("blocked");
      void dialog.accept();
    });
    await page.keyboard.press("Escape");
    await expect.poll(() => seen.length, `预期 1 个确认框，实得 ${seen.length}`).toBe(1);
    expect(seen).toEqual(["blocked"]);
    await expect(page).toHaveURL(/\/campaigns\/1$/);
    await expect(page.getByTestId("entity-modal")).toBeHidden();
  });

  test("真离开编辑树：脏父点导航仍提示（组合树仅离开时拦）", async ({ page }) => {
    await mockEditorApi(page, SEED);
    await page.goto("/campaigns/1");
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    await page.getByLabel("Campaign name").fill("Campaign A"); // 父脏
    const seen: string[] = [];
    page.on("dialog", (dialog) => {
      seen.push("blocked");
      void dialog.accept();
    });
    await page.locator('a[href="/offers"]').first().click(); // 真实离开编辑树
    await expect.poll(() => seen.length, `预期 1 个确认框，实得 ${seen.length}`).toBe(1);
    expect(seen).toEqual(["blocked"]);
    await expect(page).toHaveURL(/\/offers$/);
  });
});

test.describe("#612 Domains 批量追加（moreHosts 脏 + 稳定行身份清理）", () => {
  test("空白追加行不误报；有效追加触发离开保护", async ({ page }) => {
    await mockEditorApi(page);
    await page.goto("/domains");
    await page.getByTestId("object-create").click();
    await expect(page).toHaveURL(/\/domains\/new$/);
    await expect(page.getByTestId("entity-modal")).toBeVisible();
    await page.getByRole("button", { name: "Add more", exact: true }).click();
    const seen: string[] = [];
    page.on("dialog", (dialog) => {
      seen.push("blocked");
      void dialog.dismiss();
    });
    // 仅空白追加行：非空有效草稿才 dirty，空白 UI 行不拦截。
    await page.keyboard.press("Escape");
    await expect.poll(() => seen.length).toBe(0);
    expect(seen).toEqual([]);
    await expect(page).toHaveURL(/\/domains$/);
    // 有效追加行：离开被拦截，dismiss 后行保留。
    await page.getByTestId("object-create").click();
    await expect(page).toHaveURL(/\/domains\/new$/);
    await expect(page.getByTestId("entity-modal")).toBeVisible();
    await page.getByRole("button", { name: "Add more", exact: true }).click();
    await page.getByLabel("Add more domain 2").fill("b.example.com");
    await page.keyboard.press("Escape");
    await expect.poll(() => seen.length).toBe(1);
    expect(seen).toEqual(["blocked"]);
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
    await expect(page.getByTestId("entity-modal")).toBeVisible();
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
    await expect(page.getByTestId("entity-modal")).toBeVisible();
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
    await expect(page.getByTestId("entity-modal")).toBeVisible();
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
    await expect(page.getByTestId("entity-modal")).toBeVisible();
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
    await expect(page.getByTestId("entity-modal")).toBeHidden(); // 正常成功退出
    await expect(page).toHaveURL(/\/domains$/);
    // 场景 2：主域名 + 仅空白追加行——原生 validity 不受空白行影响，实际只 POST 主域名一次。
    await page.goto("/domains/new");
    await expect(page.getByTestId("entity-modal")).toBeVisible();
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
    await expect(page.getByTestId("entity-modal")).toBeHidden();
  });
  test("全部为空（主域名与追加行均空）：Add 禁用且不发请求", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    await page.goto("/domains/new");
    await expect(page.getByTestId("entity-modal")).toBeVisible();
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
    const seen: string[] = [];
    page.on("dialog", (dialog) => {
      seen.push(dialog.message());
      void dialog.dismiss();
    });
    await page.keyboard.press("Escape");
    await expect.poll(() => seen.length).toBe(0);
    expect(seen).toEqual([]);
    await expect(page).toHaveURL(/\/campaigns$/);
  });
});
