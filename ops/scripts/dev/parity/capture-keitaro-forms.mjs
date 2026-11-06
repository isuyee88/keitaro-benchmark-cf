// capture-keitaro-forms.mjs —— M6.0 表单/弹层/登录页基线（只读，不保存任何数据）。
// 依赖 capture-keitaro.mjs 的登录方式；单独跑，避免把 list 页与编辑器混在一张图。
// 用法：node ops/scripts/dev/parity/capture-keitaro-forms.mjs
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const LOGIN = process.env.KEITARO_DEMO_URL || "";
const ROOT = "https://demo.keitaro.io/admin/";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const OUT = process.env.OUT || "tmp/parity-baseline";
const SHOTS = path.join(OUT, "shots");
const DOM = path.join(OUT, "dom");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitStable(page, extra = 1200) {
  await page
    .waitForFunction(() => (document.body.innerText || "").trim().length > 80, null, { timeout: 20000 })
    .catch(() => {});
  await page
    .waitForFunction(
      () => {
        const els = [...document.querySelectorAll("[class*=spinner],[class*=loader],[class*=loading]")];
        return !els.some((el) => {
          const s = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return s.display !== "none" && s.visibility !== "hidden" && r.width > 20 && r.height > 20;
        });
      },
      null,
      { timeout: 20000 },
    )
    .catch(() => {});
  await sleep(extra);
}

async function collect(page, name) {
  return page.evaluate((name) => {
    const vis = (el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
    };
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
    };
    const css = (el, props) => {
      if (!el) return null;
      const s = getComputedStyle(el);
      return Object.fromEntries(props.map((p) => [p, s.getPropertyValue(p)]));
    };
    const text = (el) => (el?.textContent || "").trim().replace(/\s+/g, " ").slice(0, 200);
    const visible = (sel) => [...document.querySelectorAll(sel)].filter(vis);
    const labels = visible("label")
      .slice(0, 80)
      .map((el) => ({ text: text(el), box: box(el) }));
    const inputs = visible("input,select,textarea")
      .slice(0, 80)
      .map((el) => ({
        tag: el.tagName,
        type: el.getAttribute("type"),
        name: el.getAttribute("name"),
        placeholder: el.getAttribute("placeholder"),
        value: el.tagName === "SELECT" ? el.value : (el.value || "").slice(0, 80),
        checked: el.checked,
        box: box(el),
        css: css(el, ["height", "font-size", "border", "border-radius"]),
      }));
    const buttons = visible("button,a.btn,.btn")
      .filter((el) => text(el))
      .slice(0, 80)
      .map((el) => ({
        tag: el.tagName,
        text: text(el),
        box: box(el),
        css: css(el, ["background-color", "color", "font-size", "border-radius", "border"]),
      }));
    const dialogs = visible("[role=dialog],.modal,[class*=modal]")
      .filter((el) => el.getBoundingClientRect().width > 200)
      .slice(0, 5)
      .map((el) => ({
        cls: String(el.className).slice(0, 120),
        box: box(el),
        text: text(el).slice(0, 1200),
        css: css(el, ["width", "max-width", "border-radius", "background-color"]),
      }));
    const panes = visible("[class*=pane],[class*=column],[class*=sidebar]")
      .slice(0, 8)
      .map((el) => ({
        tag: el.tagName,
        cls: String(el.className).slice(0, 120),
        box: box(el),
      }));
    return {
      name,
      url: location.href,
      title: document.title,
      bodyText: (document.body.innerText || "").replace(/\n{2,}/g, "\n").slice(0, 5000),
      labels,
      inputs,
      buttons,
      dialogs,
      panes,
    };
  }, name);
}

async function capture(page, name) {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const d = await collect(page, name);
  await writeFile(path.join(DOM, `${name}.json`), JSON.stringify(d, null, 2));
  console.log(`[forms] ${name} ${d.title}`);
}

async function goto(page, hash) {
  for (let i = 0; i < 3; i++) {
    try {
      await page.goto(`${ROOT}${hash}`, { waitUntil: "domcontentloaded", timeout: 60000 });
      // SPA 的 modal 不随 hash 变化关闭；强制 reload 复位到目标路由。
      await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
      await waitStable(page, 1200);
      return;
    } catch (e) {
      if (i === 2) throw e;
      await sleep(2000);
    }
  }
}

