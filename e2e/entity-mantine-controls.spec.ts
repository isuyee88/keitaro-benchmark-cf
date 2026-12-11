import { expect, test } from "@playwright/test";

import { mockEditorApi } from "./entity-editor-helpers";

function contrast(foreground: string, background: string) {
  const luminance = (rgb: string) => {
    const channels = rgb
      .match(/[\d.]+/g)!
      .slice(0, 3)
      .map(Number)
      .map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const a = luminance(foreground),
    b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

for (const theme of ["light", "soft", "dark", "dark-hc"]) {
  test(`entity primary action retains readable foreground (${theme})`, async ({ page }) => {
    await mockEditorApi(page);
    await page.addInitScript((value) => localStorage.setItem("tc-theme", value), theme);
    await page.goto("/offers/new");
    const button = page.getByRole("button", { name: "Create", exact: true });
    await expect(button).toBeVisible();
    await expect(button).toBeEnabled();
    const colors = await button.evaluate((element) => {
      const style = getComputedStyle(element);
      return { foreground: style.color, background: style.backgroundColor };
    });
    expect(contrast(colors.foreground, colors.background)).toBeGreaterThanOrEqual(4.5);
  });
}

test("landing HTML remains editable without an unbounded editor height", async ({ page }) => {
  await mockEditorApi(page);
  await page.goto("/landings/new");
  const html = page.getByTestId("field-landings-html");
  await expect(html).toBeVisible();
  const value = Array.from({ length: 300 }, (_, index) => `<p>Landing line ${index}</p>`).join("\n");
  await html.fill(value);
  await expect(html).toHaveValue(value);
  await expect.poll(async () => (await html.boundingBox())!.height).toBeLessThan(400);
  expect(await html.evaluate((element) => getComputedStyle(element).fontFamily)).toMatch(/mono/i);
});

test("campaign flow refresh retains its input-sized target", async ({ page }) => {
  await mockEditorApi(page, { campaigns: [{ id: "1", name: "Target campaign", state: "active" }] });
  await page.goto("/campaigns/1");
  const refresh = page.getByRole("button", { name: "刷新 Flows", exact: true });
  await expect(refresh).toBeVisible();
  const box = (await refresh.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(36);
  expect(box.height).toBeGreaterThanOrEqual(36);
});
