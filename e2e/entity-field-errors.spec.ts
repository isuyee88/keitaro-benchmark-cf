import { expect, test } from "@playwright/test";

import { mockEditorApi } from "./entity-editor-helpers";

// #621（E08）：服务端结构化校验错误映射到对应字段（已知路径各显示自己的错误），
// 未知/跨字段路径仍在总提示（data-testid="entity-form-error"）；401/409 与通用错误契约维持；
// 输入保留；失败用例先填合法必填 URL，确保请求真实发出（不被 HTML 校验拦截）。

function issueEnvelope(issues: Array<{ path: string; message: string }>, error = "validation failed") {
  return { status: 400, body: { ok: false, status: 400, error, issues } };
}

test.describe("#621 实体保存字段级错误映射", () => {
  test("已知字段 name/url + 未知路径：字段各显示自己的错误，未知仍入总提示，输入保留", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    fixture.saveHook = async () =>
      issueEnvelope([
        { path: "name", message: "Name is required" },
        { path: "url", message: "URL must be https" },
        { path: "unknown_field", message: "Unknown veto" },
      ]);
    await page.goto("/offers/new");
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
    await page.getByTestId("field-offers-name").fill("My Offer");
    await page.getByTestId("field-offers-url").fill("https://example.com/x");
    await page.getByRole("button", { name: "Create", exact: true }).click();

    await expect(page.getByTestId("field-error-offers-name")).toHaveText("Name is required");
    await expect(page.getByTestId("field-error-offers-url")).toHaveText("URL must be https");
    // #1540/F-CROSS-14：字段错误通过 aria-invalid/aria-describedby 与控件程序化关联。
    const nameInput = page.getByTestId("field-offers-name");
    await expect(nameInput).toHaveAttribute("aria-invalid", "true");
    await expect(nameInput).toHaveAttribute("aria-describedby", "field-error-offers-name");
    await expect(page.getByTestId("field-error-offers-name")).toHaveAttribute("id", "field-error-offers-name");
    const urlInput = page.getByTestId("field-offers-url");
    await expect(urlInput).toHaveAttribute("aria-invalid", "true");
    await expect(urlInput).toHaveAttribute("aria-describedby", "field-error-offers-url");
    await expect(page.getByTestId("field-error-offers-url")).toHaveAttribute("id", "field-error-offers-url");
    // 未知路径不在任何字段下，仍通过总提示保持可见。
    await expect(page.getByTestId("entity-form-error")).toContainText("unknown_field: Unknown veto");
    expect(await page.getByTestId("field-error-offers-unknown_field").count()).toBe(0);
    // 请求确实发出（不被 HTML 校验拦截）且仅一次。
    expect(fixture.saveRequests).toHaveLength(1);
    expect(fixture.saveRequests[0]).toMatchObject({ method: "POST", name: "offers" });
    // 输入保留。
    await expect(page.getByTestId("field-offers-name")).toHaveValue("My Offer");
    await expect(page.getByTestId("field-offers-url")).toHaveValue("https://example.com/x");
  });

  test("服务端通用错误（无 issues）：仅总提示，字段下无错误", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    fixture.saveHook = async () => ({ status: 400, body: { ok: false, status: 400, error: "out of stock" } });
    await page.goto("/offers/new");
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
    await page.getByTestId("field-offers-name").fill("My Offer");
    await page.getByTestId("field-offers-url").fill("https://example.com/x");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByTestId("entity-form-error")).toContainText("out of stock");
    expect(await page.getByTestId("field-error-offers-name").count()).toBe(0);
    await expect(page.getByTestId("field-offers-name")).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.getByTestId("field-offers-name")).not.toHaveAttribute("aria-describedby");
    expect(fixture.saveRequests).toHaveLength(1);
  });

  test("409 唯一冲突契约维持：总提示可见且不跳转", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    fixture.saveHook = async () => ({
      status: 409,
      body: { ok: false, status: 409, error: "unique constraint violated" },
    });
    await page.goto("/offers/new");
    await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
    await page.getByTestId("field-offers-name").fill("dup");
    await page.getByTestId("field-offers-url").fill("https://example.com/dup");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByTestId("entity-form-error")).toContainText("unique constraint violated");
    await expect(page).toHaveURL(/\/offers\/new$/);
    expect(fixture.saveRequests).toHaveLength(1);
  });
});
