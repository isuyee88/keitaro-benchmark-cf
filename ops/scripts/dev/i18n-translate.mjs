#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "../../..");
const zhPath = resolve(projectRoot, "web/src/locales/zh-CN.json");
const enPath = resolve(projectRoot, "web/src/locales/en-US.json");

const zhCN = JSON.parse(readFileSync(zhPath, "utf8"));
const enUS = JSON.parse(readFileSync(enPath, "utf8"));

// Marketing tracking domain vocabulary
const glossary = {
  流量: "Traffic",
  转化: "Conversion",
  归因: "Attribution",
  联盟: "Affiliate Network",
  落地页: "Landing Page",
  点击: "Click",
  跟踪: "Tracking",
  投放: "Campaign",
  分流: "Flow",
  过滤: "Filter",
  报表: "Report",
  统计: "Statistics",
  趋势: "Trends",
  维度: "Dimension",
  指标: "Metric",
  粒度: "Granularity",
  时间范围: "Time Range",
  归档: "Archive",
  导入: "Import",
  导出: "Export",
  Bot: "Bot",
  域名: "Domain",
  品牌: "Branding",
  用户: "User",
  集成: "Integration",
  设置: "Settings",
  维护: "Maintenance",
};

// Simple rule-based translation for common UI strings
function translate(zh) {
  // Try glossary exact match
  if (glossary[zh]) return glossary[zh];

  // Common UI patterns
  const patterns = [
    [/^加载中/, "Loading"],
    [/^登录/, "Login"],
    [/^保存/, "Save"],
    [/^取消/, "Cancel"],
    [/^删除/, "Delete"],
    [/^编辑/, "Edit"],
    [/^新建/, "Create"],
    [/^刷新/, "Refresh"],
    [/^搜索/, "Search"],
    [/^导出/, "Export"],
    [/^导入/, "Import"],
    [/^确认/, "Confirm"],
    [/^提交/, "Submit"],
    [/^返回/, "Back"],
    [/^下一步/, "Next"],
    [/^上一步/, "Previous"],
    [/^完成/, "Done"],
    [/失败$/, (m) => m.replace("失败", "Failed")],
    [/成功$/, (m) => m.replace("成功", "Success")],
  ];

  for (const [pattern, replacement] of patterns) {
    if (pattern.test(zh)) {
      return typeof replacement === "function" ? replacement(zh) : replacement;
    }
  }

  // Fallback: mark for manual translation
  return `[TODO] ${zh}`;
}

let translated = 0;
let marked = 0;

for (const [key, zhText] of Object.entries(zhCN)) {
  const result = translate(zhText);
  enUS[key] = result;
  if (result.startsWith("[TODO]")) {
    marked++;
  } else {
    translated++;
  }
}

writeFileSync(enPath, JSON.stringify(enUS, null, 2) + "\n");

console.log(`Translated: ${translated} entries`);
console.log(`Marked for manual review: ${marked} entries`);
console.log(`\nNext: Review ${enPath} and replace [TODO] entries`);
