#!/usr/bin/env node
/**
 * Phase 0: Keitaro Parity Baseline Capture
 *
 * 核心6页×2视口基线截图 + DOM快照 + console日志 + 网络时序
 *
 * Usage:
 *   node ops/scripts/parity/phase0-baseline.mjs [--page=dashboard|all]
 *
 * 输出：tmp/parity-baseline-20261123/{page}/
 */

import { chromium } from "playwright";
import { writeFileSync, mkdirSync } from "fs";
import { join } from "path";

const EVIDENCE_DIR = "tmp/parity-baseline-20261123";

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 375, height: 667 },
};

const PAGES = {
  dashboard: {
    ours: "https://p.isuyee.com/",
    keitaro: "https://demo.keitaro.io/",
    waitFor: '[data-testid="kpi-cards"]', // 等待KPI加载
  },
  "campaign-editor": {
    ours: "https://p.isuyee.com/campaigns", // 需要点击进入编辑器
    keitaro: "https://demo.keitaro.io/admin_ui/campaigns",
    waitFor: ".tc-entity-editor",
  },
  "click-log": {
    ours: "https://p.isuyee.com/clicks",
    keitaro: "https://demo.keitaro.io/admin_ui/log/clicks",
    waitFor: "table",
  },
  "conversion-log": {
    ours: "https://p.isuyee.com/conversions",
    keitaro: "https://demo.keitaro.io/admin_ui/log/conversions",
    waitFor: "table",
  },
  domains: {
    ours: "https://p.isuyee.com/domains",
    keitaro: "https://demo.keitaro.io/admin_ui/domains",
    waitFor: "table",
  },
  "settings-main": {
    ours: "https://p.isuyee.com/settings",
    keitaro: "https://demo.keitaro.io/admin_ui/settings",
    waitFor: "form",
  },
};

async function capturePageBaseline(browser, pageName, pageConfig, viewport, side) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();

  const logs = {
    console: [],
    network: [],
  };

  // 监听console
  page.on("console", (msg) => {
    logs.console.push({
      type: msg.type(),
      text: msg.text(),
      location: msg.location(),
    });
  });

  // 监听网络
  page.on("response", async (response) => {
    const url = response.url();
    if (url.includes("/api/") || url.includes("admin_api")) {
      logs.network.push({
        url,
        status: response.status(),
        timing: await response.serverAddr(), // timing() not available, use serverAddr
      });
    }
  });

  const url = side === "ours" ? pageConfig.ours : pageConfig.keitaro;
  console.log(`📸 [${side}] ${pageName} @ ${viewport.width}x${viewport.height}`);

  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });

    // 等待关键元素
    if (pageConfig.waitFor) {
      await page.waitForSelector(pageConfig.waitFor, { timeout: 10000 }).catch(() => {
        console.warn(`   ⚠️  未找到元素: ${pageConfig.waitFor}`);
      });
    }

    // 等待额外稳定时间
    await page.waitForTimeout(2000);

    // 截图
    const viewportName = viewport.width === 1440 ? "desktop" : "mobile";
    const screenshotPath = join(
      EVIDENCE_DIR,
      pageName,
      `${side}-${viewportName}-${viewport.width}x${viewport.height}.png`,
    );
    await page.screenshot({ path: screenshotPath, fullPage: false });

    // DOM快照
    const html = await page.content();
    const domPath = join(EVIDENCE_DIR, pageName, `dom-${side}-${viewportName}.html`);
    writeFileSync(domPath, html, "utf8");

    // Console日志
    const consolePath = join(EVIDENCE_DIR, pageName, `console-${side}-${viewportName}.json`);
    writeFileSync(consolePath, JSON.stringify(logs.console, null, 2), "utf8");

    // 网络时序
    const networkPath = join(EVIDENCE_DIR, pageName, `network-${side}-${viewportName}.json`);
    writeFileSync(networkPath, JSON.stringify(logs.network, null, 2), "utf8");

    // Metadata
    const metadata = {
      page: pageName,
      side,
      viewport: `${viewport.width}x${viewport.height}`,
      url,
      timestamp: new Date().toISOString(),
      consoleErrors: logs.console.filter((l) => l.type === "error").length,
      consoleWarnings: logs.console.filter((l) => l.type === "warning").length,
      apiCalls: logs.network.length,
    };
    const metadataPath = join(EVIDENCE_DIR, pageName, `metadata-${side}-${viewportName}.json`);
    writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), "utf8");

    console.log(`   ✅ ${screenshotPath}`);
    console.log(`   📊 Console: ${metadata.consoleErrors} errors, ${metadata.consoleWarnings} warnings`);
    console.log(`   🌐 API calls: ${metadata.apiCalls}`);
  } catch (err) {
    console.error(`   ❌ 失败: ${err.message}`);
  } finally {
    await context.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const pageArg = args.find((a) => a.startsWith("--page="))?.split("=")[1] || "all";

  const pagesToCapture = pageArg === "all" ? Object.keys(PAGES) : [pageArg];

  console.log("🚀 Phase 0: Baseline Capture");
  console.log(`📁 Evidence: ${EVIDENCE_DIR}`);
  console.log(`📄 Pages: ${pagesToCapture.join(", ")}`);
  console.log("");

  const browser = await chromium.launch({ headless: true });

  for (const pageName of pagesToCapture) {
    const pageConfig = PAGES[pageName];
    if (!pageConfig) {
      console.error(`❌ 未知页面: ${pageName}`);
      continue;
    }

    // 创建页面目录
    const pageDir = join(EVIDENCE_DIR, pageName);
    mkdirSync(pageDir, { recursive: true });

    // Desktop视口
    for (const side of ["ours", "keitaro"]) {
      await capturePageBaseline(browser, pageName, pageConfig, VIEWPORTS.desktop, side);
    }

    // Mobile视口
    for (const side of ["ours", "keitaro"]) {
      await capturePageBaseline(browser, pageName, pageConfig, VIEWPORTS.mobile, side);
    }

    console.log("");
  }

  await browser.close();

  console.log("✅ Phase 0 基线捕获完成");
  console.log(`📂 查看证据: ${EVIDENCE_DIR}/`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
