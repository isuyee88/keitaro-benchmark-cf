// cdp-maxconv.mjs — 连接 Edge CDP(127.0.0.1:9222)，驱动 maxconv.com 标签页逐帧截图。
// 只读驱动：截图 + DOM 快照，不提交/修改外部站点数据。
// 用法:
//   node ops/scripts/dev/parity/cdp-maxconv.mjs shot --url <或留空沿用当前tab> --name <slug>
//   node ops/scripts/dev/parity/cdp-maxconv.mjs list
import { chromium } from "playwright";

const CDP = "http://127.0.0.1:9222";
const OUT = "tmp/parity-maxconv";

const cmd = process.argv[2];
const arg = (k) => {
  const i = process.argv.indexOf("--" + k);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const browser = await chromium.connectOverCDP(CDP);
const pages = browser.contexts().flatMap((c) => c.pages());

if (cmd === "list") {
  for (const p of pages) console.log(p.url(), "::", (await p.title()));
  await browser.close();
  process.exit(0);
}

if (cmd === "shot") {
  const wantUrl = arg("url") || "maxconv";
  const name = arg("name") || "maxconv";
  let page = pages.find((p) => p.url().includes("maxconv")) || pages[0];
  if (wantUrl && wantUrl !== "maxconv") {
    page = pages.find((p) => p.url().includes(wantUrl)) || page;
  }
  // 若用户传了显式非 maxconv 的 URL 目标，可能需导航；默认沿用现有 tab 不动。
  if (arg("goto") || (arg("url") && !page.url().includes("maxconv") && !wantUrl.includes("maxconv"))) {
    await page.goto(arg("url"), { waitUntil: "networkidle", timeout: 30000 }).catch(() => {});
  }
  await page.bringToFront();
  const { default: fs } = await import("node:fs");
  const { default: path } = await import("node:path");
  fs.mkdirSync(path.join(OUT, "shots"), { recursive: true });
  const out = path.join(OUT, "shots", `${name}.png`);
  await page.screenshot({ path: out, fullPage: false });
  console.log("saved:", out);
  console.log("url:", page.url());
  await browser.close();
  process.exit(0);
}

console.log("unknown cmd", cmd);
process.exit(1);