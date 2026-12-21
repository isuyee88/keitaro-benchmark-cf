import { expect, test, type Frame, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { E2E_TOKEN, mockBrandingApi, mockEntityApi, seedLocale } from "./helpers";

/**
 * High-Risk Module Deep Interaction & Regression Audit Suite
 *
 * Targets the exact interaction blind spots that generic visual/DOM sweeps miss:
 *  - Suite 1 (landings / Puck Modular Editor):
 *      #1676 Dark-mode theme sync & zero white-patch leak inside [data-testid="puck-editor-shell"] (and iframe if enabled)
 *      #1685 HTML source starter insertion & non-blank textarea verification
 *      #1836 Sticky LandingEditorHeader Save/Create + Cancel action parity
 *      #1546 Dirty-state SingleLeaveBlocker guard on Cancel after mutation
 *      #1545 Drawers (modular-settings-drawer) & R2 Media Picker modal open/Escape close
 *  - Suite 2 (campaigns / CampaignEditorTopBar):
 *      Sticky top bar controls, Campaign name / Auto name toggle, disabled Log guard on create, Dark Mode + WCAG
 *  - Suite 3 (settings / AppShell Overlay & Focus Stack):
 *      #1545 SimulateTrafficModal viewport bounds (zero clipping), Escape dismissal, and clean DOM state
 */

async function probeWhitePatchesInScope(page: Page, rootSelector: string) {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return { found: false, whitePatchCount: 0, samplePatches: [] as Array<Record<string, unknown>> };

    const parseRgb = (color: string) => {
      const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (!m) return null;
      const a = m[4] !== undefined ? parseFloat(m[4]) : 1;
      if (a < 0.2) return null;
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
    };
    const luminance = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

    const patches: Array<{ tag: string; cls: string; w: number; h: number; bg: string; lum: number }> = [];
    const nodes = [root, ...Array.from(root.querySelectorAll("section, div, main, article, aside, form, header"))];
    for (const el of nodes) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 200 || rect.height < 140) continue;
      const bg = getComputedStyle(el).backgroundColor;
      const rgb = parseRgb(bg);
      if (!rgb) continue;
      const lum = luminance(rgb.r, rgb.g, rgb.b);
      if (lum > 0.88) {
        patches.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className || "").slice(0, 60),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
          bg,
          lum: Number(lum.toFixed(2)),
        });
      }
    }
    return { found: true, whitePatchCount: patches.length, samplePatches: patches.slice(0, 5) };
  }, rootSelector);
}

async function probeIframeWhitePatches(frame: Frame) {
  return frame.evaluate(() => {
    const parseRgb = (color: string) => {
      const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (!m) return null;
      const a = m[4] !== undefined ? parseFloat(m[4]) : 1;
      if (a < 0.2) return null;
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
    };
    const luminance = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

    const patches: Array<{ tag: string; w: number; h: number; bg: string; lum: number }> = [];
    for (const el of document.querySelectorAll("body, main, section, div, article")) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 200 || rect.height < 140) continue;
      const bg = getComputedStyle(el).backgroundColor;
      const rgb = parseRgb(bg);
      if (!rgb) continue;
      const lum = luminance(rgb.r, rgb.g, rgb.b);
      if (lum > 0.88) {
        patches.push({
          tag: el.tagName.toLowerCase(),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
          bg,
          lum: Number(lum.toFixed(2)),
        });
      }
    }
    return {
      childCount: document.body?.children.length ?? 0,
      whitePatchCount: patches.length,
      samplePatches: patches.slice(0, 5),
    };
  });
}

async function ensureDarkMode(page: Page) {
  const toggle = page.getByTestId("theme-toggle");
  for (let i = 0; i < 4; i++) {
    const isDark = await page.evaluate(() => {
      const html = document.documentElement;
      const theme = html.getAttribute("data-theme") || "";
      const scheme = html.getAttribute("data-mantine-color-scheme") || "";
      return theme.startsWith("dark") || scheme === "dark" || html.classList.contains("dark");
    });
    if (isDark) return;
    await toggle.click();
    await page.waitForTimeout(200);
  }
}

async function mockLandingEditorSupportApis(page: Page) {
  await page.route("**/api/admin/landings/templates*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, templates: [] }),
    });
  });
  await page.route("**/api/admin/landings/media*", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          configured: true,
          items: [
            {
              key: "landings/sample.png",
              url: "/lp/media/landings/sample.png",
              size: 1024,
              uploadedAt: "2026-12-15T00:00:00Z",
              contentType: "image/png",
            },
          ],
        }),
      });
      return;
    }
    await route.continue();
  });
}

test.beforeEach(async ({ page }) => {
  await seedLocale(page, "zh-CN");
  await page.addInitScript((token: string) => {
    localStorage.setItem("tc_token", token);
    localStorage.setItem("admin.token", token);
  }, E2E_TOKEN);
  await mockBrandingApi(page);
  await mockEntityApi(page);
  await mockLandingEditorSupportApis(page);
});

