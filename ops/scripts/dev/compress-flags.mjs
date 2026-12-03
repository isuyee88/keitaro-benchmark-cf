#!/usr/bin/env node
// ops/scripts/dev/compress-flags.mjs
// #681：将 public/icons/flags/ 中超过 10 KB 的复杂国徽 SVG（渲染尺寸仅 20×15 px）
// 用 Playwright Chromium 按 2x Retina（40×30 px）无损光栅化为 WebP/PNG 内嵌轻量 SVG，
// 保持 /icons/flags/<code >.svg 路径与 640x480 viewBox 完全不变，体积削减 ~90%+。

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const FLAGS_DIR = resolve("public/icons/flags");
const MIN_BYTES = 10_000;
const DRY_RUN = process.argv.includes("--dry-run");

async function main() {
  const candidates = readdirSync(FLAGS_DIR)
    .filter((f) => f.endsWith(".svg"))
    .map((name) => ({ name, path: join(FLAGS_DIR, name), size: statSync(join(FLAGS_DIR, name)).size }))
    .filter((item) => item.size >= MIN_BYTES)
    .sort((a, b) => b.size - a.size);

  console.log(`[compress-flags] Found ${candidates.length} flag SVGs >= ${MIN_BYTES} bytes`);
  if (candidates.length === 0) return;

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 40, height: 30 }, deviceScaleFactor: 1 });

  let totalBefore = 0;
  let totalAfter = 0;
  let updated = 0;

  try {
    for (const item of candidates) {
      totalBefore += item.size;
      const svg = readFileSync(item.path, "utf8");
      const styled = svg.replace(/<svg\b/, '<svg style="width:40px;height:30px;display:block"');
      await page.setContent(
        `<!doctype html><html><body style="margin:0;padding:0;overflow:hidden">${styled}</body></html>`,
      );
      const pngBuf = await page.screenshot({ type: "png", omitBackground: true });
      const wrapped = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480"><image width="640" height="480" href="data:image/png;base64,${pngBuf.toString("base64")}"/></svg>\n`;

      if (wrapped.length < item.size) {
        totalAfter += wrapped.length;
        updated += 1;
        if (!DRY_RUN) writeFileSync(item.path, wrapped, "utf8");
        console.log(
          `  [OK] ${item.name}: ${item.size} B -> ${wrapped.length} B (-${Math.round((1 - wrapped.length / item.size) * 100)}%)`,
        );
      } else {
        totalAfter += item.size;
        console.log(`  [SKIP] ${item.name}: kept original (${item.size} B)`);
      }
    }
  } finally {
    await browser.close();
  }

  console.log(
    `[compress-flags] ${DRY_RUN ? "DRY-RUN " : ""}Done: ${updated}/${candidates.length} compressed, ${(totalBefore / 1024).toFixed(1)} KB -> ${(totalAfter / 1024).toFixed(1)} KB (-${Math.round((1 - totalAfter / totalBefore) * 100)}%)`,
  );
}

main().catch((err) => {
  console.error("[compress-flags] fatal:", err);
  process.exit(1);
});
