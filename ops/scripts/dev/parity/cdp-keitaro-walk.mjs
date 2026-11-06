// cdp-keitaro-walk.mjs — Keitaro demo 实机只读驱动：登录探测 → 侧栏枚举 → 逐页 walk → 控件交互 → token 采样
// 只读纪律：只导航/开下拉/排序/hover/进入详情；不点 Create/Delete/Save 等变更动作。
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const SHOTS = "tmp/parity-keitaro/shots";
const DOM = "tmp/parity-keitaro/dom";
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(DOM, { recursive: true });

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const pages = browser.contexts().flatMap((c) => c.pages());
let page = pages.find((p) => p.url().includes("keitaro"));
if (!page) {
  const ctx = browser.contexts()[0];
  page = await ctx.newPage();
}
await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
const log = [];
const shot = async (n) => {
  await page.screenshot({ path: path.join(SHOTS, `${n}.png`) });
  log.push({ frame: n, url: page.url() });
  console.log("SHOT", n, page.url());
};

const inventory = () =>
  page.evaluate(() => {
    const txt = (e) => (e.innerText || "").trim().replace(/\s+/g, " ");
    return {
      url: location.href,
      title: document.title,
      headings: Array.from(document.querySelectorAll("h1,h2,h3")).map(txt).filter(Boolean).slice(0, 10),
      ths: Array.from(document.querySelectorAll("table th")).map(txt).filter(Boolean).slice(0, 40),
      buttons: Array.from(document.querySelectorAll("button,[role=button],.btn")).map(txt).filter(Boolean).slice(0, 50),
      inputs: Array.from(document.querySelectorAll("input,select"))
        .map((i) => ({
          tag: i.tagName,
          ph: i.placeholder || "",
          val: (i.value || "").slice(0, 40),
          type: i.type || "",
        }))
        .filter((x) => x.ph || x.val || x.type === "select-one")
        .slice(0, 20),
      navLinks: Array.from(document.querySelectorAll("a[href*='#!/']"))
        .map((a) => ({ t: txt(a).slice(0, 30), href: a.getAttribute("href") }))
        .filter((x) => x.t && !/^#!\/?$/.test(x.href))
        .slice(0, 40),
      bodyText: (document.body.innerText || "").trim().replace(/\s+/g, " ").slice(0, 1800),
    };
  });

const gotoRoute = async (hash) => {
  await page
    .evaluate((h) => {
      location.hash = h;
    }, hash)
    .catch(() => {});
  await page.waitForTimeout(1500);
  for (let i = 0; i < 10; i++) {
    const n = await page
      .evaluate(() => document.querySelectorAll("table th, .grid, [class*=grid]").length)
      .catch(() => 0);
    const busy = await page.evaluate(() => document.body.innerText.includes("Loading")).catch(() => false);
    if ((n > 0 && !busy) || i === 9) break;
    await page.waitForTimeout(1000);
  }
};

// ---------- 0. 着陆 + 登录探测 ----------
await page.goto("https://demo.keitaro.io/admin/#!/dashboard/", { waitUntil: "domcontentloaded", timeout: 45000 });
await page.waitForTimeout(4000);
const isLogin = await page.evaluate(() => !!document.querySelector("input[type=password]")).catch(() => false);
if (isLogin) {
  await shot("k00-login");
  const form = await page.evaluate(() => {
    const ins = Array.from(document.querySelectorAll("input")).map((i) => ({
      type: i.type,
      name: i.name || "",
      id: i.id || "",
      val: i.value ? "<filled>" : "<empty>",
    }));
    const btns = Array.from(document.querySelectorAll("button,[type=submit]"))
      .map((b) => (b.innerText || "").trim())
      .filter(Boolean);
    return { ins, btns };
  });
  log.push({ step: "login-form", form });
  console.log("LOGIN-FORM:", JSON.stringify(form));
  // demo 站点凭据通常预填（官方公开 demo）；仅当两项都 <filled> 才提交
  const filled = form.ins
    .filter((i) => i.type === "text" || i.type === "email" || i.type === "password")
    .every((i) => i.val === "<filled>");
  const hasSubmit = form.btns.some((b) => /log ?in|sign ?in|entrar|войти/i.test(b));
  if (filled && hasSubmit) {
    await page.keyboard.press("Enter").catch(() => {});
    await page.waitForTimeout(5000);
    const still = await page.evaluate(() => !!document.querySelector("input[type=password]")).catch(() => false);
    log.push({ step: "login-submit", stillLogin: still });
    console.log("LOGIN-SUBMIT stillLogin:", still);
  } else {
    log.push({ step: "login-blocked", reason: "credentials not prefilled; stopping to avoid guessing" });
    console.log("LOGIN-BLOCKED: credentials not prefilled");
    fs.writeFileSync(path.join(DOM, "walk-log.json"), JSON.stringify(log, null, 1));
    await browser.close();
    process.exit(2);
  }
}
await page.waitForTimeout(3000);
await shot("k01-dashboard");

// ---------- 1. 侧栏导航枚举 ----------
const inv0 = await inventory();
fs.writeFileSync(path.join(DOM, "dashboard.json"), JSON.stringify(inv0, null, 1));
console.log("NAV:", JSON.stringify(inv0.navLinks));

// ---------- 2. Dashboard 日期范围控件 ----------
try {
  const dr = await page.evaluate(() => {
    const cand = Array.from(document.querySelectorAll("a,button,span,div")).filter((e) => {
      const t = (e.innerText || "").trim();
      return (
        /^(Today|Yesterday|Last 7 days|Last 30 days|This week|This month|Custom range.*)$/i.test(t) &&
        e.getBoundingClientRect().y < 300
      );
    });
    const e = cand[0];
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), t: (e.innerText || "").trim() };
  });
  log.push({ step: "daterange-target", dr });
  if (dr) {
    await page.mouse.click(dr.x, dr.y);
    await page.waitForTimeout(1000);
    await shot("k02-dashboard-daterange-open");
    const menu = await page.evaluate(() => ({
      items: Array.from(
        document.querySelectorAll(
          ".dropdown-menu li, .dropdown.open li, [class*=menu] li, [role=listitem], [role=option]",
        ),
      )
        .map((li) => (li.innerText || "").trim().replace(/\s+/g, " "))
        .filter(Boolean)
        .slice(0, 30),
      calendar: Array.from(document.querySelectorAll("[class*=calendar], [class*=datepicker], [class*=picker]"))
        .filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 150 && r.height > 100;
        })
        .map((e) => ({
          cls: (e.className || "").toString().slice(0, 80),
          box: `${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`,
        }))
        .slice(0, 4),
    }));
    fs.writeFileSync(path.join(DOM, "dashboard-daterange.json"), JSON.stringify(menu, null, 1));
    console.log("DATERANGE:", JSON.stringify(menu).slice(0, 900));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
  }
} catch (e) {
  log.push({ step: "daterange", err: e.message.slice(0, 160) });
}