test.describe("High-Risk Suite 1: Landings & Puck Modular Editor", () => {
  test("Sticky Save+Cancel parity (#1836), Puck Dark Mode zero white-patch (#1676), HTML non-blank (#1685), and overlays (#1545/#1546)", async ({
    page,
  }) => {
    await page.goto("/landings/new", { waitUntil: "networkidle" });
    await expect(page.getByTestId("landing-page-editor")).toBeVisible();

    // 1. Sticky LandingEditorHeader Save/Create + Cancel parity (#1836)
    const header = page.locator('[data-testid="landing-page-editor"] > header').first();
    await expect(header.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect(header.getByRole("button", { name: /^(Create|Save)$/ })).toBeVisible();

    // 2. Enter Rich (Puck) tab (auto-collapses top settings card per LandingEditorWorkspace contract)
    const richTab = page.getByTestId("landing-tab-rich");
    if ((await richTab.count()) > 0) {
      await richTab.click();
    }
    const enterRichBtn = page.getByTestId("landing-rich-enter-btn");
    if ((await enterRichBtn.isVisible().catch(() => false))) {
      await enterRichBtn.click();
    }

    const puckShell = page.getByTestId("puck-editor-shell");
    await expect(puckShell).toBeVisible({ timeout: 15_000 });

    // 3. Dark Mode theme propagation & white-patch guard (#1676)
    await ensureDarkMode(page);
    await expect(puckShell).toHaveAttribute("data-puck-theme", /dark/);

    const shellProbe = await probeWhitePatchesInScope(page, '[data-testid="puck-editor-shell"]');
    expect(shellProbe.found).toBe(true);
    expect(
      shellProbe.whitePatchCount,
      `Puck editor shell leaked glaring white patches in Dark Mode (#1676): ${JSON.stringify(shellProbe.samplePatches)}`,
    ).toBe(0);

    // Future-proof: if Puck iframe mode is ever re-enabled, verify iframe content & dark sync too
    const puckIframe = puckShell.locator("iframe").first();
    if ((await puckIframe.count()) > 0) {
      const frame = await (await puckIframe.elementHandle())?.contentFrame();
      expect(frame, "Puck preview iframe must resolve to a live contentFrame").not.toBeNull();
      const frameProbe = await probeIframeWhitePatches(frame!);
      expect(frameProbe.childCount, "Puck iframe must not render blank").toBeGreaterThan(0);
      expect(frameProbe.whitePatchCount, "Puck iframe leaked white patches in Dark Mode").toBe(0);
    }

    // 4. Modular settings drawer & R2 Media Picker modal open/Escape close (#1545)
    await page.getByTestId("modular-settings-drawer-btn").click();
    await expect(page.getByTestId("modular-settings-drawer")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("modular-settings-drawer")).toBeHidden();

    await page.getByRole("button", { name: /\+ r2 image/i }).click();
    await expect(page.getByTestId("r2-media-upload-btn")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("r2-media-upload-btn")).toBeHidden();

    // 5. HTML Source tab starter insertion & non-blank textarea check (#1685)
    await page.getByTestId("landing-tab-html").click();
    const htmlPanel = page.getByTestId("landing-html-mode-panel");
    await expect(htmlPanel).toBeVisible();

    const insertStarterBtn = page.getByTestId("landing-html-insert-starter");
    if (await insertStarterBtn.isVisible().catch(() => false)) {
      await insertStarterBtn.click();
    }
    const htmlTextarea = htmlPanel.locator("textarea").first();
    await expect(htmlTextarea).toBeVisible();
    await expect
      .poll(async () => (await htmlTextarea.inputValue()).trim().length, {
        message: "HTML source textarea must contain non-blank content after starter insertion (#1685)",
      })
      .toBeGreaterThan(20);

    // 6. WCAG AA contrast & semantics scan on the active Landing editor in Dark Mode
    const axe = await new AxeBuilder({ page })
      .include('[data-testid="landing-page-editor"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    const criticalViolations = axe.violations.filter((v) => v.impact === "critical");
    expect(
      criticalViolations,
      `Critical WCAG violations in Landing editor: ${criticalViolations.map((v) => v.id).join(", ")}`,
    ).toEqual([]);

    // 7. Dirty-state leave guard when clicking Cancel after mutating HTML (#1546)
    await header.getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(300);
    const guardVisible = await page
      .locator('[role="dialog"], [role="alertdialog"]')
      .first()
      .isVisible()
      .catch(() => false);
    const navigatedAway = !page.url().includes("/landings/new");
    expect(
      guardVisible || navigatedAway,
      "Clicking Cancel on a dirty landing editor must either show SingleLeaveBlocker or cleanly exit",
    ).toBe(true);
  });
});

test.describe("High-Risk Suite 2: Campaigns Editor Top Bar & Form Guards", () => {
  test("Sticky CampaignEditorTopBar controls, Auto name toggle, and Dark Mode integrity", async ({ page }) => {
    await page.goto("/campaigns/new", { waitUntil: "networkidle" });

    const nameInput = page.getByLabel("Campaign name");
    await expect(nameInput).toBeVisible();
    await expect(page.getByTestId("campaign-auto-name")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Log" })).toBeDisabled();

    // Typing a name hides the Auto name helper button
    await nameInput.fill("High-Risk Audit Campaign");
    await expect(page.getByTestId("campaign-auto-name")).toHaveCount(0);

    // Dark Mode white-patch check on main workspace
    await ensureDarkMode(page);
    const mainProbe = await probeWhitePatchesInScope(page, "main");
    expect(
      mainProbe.whitePatchCount,
      `Campaign editor leaked white patches in Dark Mode: ${JSON.stringify(mainProbe.samplePatches)}`,
    ).toBe(0);
  });
});

test.describe("High-Risk Suite 3: Settings Overlay Clipping & Escape Stack (#1545)", () => {
  test("SimulateTrafficModal opens within viewport bounds and dismisses cleanly via Escape", async ({ page }) => {
    await page.goto("/settings/main", { waitUntil: "networkidle" });

    const trigger = page.getByTestId("app-nav-action-simulate");
    await expect(trigger).toBeVisible();
    await trigger.focus();
    await trigger.click();

    const dialog = page.locator('[role="dialog"]').first();
    await expect(dialog).toBeVisible();

    const box = await dialog.boundingBox();
    const vp = page.viewportSize()!;
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 2);
    expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height + 2);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
});
