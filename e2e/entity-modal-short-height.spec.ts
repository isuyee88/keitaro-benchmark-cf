import { expect, test, type Locator, type Page } from "@playwright/test";

import { mockEditorApi } from "./entity-editor-helpers";

// #610（B05）：普通实体弹窗在短视口裁掉提交操作栏——390×420/768×420 为原失效场景，
// 390×844 与 1280×720 为对照；修复后 header/正文/操作栏在 flex 布局下完整可见。
// 200% 真实浏览器缩放由独立验收者以 chrome.tabs.setZoom(2) 闭环（.gstack/b-real-page-zoom/evidence.json，
// 同冻结 EntityEditor 10a5b150）；本文件用等效 640×360 真实 setViewportSize 短布局复验。Tab 走真实焦点序列。

// 提交按钮按各实体真实 submitLabel（entity-ui.ts：offer/source=Create，landing=Save）。
const OBJECTS = [
  { kind: "offer", path: "/offers/new", submit: "Create" },
  { kind: "landing", path: "/landings/new", submit: "Save" },
  { kind: "source", path: "/sources/new", submit: "Create" },
] as const;

const VIEWPORTS = [
  { width: 390, height: 420 },
  { width: 768, height: 420 },
  { width: 390, height: 844 },
  { width: 1280, height: 720 },
] as const;

function fullyInside(box: { x: number; y: number; width: number; height: number }, width: number, height: number) {
  return box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1;
}

async function verifyDialogReachable(page: Page, submitLabel: string) {
  const dialog = page.getByTestId("entity-modal");
  const footer = page.locator('[data-testid="entity-form"] > div:last-child');
  await expect(dialog).toBeVisible();
  await expect(footer).toBeVisible();
  const [d, f, create] = await Promise.all([
    dialog.boundingBox(),
    footer.boundingBox(),
    page.getByRole("button", { name: submitLabel, exact: true }).boundingBox(),
  ]);
  const size = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
  }));
  expect(d, "dialog 越出视口").not.toBeNull();
  expect(f, "footer 越出视口").not.toBeNull();
  expect(create, "主按钮不存在").not.toBeNull();
  expect(fullyInside(d!, size.innerWidth, size.innerHeight), `dialog 越界 ${JSON.stringify(d)}`).toBe(true);
  expect(fullyInside(f!, size.innerWidth, size.innerHeight), `footer 越界 ${JSON.stringify(f)}`).toBe(true);
  expect(fullyInside(create!, size.innerWidth, size.innerHeight), `主按钮越界 ${JSON.stringify(create)}`).toBe(true);
  // 可触达性：Playwright actionability（可见/稳定/不被遮挡/可接收事件）。
  await page.getByRole("button", { name: submitLabel, exact: true }).click({ trial: true });
  await page.getByRole("button", { name: "Cancel", exact: true }).click({ trial: true });
  await page.getByRole("button", { name: "关闭", exact: true }).click({ trial: true });
}

/** 真实 Tab 焦点遍历：从当前焦点起逐次 Tab，直到目标元素获得焦点（上限 60 步）。 */
async function tabUntilFocused(page: Page, target: Locator): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    const focused = await target.evaluate((el) => el === document.activeElement);
    if (focused) return true;
  }
  return false;
}

test.describe("#610 实体弹窗短视口操作栏可达", () => {
  for (const obj of OBJECTS) {
    for (const vp of VIEWPORTS) {
      test(`${obj.kind} @${vp.width}×${vp.height}：dialog/footer/主按钮完整可见`, async ({ page }) => {
        await mockEditorApi(page);
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto(obj.path);
        await expect(page.getByTestId("entity-modal")).toBeVisible();
        await verifyDialogReachable(page, obj.submit);
      });
    }
  }

  test("offer @等效 640×360 短布局（真实 setViewportSize）：操作栏完整可见", async ({ page }) => {
    // 200% 真实浏览器缩放证据由独立验收者以 chrome.tabs.setZoom(2) 闭环
    // （root .gstack/b-real-page-zoom/evidence.json，同冻结 EntityEditor 10a5b150，几何+命中+trial 全过）；
    // 这里用等价的真实布局 640×360（等价桌面 1280×720@200% 的 CSS 视口）在标准矩阵内复验，
    // 不再使用会伪造「等效」的 CDP setPageScaleFactor。
    await mockEditorApi(page);
    await page.setViewportSize({ width: 640, height: 360 });
    await page.goto("/offers/new");
    await expect(page.getByTestId("entity-modal")).toBeVisible();
    await verifyDialogReachable(page, "Create");
  });

  test("offer @390×420：真实 Tab 序列到达主按钮并可 Enter 提交", async ({ page }) => {
    const fixture = await mockEditorApi(page);
    await page.setViewportSize({ width: 390, height: 420 });
    await page.goto("/offers/new");
    await expect(page.getByTestId("entity-modal")).toBeVisible();
    await page.getByTestId("field-offers-name").fill("Tabbed Offer");
    await page.getByTestId("field-offers-url").fill("https://example.com/tab");
    const create = page.getByRole("button", { name: "Create", exact: true });
    expect(await tabUntilFocused(page, create), "Tab 无法到达主按钮").toBe(true);
    await page.keyboard.press("Enter");
    await expect.poll(() => fixture.saveRequests.length).toBe(1);
    expect(fixture.saveRequests[0]).toMatchObject({ method: "POST", name: "offers", body: { name: "Tabbed Offer" } });
  });

  test("offer 编辑 @390×420：Save 操作栏完整可见可触达", async ({ page }) => {
    const fixture = await mockEditorApi(page, {
      offers: [{ id: "o1", name: "Existing Offer", url: "https://example.com/o1", status: "active" }],
    });
    await page.setViewportSize({ width: 390, height: 420 });
    await page.goto("/offers/o1");
    await expect(page.getByTestId("entity-modal")).toBeVisible();
    await verifyDialogReachable(page, "Save");
    expect(fixture.store.offers).toHaveLength(1);
  });

  test("offer @390×420：长选项下拉可打开并选择（真实控件，Settings tab 的 offer_type）", async ({ page }) => {
    await mockEditorApi(page);
    await page.setViewportSize({ width: 390, height: 420 });
    await page.goto("/offers/new");
    await expect(page.getByTestId("entity-modal")).toBeVisible();
    // offer_type 位于 offers 的 Settings tab（TAB_FIELDS.offers.Settings）；先切 tab 再操作真实 select。
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const offerType = page.getByTestId("field-offers-offer_type");
    await expect(offerType).toBeVisible();
    // 短屏正文滚动区：先滚到控件可见再测（旧几何断言未滚动即测会误判）。
    await offerType.scrollIntoViewIfNeeded();
    await offerType.selectOption("preload");
    await expect(offerType).toHaveValue("preload");
    const box = await offerType.boundingBox();
    expect(box).not.toBeNull();
    const size = await page.evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight }));
    expect(
      box!.x >= 0 &&
        box!.x + box!.width <= size.innerWidth + 1 &&
        box!.y >= 0 &&
        box!.y + box!.height <= size.innerHeight + 1,
      `长下拉控件越界 ${JSON.stringify(box)}`,
    ).toBe(true);
  });
});