// ---------- 3. 逐页 walk（去重侧栏主路由） ----------
const seen = new Set(["#!/dashboard/"]);
const navRoutes = inv0.navLinks
  .map((l) => l.href)
  .filter((h) => h && h.startsWith("#!/") && !seen.has(h) && (seen.add(h), true))
  .slice(0, 20);
for (const h of navRoutes) {
  const slug = h.replace(/^#!\/|\/+$/g, "").replace(/[/?]/g, "-") || "root";
  try {
    await gotoRoute(h);
    await shot(`walk-${slug}`);
    const inv = await inventory();
    fs.writeFileSync(path.join(DOM, `walk-${slug}.json`), JSON.stringify(inv, null, 1));
    console.log("WALK", slug, "ths:", inv.ths.length, "btns:", inv.buttons.length);
  } catch (e) {
    log.push({ step: `walk-${slug}`, err: e.message.slice(0, 160) });
  }
}

// ---------- 4. Campaigns 页交互：排序 / hover / 行点击 ----------
try {
  await gotoRoute("#!/campaigns/");
  const ths = await page.evaluate(() =>
    Array.from(document.querySelectorAll("table th")).map((th) => {
      const r = th.getBoundingClientRect();
      return {
        t: (th.innerText || "").trim().replace(/\s+/g, " "),
        x: Math.round(r.x + r.width / 2),
        y: Math.round(r.y + r.height / 2),
        sortable: !!th.querySelector("[ng-click*=sort],[class*=sort]") || /sort/i.test(th.innerHTML.slice(0, 200)),
      };
    }),
  );
  fs.writeFileSync(path.join(DOM, "campaigns-ths.json"), JSON.stringify(ths, null, 1));
  const st = ths.find((t) => t.sortable && t.t) || ths[1];
  if (st) {
    await page.mouse.click(st.x, st.y);
    await page.waitForTimeout(1500);
    await shot("k10-campaigns-sort-asc");
    await page.mouse.click(st.x, st.y);
    await page.waitForTimeout(1500);
    await shot("k11-campaigns-sort-desc");
    log.push({ step: "campaigns-sort", col: st.t });
  }
  // 行 hover：挑第一个有高度的行
  const rows = await page.evaluate(() =>
    Array.from(document.querySelectorAll("table tbody tr")).map((tr, i) => {
      const r = tr.getBoundingClientRect();
      return { i, h: r.height };
    }),
  );
  const live = rows.find((r) => r.h > 20);
  if (live) {
    await page.locator(`table tbody tr`).nth(live.i).hover({ timeout: 8000 });
    await page.waitForTimeout(500);
    await shot("k12-campaigns-row-hover");
    const hoverCss = await page.evaluate(() => {
      const tr = Array.from(document.querySelectorAll("table tbody tr")).find(
        (x) => x.getBoundingClientRect().height > 20,
      );
      const cs = getComputedStyle(tr);
      return { bg: cs.backgroundColor, class: (tr.className || "").toString().slice(0, 80) };
    });
    log.push({ step: "campaigns-hover", hoverCss });
    // 行点击进编辑器（仅导航）
    await page.locator("table tbody tr").nth(live.i).click({ timeout: 8000 });
    await page.waitForTimeout(3500);
    await shot("k13-campaigns-row-click");
    const detail = await page.evaluate(() => ({
      url: location.href,
      h2: Array.from(document.querySelectorAll("h1,h2,h3,.page-header"))
        .map((e) => (e.innerText || "").trim().replace(/\s+/g, " "))
        .filter(Boolean)
        .slice(0, 6),
      tabs: Array.from(document.querySelectorAll("[role=tab],.nav-tabs li,.nav-tabs a"))
        .map((e) => (e.innerText || "").trim().replace(/\s+/g, " "))
        .filter(Boolean)
        .slice(0, 15),
    }));
    fs.writeFileSync(path.join(DOM, "campaign-editor.json"), JSON.stringify(detail, null, 1));
    console.log("CAMPAIGN-EDITOR:", detail.url, JSON.stringify(detail.h2), JSON.stringify(detail.tabs));
    await page.goBack({ waitUntil: "domcontentloaded" }).catch(() => {});
    await page.waitForTimeout(2000);
  }
} catch (e) {
  log.push({ step: "campaigns-interact", err: e.message.slice(0, 160) });
}

// ---------- 5. Reports 页：日期 + 分组下拉 ----------
try {
  await gotoRoute("#!/reports/");
  await shot("walk-reports-interact");
  const sel = await page.evaluate(() => {
    const cand = Array.from(document.querySelectorAll("button,.btn,a,select"))
      .filter((e) => {
        const t = (e.innerText || "").trim();
        return /group|add report|metric|customize/i.test(t) && t.length < 40;
      })
      .map((e) => {
        const r = e.getBoundingClientRect();
        return {
          t: (e.innerText || "").trim().replace(/\s+/g, " "),
          x: Math.round(r.x + r.width / 2),
          y: Math.round(r.y + r.height / 2),
        };
      })
      .slice(0, 6);
    return cand;
  });
  log.push({ step: "reports-controls", sel });
  let idx = 0;
  for (const c of sel.slice(0, 2)) {
    await page.mouse.click(c.x, c.y);
    await page.waitForTimeout(900);
    await shot(`k20-reports-dropdown-${idx}`);
    const menu = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          ".dropdown-menu li, .dropdown.open li, [class*=dropdown] li, [role=option], [role=listbox] li",
        ),
      )
        .map((li) => (li.innerText || "").trim().replace(/\s+/g, " "))
        .filter(Boolean)
        .slice(0, 30),
    );
    fs.writeFileSync(path.join(DOM, `reports-dropdown-${idx}.json`), JSON.stringify({ trigger: c.t, menu }, null, 1));
    console.log("REPORTS-DROPDOWN", idx, c.t, "→", JSON.stringify(menu.slice(0, 12)));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    idx += 1;
  }
} catch (e) {
  log.push({ step: "reports", err: e.message.slice(0, 160) });
}

