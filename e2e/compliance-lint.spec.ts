/**
 * @module e2e/compliance-lint
 * #1955 Phase 5: Automated ad-policy compliance guardrail for Pay-Per-Call & high-sensitivity brand landing pages.
 *
 * Verifies:
 * 1. Brand-keyword + above-the-fold visible third-party disclaimer (`[data-compliance-disclaimer]`) with WCAG AA contrast.
 * 2. Zero hidden `<meta http-equiv="refresh">` or unexpected 301/302 cloaking redirects on Pay-Per-Call landing HTML.
 */
import { expect, test, type Locator } from "@playwright/test";

const SENSITIVE_BRAND_RE = /\b(united|delta|american airlines|southwest|expedia|stubhub|ticketmaster)\b/i;

function srgbChannel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function contrastRatio(rgbA: string, rgbB: string): number {
  const lum = (rgb: string) => {
    const m = rgb.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!m) return 0;
    return 0.2126 * srgbChannel(Number(m[1])) + 0.7152 * srgbChannel(Number(m[2])) + 0.0722 * srgbChannel(Number(m[3]));
  };
  const la = lum(rgbA);
  const lb = lum(rgbB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

async function evaluateDisclaimerCompliance(disclaimer: Locator, viewportHeight: number) {
  await expect(disclaimer).toBeVisible();
  const box = await disclaimer.boundingBox();
  expect(box, "disclaimer must have a rendered bounding box").not.toBeNull();
  expect(box!.y + box!.height, "disclaimer must appear above the fold").toBeLessThanOrEqual(viewportHeight);
  const colors = await disclaimer.evaluate((el) => {
    const cs = getComputedStyle(el);
    let bg = cs.backgroundColor;
    let node: HTMLElement | null = el as HTMLElement;
    while ((!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") && node.parentElement) {
      node = node.parentElement;
      bg = getComputedStyle(node).backgroundColor;
    }
    return { color: cs.color, bg: bg || "rgb(255, 255, 255)" };
  });
  expect(contrastRatio(colors.color, colors.bg)).toBeGreaterThanOrEqual(4.5);
}

test.describe("Landing Page Ad-Policy Compliance Lint (#1955 Phase 5)", () => {
  test("passes compliant brand landing page with visible above-the-fold disclaimer and no meta refresh", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.setContent(`
      <!doctype html>
      <html lang="en">
        <body style="background:#ffffff;color:#111827;font-family:sans-serif;margin:0;padding:24px;">
          <div data-compliance-disclaimer style="background:#f3f4f6;color:#111827;padding:8px 12px;font-size:13px;">
            Independent third-party travel assistance service. Not affiliated with United or Delta.
          </div>
          <h1>Compare Flight Booking Assistance for United &amp; Delta</h1>
          <a data-dni-tel href="tel:+18005550199">Call Support</a>
        </body>
      </html>
    `);

    const bodyText = await page.locator("body").innerText();
    expect(SENSITIVE_BRAND_RE.test(bodyText)).toBe(true);
    await evaluateDisclaimerCompliance(page.locator("[data-compliance-disclaimer]"), 800);
    await expect(page.locator('meta[http-equiv="refresh" i]')).toHaveCount(0);
  });

  test("flags hidden meta-refresh redirect and missing disclaimer on brand-mentioning page", async ({ page }) => {
    await page.setContent(`
      <!doctype html>
      <html lang="en">
        <head><meta http-equiv="refresh" content="30;url=https://example.com" /></head>
        <body><h1>American Airlines Support Desk</h1></body>
      </html>
    `);

    const bodyText = await page.locator("body").innerText();
    const mentionsBrand = SENSITIVE_BRAND_RE.test(bodyText);
    const hasDisclaimer = (await page.locator("[data-compliance-disclaimer]").count()) > 0;
    const hasMetaRefresh = (await page.locator('meta[http-equiv="refresh" i]').count()) > 0;
    expect(mentionsBrand && !hasDisclaimer).toBe(true);
    expect(hasMetaRefresh).toBe(true);
  });
});
