import { expect, test } from "@playwright/test";

import { mockEditorApi } from "./entity-editor-helpers";

// 模块统一验收链（#610/#612/#621/#615 共用 fixture）：
// 创建 → 字段错误 → 修正 → 保存（单次成功写）→ 列表可见 → 重开编辑 → 未保存离开保护。
// 同一条 fixture 持久（store 在测试会话内保持），浏览器槽由协调器分配。

test.describe("实体编辑模块连贯业务链", () => {
  test("创建→错→修正→保存→重开→未保存离开（同 fixture 单次成功写）", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    fixture.saveHook = async (request, _body, name) => {
      if (name !== "offers") return undefined;
      const body = (request.postDataJSON() ?? {}) as { url?: string };
      if (body.url?.includes("bad")) {
        return {
          status: 400,
          body: {
            ok: false,
            status: 400,
            error: "validation failed",
            issues: [
              { path: "name", message: "Name is required" },
              { path: "url", message: "URL must be https" },
            ],
          },
        };
      }
      return undefined; // 修正后走默认 201
    };

    // 1) 创建并触发字段错误
    await page.goto("/offers");
    await page.getByTestId("object-create").click();
    await expect(page).toHaveURL(/\/offers\/new$/);
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible(); // modal 真正挂载后再操作
    await page.getByTestId("field-offers-name").fill("Journey Offer");
    await page.getByTestId("field-offers-url").fill("https://bad.example/x");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByTestId("field-error-offers-name")).toHaveText("Name is required");
    await expect(page.getByTestId("field-error-offers-url")).toHaveText("URL must be https");
    expect(fixture.saveRequests.filter((r) => r.method === "POST" && r.name === "offers")).toHaveLength(1);
    // 输入保留
    await expect(page.getByTestId("field-offers-name")).toHaveValue("Journey Offer");

    // 2) 修正后保存成功（第二次 POST 成功），列表可见
    await page.getByTestId("field-offers-url").fill("https://good.example/x");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page).toHaveURL(/\/offers$/);
    const posts = fixture.saveRequests.filter((r) => r.method === "POST" && r.name === "offers");
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ body: { name: "Journey Offer", url: "https://good.example/x" } });
    expect(fixture.store.offers).toHaveLength(1);
    await expect(page.getByRole("link", { name: "Journey Offer" })).toBeVisible();

    // 3) 重开编辑
    await page.getByRole("link", { name: "Journey Offer" }).click();
    await expect(page).toHaveURL(/\/offers\/[^/]+$/);
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();

    // 4) 未保存离开保护：改 Name 后关闭 → confirm 放弃 → 离开；不做任何写
    const seen: string[] = [];
    page.on("dialog", (dialog) => {
      seen.push("blocked");
      void dialog.accept();
    });
    await page.getByTestId("field-offers-name").fill("Journey Offer Edited");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.poll(() => seen.length, `预期 1 个确认框，实得 ${seen.length}`).toBe(1);
    expect(seen).toEqual(["blocked"]);
    await expect(page).toHaveURL(/\/offers$/);
    expect(fixture.saveRequests.filter((r) => r.method === "PUT")).toHaveLength(0);
  });

  test("干净关闭与保存成功均无确认（负控）", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    await page.goto("/offers");
    await page.getByTestId("object-create").click();
    await expect(page).toHaveURL(/\/offers\/new$/);
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible(); // modal 挂载后再 Esc（负控）
    // 未改动直接 Esc：无 confirm
    const seen: string[] = [];
    page.on("dialog", (dialog) => {
      seen.push("blocked");
      void dialog.dismiss();
    });
    await page.keyboard.press("Escape");
    await expect.poll(() => seen.length).toBe(0);
    expect(seen).toEqual([]);
    await expect(page).toHaveURL(/\/offers$/);

    // 成功保存：无 confirm 且单次写
    await page.getByTestId("object-create").click();
    await expect(page).toHaveURL(/\/offers\/new$/);
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
    await page.getByTestId("field-offers-name").fill("Clean Save");
    await page.getByTestId("field-offers-url").fill("https://example.com/clean");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect.poll(() => seen.length).toBe(0);
    expect(seen).toEqual([]);
    await expect(page).toHaveURL(/\/offers$/);
    expect(fixture.saveRequests.filter((r) => r.method === "POST")).toHaveLength(1);
  });
});
