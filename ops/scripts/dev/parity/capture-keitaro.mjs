// capture-keitaro.mjs —— M6.0 live 参考基线采集（只读）。
// 通过代理打开 Keitaro 公共 demo，采集：截图、全局壳层几何/计算样式、表格/表单/按钮结构、
// 导航信息架构、Campaign 编辑器 tabs。输出到 OUT（默认 tmp/parity-baseline，勿提交 HAR）。
// 用法：node ops/scripts/dev/parity/capture-keitaro.mjs
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const LOGIN = process.env.KEITARO_DEMO_URL || "";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const OUT = process.env.OUT || "tmp/parity-baseline";
const BASE = "https://demo.keitaro.io/admin/";
const SHOTS = path.join(OUT, "shots");
const DOM = path.join(OUT, "dom");

const ROUTES = [
  ["dashboard", "#!/dashboard/"],
  ["campaigns", "#!/campaigns/"],
  ["landings", "#!/landings/"],
  ["affiliate-networks", "#!/affiliate_networks/"],
  ["offers", "#!/offers/"],
  ["traffic-sources", "#!/traffic_sources/"],
  ["create-report", "#!/reports/build"],
  ["clicks-log", "#!/clicks/log"],
  ["conversions-log", "#!/conversions/log"],
  ["exported-reports", "#!/reports/exported"],
  ["trends", "#!/trends"],
  ["domains", "#!/domains"],
  ["users", "#!/users"],
  ["settings-main", "#!/settings/main"],
  ["settings-bots", "#!/settings/bots"],
  ["settings-system", "#!/settings/system"],
  ["settings-privacy", "#!/settings/privacy"],
  ["custom-metrics", "#!/custom_metrics"],
  ["conversion-types", "#!/conversion_types"],
  ["geo-dbs", "#!/geo_dbs/"],
  ["geo-profiles", "#!/geo_profiles"],
  ["logs", "#!/logs"],
  ["archive", "#!/archive"],
  ["integrations", "#!/integrations"],
  ["integrations-facebook", "#!/integrations/facebook"],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// SPA 路由加载完成：等正文出现 + 等可见 loader/spinner 消失（Keitaro 请求结束后才渲染内容）。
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

async function collect(page, route) {
  return page.evaluate((route) => {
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
    const text = (el) => (el?.textContent || "").trim().replace(/\s+/g, " ").slice(0, 120);
    const pick = (sel) => document.querySelector(sel);
    const visible = (sel) => [...document.querySelectorAll(sel)].filter(vis);

    const nav = pick("nav.navbar") || pick("nav");
    const sidebar = [...document.querySelectorAll("[class*=sidebar]")].find(vis) || null;
    const content = pick("main") || [...document.querySelectorAll("[class*=content]")].find(vis) || null;
    const h1 = visible("h1,h2").find((el) => (el.textContent || "").trim());
    const tables = visible("table")
      .slice(0, 3)
      .map((t) => ({
        box: box(t),
        headers: [...t.querySelectorAll("thead th")].map(text),
        rows: [...t.querySelectorAll("tbody tr")].slice(0, 5).map((tr) => [...tr.querySelectorAll("td")].map(text)),
        rowCount: t.querySelectorAll("tbody tr").length,
        css: css(t, ["font-size", "border-collapse", "background-color"]),
      }));
    const grids = visible("[role=grid],[class*=grid],[class*=table]")
      .slice(0, 4)
      .map((g) => ({
        tag: g.tagName,
        cls: String(g.className).slice(0, 120),
        box: box(g),
        text: text(g).slice(0, 300),
      }));
    const buttons = visible("button,a.btn,.btn")
      .filter((el) => text(el))
      .slice(0, 60)
      .map((el) => ({
        tag: el.tagName,
        text: text(el),
        href: el.getAttribute("href"),
        box: box(el),
        css: css(el, ["background-color", "color", "font-size", "font-weight", "border-radius", "border", "padding"]),
      }));
    const inputs = visible("input,select,textarea")
      .slice(0, 50)
      .map((el) => ({
        tag: el.tagName,
        type: el.getAttribute("type"),
        name: el.getAttribute("name"),
        placeholder: el.getAttribute("placeholder"),
        value: el.tagName === "SELECT" ? el.value : (el.value || "").slice(0, 60),
        box: box(el),
        css: css(el, ["height", "font-size", "border", "border-radius", "background-color"]),
      }));
    const tabs = visible("[role=tab],.nav-tabs a,.nav-tabs button,[class*=tab]")
      .filter((el) => text(el) && text(el).length < 50)
      .slice(0, 30)
      .map((el) => ({
        tag: el.tagName,
        text: text(el),
        href: el.getAttribute("href"),
        cls: String(el.className).slice(0, 100),
        box: box(el),
      }));
    const dialogs = visible("[role=dialog],.modal,[class*=modal]")
      .filter((el) => el.getBoundingClientRect().width > 200)
      .slice(0, 5)
      .map((el) => ({
        cls: String(el.className).slice(0, 120),
        box: box(el),
        text: text(el).slice(0, 500),
      }));
    const overflow = {
      bodyScrollW: document.body.scrollWidth,
      bodyClientW: document.body.clientWidth,
      docScrollH: document.documentElement.scrollHeight,
    };
    return {
      route,
      url: location.href,
      title: document.title,
      bodyText: (document.body.innerText || "").replace(/\n{2,}/g, "\n").slice(0, 4000),
      shell: {
        nav: { box: box(nav), css: css(nav, ["height", "background-color", "position", "z-index"]) },
        sidebar: {
          box: box(sidebar),
          css: css(sidebar, ["width", "background-color", "border-right", "position", "top", "padding"]),
        },
        content: { box: box(content), css: css(content, ["background-color", "padding", "margin-left", "width"]) },
        heading: {
          text: text(h1),
          box: box(h1),
          css: css(h1, ["font-size", "font-weight", "color", "margin", "line-height"]),
        },
      },
      tables,
      grids,
      buttons,
      inputs,
      tabs,
      dialogs,
      overflow,
      navLinks: [...document.querySelectorAll('a[href*="#!"]')].filter(vis).map((a) => ({
        text: text(a),
        href: a.getAttribute("href"),
        box: box(a),
        cls: String(a.className).slice(0, 100),
        css: css(a, ["font-size", "color", "background-color", "border-radius", "padding", "height"]),
      })),
    };
  }, route);
}

async function shot(page, name, viewport) {
  const suffix = viewport === "1440" ? "-1440" : "";
  await page.screenshot({ path: path.join(SHOTS, `${name}${suffix}.png`), fullPage: false });
}

async function main() {
  if (!LOGIN) {
    console.error("[capture] 需 KEITARO_DEMO_URL（含 demo 登录参数，禁止写入仓库）");
    process.exit(2);
  }
  await mkdir(SHOTS, { recursive: true });
  await mkdir(DOM, { recursive: true });
  await mkdir(path.join(OUT, "har"), { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    proxy: { server: PROXY },
    args: ["--ignore-certificate-errors"],
  });
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    locale: "en-US",
    recordHar: { path: path.join(OUT, "har", "session.har"), content: "omit" },
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text().slice(0, 200));
  });

  await page.goto(LOGIN, { waitUntil: "domcontentloaded", timeout: 60000 });
  await waitStable(page, 3000);

  // 展开所有折叠菜单，拿全量 IA（Reports/Settings/Maintenance 等）。
  for (const label of ["Reports", "Settings", "Maintenance"]) {
    const btn = page.locator("button.accordion-button", { hasText: label }).first();
    if (await btn.count().catch(() => 0)) {
      const expanded = await btn.getAttribute("aria-expanded");
      if (expanded !== "true") await btn.click({ timeout: 3000 }).catch(() => {});
    }
  }
  await sleep(800);
  const ia = await page.evaluate(() =>
    [...document.querySelectorAll('a[href*="#!"], a[href="#"]')]
      .map((a) => ({ text: (a.textContent || "").trim().replace(/\s+/g, " "), href: a.getAttribute("href") }))
      .filter((x) => x.text),
  );
  await writeFile(path.join(OUT, "ia.json"), JSON.stringify(ia, null, 2));

  // 复位折叠菜单，保证路由截图是默认壳层（上面展开只为拿全量 IA）。
  await page.goto(LOGIN, { waitUntil: "domcontentloaded", timeout: 60000 });
  await waitStable(page, 1200);

  // 全量路由（脚本清单 + IA 发现，去重）。
  const discovered = ia.map((x) => x.href).filter(Boolean);
  const routes = [...ROUTES];
  for (const href of discovered) {
    if (href.startsWith("#!/") && !routes.some(([, h]) => h === href))
      routes.push([href.replace(/^#!\//, "").replace(/[/?].*$/, ""), href]);
  }

  const index = [];
  for (const [name, route] of routes) {
    await page.goto(`${BASE}${route}`, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
    await waitStable(page, 1200);
    await shot(page, name, "1280");
    const data = await collect(page, route).catch((e) => ({ route, error: String(e).slice(0, 300) }));
    await writeFile(path.join(DOM, `${name}.json`), JSON.stringify(data, null, 2));
    index.push({
      name,
      route,
      url: data.url,
      title: data.title,
      heading: data.shell?.heading?.text,
      error: data.error,
    });
    console.log(`[capture] ${name} ${data.error || data.title || ""}`);
  }

  // Campaign 编辑器：列表页抓第一个 campaign 链接。
  await page.goto(`${BASE}#!/campaigns/`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await waitStable(page, 1500);
  const campaignHref = await page.evaluate(() => {
    const a = [...document.querySelectorAll('a[href*="#!/campaigns/"]')].find((el) =>
      /#!\/campaigns\/(?!create)[^/?#]+/.test(el.getAttribute("href") || ""),
    );
    return a?.getAttribute("href") || "#!/campaigns/create";
  });
  if (campaignHref) {
    await page.goto(`${BASE}${campaignHref}`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await waitStable(page, 1800);
    await shot(page, "campaign-editor", "1280");
    const editor = await collect(page, campaignHref);
    await writeFile(path.join(DOM, "campaign-editor.json"), JSON.stringify(editor, null, 2));
    index.push({
      name: "campaign-editor",
      route: campaignHref,
      url: editor.url,
      title: editor.title,
      heading: editor.shell?.heading?.text,
    });
    console.log(`[capture] campaign-editor ${editor.title}`);

    // tabs：点可见的 tab 链接，截每页。
    const tabTexts = ["General", "Tracking", "Parameters", "S2S postbacks", "Notes"];
    for (const label of tabTexts) {
      const loc = page
        .locator(".nav-tabs a, .nav-tabs button, [role=tab]")
        .filter({ hasText: new RegExp(`^${label}$`) })
        .first();
      const count = await loc.count().catch(() => 0);
      if (!count || !(await loc.isVisible().catch(() => false))) continue;
      await loc.click({ timeout: 3000 }).catch(() => {});
      await waitStable(page, 900);
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      await shot(page, `campaign-editor-${slug}`, "1280");
      const d = await collect(page, `${campaignHref}#${slug}`);
      await writeFile(path.join(DOM, `campaign-editor-${slug}.json`), JSON.stringify(d, null, 2));
      console.log(`[capture] campaign tab ${label}`);
    }
    // 1440 宽复核
    await page.setViewportSize({ width: 1440, height: 900 });
    await waitStable(page, 800);
    await shot(page, "campaign-editor", "1440");
  }

  // 弹层/独立状态：Status、Postback URL、Black and White Lists（点击后抓 dialog/页面）。
  for (const [name, label] of [
    ["maintenance-status", "Status"],
    ["settings-postback-url", "Postback URL"],
    ["black-white-lists", "Black and White Lists"],
  ]) {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`${BASE}#!/settings/main`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await waitStable(page, 800);
    for (const group of ["Reports", "Settings", "Maintenance"]) {
      const btn = page.locator("button.accordion-button", { hasText: group }).first();
      if (await btn.count().catch(() => 0)) {
        if ((await btn.getAttribute("aria-expanded")) !== "true") await btn.click({ timeout: 3000 }).catch(() => {});
      }
    }
    await sleep(500);
    const item = page.getByText(label, { exact: true }).first();
    if (await item.count().catch(() => 0)) {
      await item.click({ timeout: 3000 }).catch(() => {});
      await waitStable(page, 1200);
      await shot(page, name, "1280");
      const d = await collect(page, `modal:${label}`);
      await writeFile(path.join(DOM, `${name}.json`), JSON.stringify(d, null, 2));
      index.push({ name, route: `modal:${label}`, url: d.url, title: d.title, dialogs: d.dialogs?.length });
      console.log(`[capture] modal ${label}`);
    }
  }

  // 关键页 1440×900 复核
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [name, route] of [
    ["dashboard", "#!/dashboard/"],
    ["campaigns", "#!/campaigns/"],
    ["clicks-log", "#!/clicks/log"],
    ["trends", "#!/trends"],
    ["settings-main", "#!/settings/main"],
    ["users", "#!/users"],
  ]) {
    await page.goto(`${BASE}${route}`, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
    await waitStable(page, 1000);
    await shot(page, name, "1440");
    console.log(`[capture] 1440 ${name}`);
  }

  await writeFile(
    path.join(OUT, "index.json"),
    JSON.stringify({ capturedAt: new Date().toISOString(), ia, index, consoleErrors: errors.slice(0, 30) }, null, 2),
  );
  await ctx.close();
  await browser.close();
  console.log(`[capture] done → ${OUT}`);
}

main().catch((e) => {
  console.error("[capture] fatal", e);
  process.exit(1);
});