async function clickText(page, text, opts = {}) {
  const btn = page.getByRole("button", { name: text, exact: opts.exact ?? true }).first();
  const loc = (await btn.count().catch(() => 0)) ? btn : page.getByText(text, { exact: opts.exact ?? true }).first();
  if (!(await loc.count().catch(() => 0))) return false;
  await loc.click({ timeout: 4000 }).catch(() => {});
  await waitStable(page, opts.extra ?? 1200);
  return true;
}

async function main() {
  if (!LOGIN) {
    console.error("[forms] 需 KEITARO_DEMO_URL（含 demo 登录参数，禁止写入仓库）");
    process.exit(2);
  }
  await mkdir(SHOTS, { recursive: true });
  await mkdir(DOM, { recursive: true });

  // 登录页（无会话）
  {
    const browser = await chromium.launch({
      headless: true,
      proxy: { server: PROXY },
      args: ["--ignore-certificate-errors"],
    });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await ctx.newPage();
    await page.goto(ROOT, { waitUntil: "domcontentloaded", timeout: 60000 });
    await waitStable(page, 1500);
    await capture(page, "login");
    await browser.close();
  }

  const browser = await chromium.launch({
    headless: true,
    proxy: { server: PROXY },
    args: ["--ignore-certificate-errors"],
  });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: "en-US" });
  const page = await ctx.newPage();
  for (let i = 0; i < 3; i++) {
    try {
      await page.goto(LOGIN, { waitUntil: "domcontentloaded", timeout: 60000 });
      break;
    } catch (e) {
      if (i === 2) throw e;
      await sleep(3000);
    }
  }
  await waitStable(page, 2000);

  // 列表 → Create 编辑器（只填默认值，不保存）
  for (const [name, hash, action] of [
    ["offer-editor", "#!/offers/", "Create"],
    ["landing-editor", "#!/landings/", "Create"],
    ["source-editor", "#!/traffic_sources/", "Create"],
    ["network-editor", "#!/affiliate_networks/", "Create"],
    ["domain-editor", "#!/domains", "Add"],
    ["user-editor", "#!/users", "Create"],
  ]) {
    await goto(page, hash);
    if (await clickText(page, action)) await capture(page, name);
  }

  // Campaign → Create Flow 弹层
  await goto(page, "#!/campaigns/create");
  await clickText(page, "Create Flow", { exact: false, extra: 1500 });
  await capture(page, "campaign-flow-modal");

  // Settings 弹层：Postback URL（每次 reload 复位，避免上一个 modal 残留）
  await goto(page, "#!/settings/main");
  for (const group of ["Settings", "Maintenance"]) {
    const btn = page.locator("button.accordion-button", { hasText: group }).first();
    if (await btn.count().catch(() => 0)) {
      if ((await btn.getAttribute("aria-expanded")) !== "true") await btn.click({ timeout: 3000 }).catch(() => {});
    }
  }
  await sleep(500);
  if (await clickText(page, "Postback URL", { extra: 1500 })) await capture(page, "settings-postback-url");

  await goto(page, "#!/settings/main");
  for (const label of ["Reports", "Maintenance"]) {
    const btn = page.locator("button.accordion-button", { hasText: label }).first();
    if (await btn.count().catch(() => 0)) {
      if ((await btn.getAttribute("aria-expanded")) !== "true") await btn.click({ timeout: 3000 }).catch(() => {});
    }
  }
  await sleep(500);
  if (await clickText(page, "Black and White Lists", { extra: 1500 })) await capture(page, "black-white-lists");

  // Status 卡片需要较久加载
  await goto(page, "#!/settings/main");
  {
    const btn = page.locator("button.accordion-button", { hasText: "Maintenance" }).first();
    if (await btn.count().catch(() => 0)) {
      if ((await btn.getAttribute("aria-expanded")) !== "true") await btn.click({ timeout: 3000 }).catch(() => {});
    }
  }
  await sleep(500);
  if (await clickText(page, "Status", { extra: 5000 })) await capture(page, "maintenance-status");

  // 报表 Filters 面板
  await goto(page, "#!/clicks/log");
  if (await clickText(page, "Filters", { extra: 1500 })) await capture(page, "clicks-log-filters");

  // Settings 全局别名展开
  await goto(page, "#!/settings/main");
  if (await clickText(page, "Global aliases for parameters", { extra: 1200 }))
    await capture(page, "settings-main-aliases");

  await ctx.close();
  await browser.close();
  console.log("[forms] done");
}

main().catch((e) => {
  console.error("[forms] fatal", e);
  process.exit(1);
});