// ---------- 6. token 采样 ----------
try {
  await gotoRoute("#!/campaigns/");
  const tokens = await page.evaluate(() => {
    const pick = (el, props) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      const o = {};
      props.forEach((p) => (o[p] = cs[p]));
      const r = el.getBoundingClientRect();
      o._box = `${Math.round(r.width)}x${Math.round(r.height)}`;
      return o;
    };
    const P = [
      "backgroundColor",
      "color",
      "fontSize",
      "fontWeight",
      "fontFamily",
      "borderRadius",
      "borderColor",
      "boxShadow",
      "height",
    ];
    const q = (s) => document.querySelector(s);
    const byText = (sel, txt) =>
      Array.from(document.querySelectorAll(sel)).find((e) => (e.innerText || "").trim() === txt);
    const th = q("table th");
    const tdLive = Array.from(document.querySelectorAll("table tbody td")).find(
      (t) => t.getBoundingClientRect().height > 10,
    );
    const navActive =
      Array.from(document.querySelectorAll("a[href*='#!/']")).find((a) =>
        (a.className || "").toString().match(/active|selected/i),
      ) || Array.from(document.querySelectorAll("a[href*='#!/campaigns']"))[0];
    return {
      url: location.href,
      body: pick(q("body"), P),
      sidebar: pick(q("aside,nav,.sidebar,.main-sidebar,[class*=sidebar]"), P),
      navActive: navActive
        ? {
            text: (navActive.innerText || "").trim(),
            cls: (navActive.className || "").toString().slice(0, 80),
            ...pick(navActive, P),
          }
        : null,
      topbar: pick(q("header,.navbar,[class*=top-bar],[class*=header]"), P),
      th: pick(th, P),
      td: pick(tdLive, P),
      primaryBtn: pick(byText("button", "Create") || byText(".btn", "Create") || byText("a", "Create"), P),
      secondaryBtn: pick(byText("button", "Refresh") || byText(".btn", "Filter") || byText("button", "Filter"), P),
      fontsLoaded: Array.from(document.fonts ? document.fonts : [])
        .slice(0, 10)
        .map((f) => `${f.family} ${f.weight} ${f.style}`),
    };
  });
  fs.writeFileSync(path.join(DOM, "tokens.json"), JSON.stringify(tokens, null, 1));
  console.log("--- tokens ---");
  console.log(JSON.stringify(tokens, null, 1).slice(0, 3200));
} catch (e) {
  log.push({ step: "tokens", err: e.message.slice(0, 160) });
}

fs.writeFileSync(path.join(DOM, "walk-log.json"), JSON.stringify(log, null, 1));
console.log("--- errors ---", JSON.stringify(log.filter((x) => x.err)));
await browser.close();
