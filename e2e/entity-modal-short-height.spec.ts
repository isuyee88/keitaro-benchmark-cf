import { expect, test, type Page } from "@playwright/test";

import { mockEditorApi } from "./entity-editor-helpers";
import { seedLocale } from "./helpers";

// #610（B05）→ #1540/F-MODAL-04：整页编辑器（#1148 起）的提交操作栏必须固化，长表单滚到底后
// Save/Cancel 仍在视口内且可操作。旧断言以 data-testid="entity-modal" 为锚点，但 offers/landings/
// sources 已分别迁到 fullpage-entity-editor / landing-page-editor / object-editor，本文件随之重写。
//
// 200% 真实浏览器缩放由独立验收者以 chrome.tabs.setZoom(2) 闭环；这里用等效 640×360 真实
// setViewportSize 短布局复验（与旧文件相同口径）。

const OBJECTS = [
  { kind: "offer", path: "/offers/o1", editor: "fullpage-entity-editor", submit: "Save" },
  { kind: "landing", path: "/landings/l1", editor: "landing-page-editor", submit: "Save" },
  { kind: "source", path: "/sources/new", editor: "object-editor", submit: "Create" },
] as const;

const VIEWPORTS = [
  { width: 390, height: 420 },
  { width: 768, height: 420 },
  { width: 390, height: 844 },
  { width: 1280, height: 720 },
] as const;

const SEED = {
  landings: [{ id: "l1", name: "Landing One", type: "local", state: "active", html: "<h1>One</h1>" }],
  networks: [{ id: "n1", name: "Network One", status: "active" }],
  offers: [
    {
      id: "o1",
      name: "Offer One",
      url: "https://example.com/o1",
      network_id: "n1",
      country: '["US"]',
      status: "active",
    },
  ],
  sources: [{ id: "s1", name: "Source One", type: "other", status: "active" }],
  campaigns: [{ id: "1", name: "Campaign One", state: "active", default_offer_id: "", default_source_id: "" }],
};

test.beforeEach(async ({ page }) => {
  await seedLocale(page);
});

function fullyInside(box: { x: number; y: number; width: number; height: number }, width: number, height: number) {
  return box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1;
}

/** 滚到页面底部（长表单最坏位置）后，主/次操作按钮仍在视口内且可 trial click。 */
async function verifyStickyActions(page: Page, editorTestId: string, submitLabel: string) {
  const editor = page.getByTestId(editorTestId);
  await expect(editor).toBeVisible();
  // 新布局没有 modal 容器（旧 spec 的锚点已过时）。
  await expect(page.getByTestId("entity-modal")).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  // 等 sticky 布局稳定（滚动位置在下一帧才反映）。
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const submit = editor.getByRole("button", { name: submitLabel, exact: true });
  const cancel = editor.getByRole("button", { name: "Cancel", exact: true });
  await expect(submit).toBeVisible();
  await expect(submit).toBeEnabled();
  await expect(cancel).toBeVisible();
  const size = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
  }));
  const [submitBox, cancelBox] = await Promise.all([submit.boundingBox(), cancel.boundingBox()]);
  expect(submitBox, "主按钮越出视口").not.toBeNull();
  expect(cancelBox, "Cancel 越出视口").not.toBeNull();
  expect(fullyInside(submitBox!, size.innerWidth, size.innerHeight), `主按钮越界 ${JSON.stringify(submitBox)}`).toBe(
    true,
  );
  expect(fullyInside(cancelBox!, size.innerWidth, size.innerHeight), `Cancel 越界 ${JSON.stringify(cancelBox)}`).toBe(
    true,
  );
  // 可触达性：Playwright actionability（可见/稳定/不被遮挡/可接收事件）。
  await submit.click({ trial: true });
  await cancel.click({ trial: true });
}

test.describe("#610/#1540 整页编辑器短视口操作栏可达", () => {
  for (const obj of OBJECTS) {
    for (const vp of VIEWPORTS) {
      test(`${obj.kind} @${vp.width}×${vp.height}：滚到底后主/次操作仍可见可点`, async ({ page }) => {
        await mockEditorApi(page, SEED);
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto(obj.path);
        await verifyStickyActions(page, obj.editor, obj.submit);
      });
    }
  }

  test("offer @等效 640×360 短布局（真实 setViewportSize）：操作栏完整可见", async ({ page }) => {
    await mockEditorApi(page, SEED);
    await page.setViewportSize({ width: 640, height: 360 });
    await page.goto("/offers/o1");
    await verifyStickyActions(page, "fullpage-entity-editor", "Save");
  });

  test("offer @390×420：表单内 Enter 提交与唯一 Save 按钮（无重复提交）", async ({ page }) => {
    const fixture = await mockEditorApi(page, SEED);
    await page.setViewportSize({ width: 390, height: 420 });
    await page.goto("/offers/new");
    const editor = page.getByTestId("fullpage-entity-editor");
    await expect(editor).toBeVisible();
    await page.getByTestId("field-offers-name").fill("Tabbed Offer");
    await page.getByTestId("field-offers-network_id").click();
    await page.getByRole("option", { name: /Network One/ }).click();
    await page.locator('select[aria-label="Countries"]').selectOption("US");
    await page.getByTestId("field-offers-url").fill("https://example.com/tab");
    // 主操作按钮全页唯一（header 固定栏），不存在第二个同名 Save/Create。
    await expect(page.getByRole("button", { name: "Create", exact: true })).toHaveCount(1);
    await page.getByTestId("field-offers-url").press("Enter");
    await expect.poll(() => fixture.saveRequests.length).toBe(1);
    expect(fixture.saveRequests[0]).toMatchObject({
      method: "POST",
      name: "offers",
      body: { name: "Tabbed Offer" },
    });
  });
});

test.describe("#1540 长表单操作栏锚点（滚动容器内）", () => {
  test("flows 编辑：长 Schema 表单滚到底后 Save 仍可点", async ({ page }) => {
    await mockEditorApi(page, {
      ...SEED,
      flows: [
        {
          id: "f1",
          name: "Flow One",
          state: "inactive",
          is_default: 0,
          landing_offer_mode: "paired",
          schema_revision: "r1",
          schema_rows: Array.from({ length: 12 }, (_, i) => ({
            landing_id: "",
            offer_id: "",
            weight: 100,
            position: i,
          })),
        },
      ],
    });
    await page.setViewportSize({ width: 390, height: 420 });
    await page.goto("/flows/f1?tab=Schema");
    await verifyStickyActions(page, "fullpage-entity-editor", "Save");
  });
});
