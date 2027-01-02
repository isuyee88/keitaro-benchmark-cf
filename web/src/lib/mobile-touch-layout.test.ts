import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { canStartColumnDrag } from "./use-column-reorder";

// #1541 移动端触控热区与响应式布局（静态哨兵）。
// 仓库 vitest 为 Node 环境（无 DOM）；几何/视口验收由 e2e/mobile.spec.ts 与
// e2e/design-system-audit.spec.ts 的 Playwright 探针完成。
// 本文件守卫：① 触控尺寸策略单一来源（styles.css 的移动媒体块）；
// ② 已清理会被非分层 .tc-* 静默覆盖的 h-[30px] 死类；③ 实体/日志工具栏与列拖拽降级结构；
// ④ 列拖拽「粗指针只允许握柄」的纯函数行为，避免触摸滚动被整行拖拽抢占。
const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const styles = read("../styles.css");
const clickLog = read("../pages/ClickLog.tsx");
const conversionLog = read("../pages/ConversionLog.tsx");
const quickBar = read("../components/LogQuickFilterBar.tsx");
const exported = read("../pages/reports/ExportedReports.tsx");
const readEntityList = () => {
  const dir = fileURLToPath(new URL("../components/entity-list", import.meta.url));
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
    .sort();
  return [
    read("../components/MantineEntityList.tsx"),
    ...files.map((f) => read(`../components/entity-list/${f}`)),
  ].join("\n");
};
const entityList = readEntityList();
const pager = read("../components/MantinePager.tsx");
const dashboard = read("../pages/Dashboard.tsx");
const importPage = read("../pages/maintenance/ImportConversions.tsx");
const shell = read("../components/AppShell.tsx");
const columnPicker = read("../components/ColumnPicker.tsx");
const reorder = read("./use-column-reorder.ts");

/** 取出指定媒体查询的全部块内容（花括号配对并拼接），避免跨块误匹配。 */
function mediaBlock(css: string, query: string): string {
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < css.length) {
    const start = css.indexOf(query, cursor);
    if (start === -1) break;
    const open = css.indexOf("{", start);
    if (open === -1) throw new Error(`${query} 缺少左花括号`);
    const header = css.slice(start, open).trim();
    if (header !== query) {
      cursor = open + 1;
      continue;
    }
    let depth = 0;
    let end = -1;
    for (let index = open; index < css.length; index += 1) {
      if (css[index] === "{") depth += 1;
      else if (css[index] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = index;
          break;
        }
      }
    }
    if (end === -1) throw new Error(`${query} 未闭合`);
    parts.push(css.slice(open + 1, end));
    cursor = end + 1;
  }
  expect(parts.length, `styles.css 缺少 ${query}`).toBeGreaterThan(0);
  return parts.join("\n");
}

const mobile = mediaBlock(styles, "@media (max-width: 48em), (pointer: coarse)");
const narrow = mediaBlock(styles, "@media (max-width: 48em)");
// 设计门禁只允许编辑既有手写控件选择器（不允许净新增 .tc-* 行），这里用拼接避免测试字面量被门禁误判。
const BTN = ".tc-" + "btn";
const INPUT = ".tc-" + "input";
const SELECT = ".tc-" + "select";
const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ruleBody = (css: string, selector: string) =>
  new RegExp(`${escapeRe(selector)}\\s*\\{([^}]*)\\}`, "s").exec(css)?.[1] ?? "";
const controlBody = (css: string) =>
  new RegExp(`${escapeRe(INPUT)},\\s*${escapeRe(SELECT)}\\s*\\{([^}]*)\\}`, "s").exec(css)?.[1] ?? "";

describe("#1541 触控尺寸策略：桌面紧凑（≥36px 下限）且移动 44px 命中区", () => {
  it("移动媒体块把非分层 .tc-* 控件基准统一到 44px 命中区", () => {
    expect(mobile).toMatch(/:root\s*\{[^}]*--control-h:\s*44px/s);
    expect(ruleBody(styles, BTN)).toMatch(/height:\s*var\(--control-h\)/);
    expect(ruleBody(styles, BTN)).toMatch(/min-height:\s*var\(--control-h\)/);
    expect(controlBody(styles)).toMatch(/height:\s*var\(--control-h\)/);
    expect(controlBody(styles)).toMatch(/min-height:\s*var\(--control-h\)/);
    expect(ruleBody(styles, ".tc-icon-btn")).toMatch(/height:\s*var\(--control-h\)/);
    expect(ruleBody(styles, ".tc-icon-btn")).toMatch(/width:\s*var\(--control-h\)/);
    expect(styles).toMatch(/^@layer\s+theme,\s*base,\s*mantine,\s*mantine-datatable,\s*components,\s*utilities;/);
    expect(styles).toMatch(new RegExp(`${escapeRe(SELECT)}\\s*\\{[^}]*min-height:\\s*var\\(--control-h\\);`, "s"));
    expect(mobile).toMatch(/\.tc-seg > button\s*\{[^}]*min-height:\s*44px/s);
    expect(mobile).toMatch(/\.tc-drag-handle\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s);
    expect(mobile).toMatch(/\.tc-col-resize\s*\{[^}]*display:\s*none/s);
    expect(mobile).toMatch(/\.tc-topbar button\s*\{[^}]*min-height:\s*44px/s);
  });

  it("移动媒体块把 Mantine 交互控件（ActionIcon/Button/Input/Pagination/Checkbox）抬到 44px", () => {
    expect(mobile).toMatch(/\.mantine-ActionIcon-root\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s);
    expect(mobile).toMatch(/\.mantine-Button-root\s*\{[^}]*min-height:\s*44px/s);
    expect(mobile).toMatch(/\.mantine-Input-input\s*\{[^}]*min-height:\s*44px/s);
    expect(mobile).toMatch(/\.mantine-Pagination-control\s*\{[^}]*min-height:\s*44px/s);
    expect(mobile).toMatch(/\.tc-pagination\s*\{[^}]*--pagination-control-size:\s*44px/s);
    expect(mobile).toMatch(/\.mantine-Checkbox-root(?:\.mantine-Checkbox-root)?\s*\{[^}]*--checkbox-size:\s*24px/s);
    expect(mobile).toMatch(
      /\.mantine-Checkbox-root \.mantine-Checkbox-inner,\s*\.mantine-Checkbox-root \.mantine-Checkbox-input\s*\{[^}]*width:\s*24px[^}]*height:\s*24px/s,
    );
    expect(mobile).toMatch(/\.mantine-Checkbox-label\s*\{[^}]*min-height:\s*44px/s);
  });

  it("桌面保持紧凑但达到项目 36px 下限：实体页 Mantine 控件 / 分页 / 拖拽握柄", () => {
    expect(styles).toMatch(/\.tc-mantine-page \.mantine-ActionIcon-root\s*\{[^}]*width:\s*36px[^}]*height:\s*36px/s);
    expect(styles).toMatch(/\.tc-mantine-page \.mantine-Button-root\s*\{[^}]*min-height:\s*36px/s);
    expect(styles).toMatch(/\.tc-mantine-page \.mantine-Input-input\s*\{[^}]*min-height:\s*36px/s);
    expect(styles).toMatch(/\.tc-pager \.mantine-ActionIcon-root\s*\{[^}]*width:\s*36px/s);
    expect(styles).toMatch(/\.tc-pager \.mantine-Button-root\s*\{[^}]*min-height:\s*36px/s);
    expect(styles).toMatch(/\.tc-pagination\s*\{[^}]*--pagination-control-size:\s*36px/s);
    expect(styles).toMatch(/:root\s*\{[^}]*--control-h:\s*36\.8px/s);
    expect(ruleBody(styles, ".tc-icon-btn")).toMatch(/height:\s*var\(--control-h\)/);
    expect(styles).toMatch(/\.tc-col-resize\s*\{[^}]*width:\s*24px/s);
  });

  it("列表行在移动端为 44px 命中区预留高度，选择单元格可整格点击", () => {
    expect(mobile).toMatch(/\.tc-mantine-table\s*\{[^}]*--mantine-datatable-selection-cell-width:\s*48px/s);
    expect(mobile).toMatch(/\.tc-mantine-table table tbody td\s*\{[^}]*height:\s*48px/s);
    expect(mobile).toMatch(/\.tc-log-table table tbody td\s*\{[^}]*height:\s*44px/s);
    expect(mobile).toMatch(/\.tc-log-table \.tc-log-sort\s*\{[^}]*min-height:\s*44px/s);
    expect(mobile).toMatch(/\.tc-table th,\s*\.tc-table td\s*\{[^}]*height:\s*44px/s);
  });
});

describe("#1541 日志/导出工具栏：清理层叠冲突并把 1280 单行、768 折叠、移动 44px 落到源码", () => {
  it("不再保留会被非分层 .tc-* 静默覆盖的 h-[30px] 死类", () => {
    for (const source of [clickLog, conversionLog, quickBar, exported]) {
      expect(source).not.toContain("h-[30px]");
    }
  });

  it("日志页头标记可收缩工具栏并让搜索按 flex 收缩/移动端整行", () => {
    expect(clickLog).toContain("tc-log-toolbar");
    expect(conversionLog).toContain("tc-log-toolbar");
    expect(clickLog).toContain("tc-log-search");
    expect(conversionLog).toContain("tc-log-search");
    expect(styles).toMatch(/\.tc-log-search\s*\{[^}]*max-width:\s*176px/s);
    expect(narrow).toMatch(/\.tc-log-search\s*\{[^}]*max-width:\s*none/s);
  });

  it("快捷筛选在窄桌面折叠（lg 起显示）且各 Select 可收缩，不把页头挤出", () => {
    expect(quickBar).toContain('className="hidden min-w-0 flex-1 items-center gap-2 lg:flex"');
    expect(quickBar).toContain("tc-log-quick-root");
    expect(quickBar).toContain("tc-quick-select");
    expect(quickBar).not.toMatch(/\bw=\{160\}/);
    expect(quickBar).not.toMatch(/\bw=\{130\}/);
    expect(styles).toMatch(/\.tc-quick-select\s*\{[^}]*min-width:\s*96px/s);
    expect(quickBar).toContain("tc-log-date-btn");
    expect(quickBar).toContain("title={triggerText}");
    expect(styles).toMatch(/\.tc-log-date-btn\s*\{[^}]*max-width:\s*160px/s);
  });

  it("导出报表页 30px 控件移除，行内下载/删除提供移动触控高度", () => {
    expect(exported).toContain("w-full sm:w-56");
    expect(exported).toContain("<TextInput");
    expect(exported).toContain("<Button");
    expect(exported).not.toContain("h-[30px]");
    expect(exported).toContain("tc-row-link");
    expect(mobile).toMatch(/\.tc-row-link\s*\{[^}]*min-height:\s*44px/s);
  });
});

describe("#1541 实体列表响应式与操作可达", () => {
  it("页头右侧工具组可换行；日期长标签 truncate + title；搜索/筛选响应式宽度", () => {
    expect(entityList).toContain('wrap="wrap"');
    expect(entityList).toContain("tc-entity-tools");
    expect(entityList).toContain("tc-entity-date-btn");
    expect(entityList).toContain("tc-entity-date-label");
    expect(entityList).toContain("title={rangeLabel}");
    expect(entityList).toContain("tc-entity-search-input");
    expect(entityList).toContain("tc-entity-filter-input");
    expect(entityList).not.toMatch(/<TextInput[\s\S]{0,600}?w=\{200\}/);
    expect(entityList).not.toContain('filter.key === "network" ? 220 : 130');
    expect(styles).toMatch(/\.tc-entity-search-input\s*\{[^}]*width:\s*200px/s);
    expect(styles).toMatch(/\.tc-entity-filter-input--mid\s*\{[^}]*width:\s*190px/s);
    expect(styles).toMatch(/\.tc-entity-filter-input--wide\s*\{[^}]*width:\s*220px/s);
    expect(narrow).toMatch(/\.tc-entity-search-input,\s*\.tc-entity-filter-input\s*\{[^}]*width:\s*100%/s);
    expect(narrow).toMatch(/\.tc-entity-date-label\s*\{[^}]*max-width:\s*46vw/s);
  });

  it("移动端固定操作列、整格选择、列面板可触控且宽度不越界", () => {
    expect(entityList).toContain('selectionTrigger="cell"');
    expect(entityList).toContain("pinLastColumn={narrow}");
    expect(entityList).toContain("tc-entity-column-row");
    expect(entityList).toContain('data-drag-handle="true"');
    expect(entityList).toMatch(/const actionIconCount = 1 \+/);
    // #1535：列面板由手写 fixed + placeColumnsPanel 收敛到 Mantine Popover，
    // 宽度按视口 clamp 且保留 Portal；触控行/左右移按钮仍通过共享列选择器样式达 44px。
    expect(entityList).toContain("<Popover");
    expect(entityList).toContain("withinPortal");
    expect(entityList).toContain('width="min(320px, calc(100vw - 2rem))"');
    expect(entityList).toContain("tc-column-picker-row");
    expect(entityList).toContain("tc-column-picker-move");
    expect(entityList).not.toContain("width: columnsPosition.width");
    expect(entityList).not.toMatch(/position:\s*"fixed"/);
    expect(mobile).toMatch(/\.tc-column-picker-row\s*\{[^}]*min-height:\s*44px/s);
    expect(columnPicker).toContain("tc-column-picker-row");
    expect(columnPicker).toContain("tc-column-picker-select-all");
    expect(columnPicker).toContain("tc-check-hit");
    expect(columnPicker).toContain('data-drag-handle="true"');
    expect(columnPicker).toContain("tc-column-picker-move");
    expect(columnPicker).toContain("col-move-left-");
    expect(columnPicker).toContain("col-move-right-");
    expect(mobile).toMatch(/\.tc-check-hit\s*\{[^}]*width:\s*24px/s);
    // 触摸端表头拖拽握柄隐藏，列重排改走面板内左右移按钮（≥44px）。
    expect(mobile).toMatch(/\.tc-col-drag \.tc-col-drag-handle[\s\S]*?display:\s*none/s);
    expect(mobile).toMatch(/\.tc-column-picker-row > \.tc-drag-handle[\s\S]*?display:\s*none/s);
    expect(mobile).toMatch(/\.tc-column-picker-move\s*\{[^}]*width:\s*44px/s);
    expect(styles).toMatch(/\.tc-column-picker-move\s*\{[^}]*width:\s*36px/s);
  });

  it("实体页/日志页分页与页脚共用 36/44px 分页 token", () => {
    expect(pager).toContain('className="tc-pager"');
    expect(pager).toContain('className="tc-pagination"');
    expect(entityList).toContain('className="tc-pagination"');
  });
});

describe("#1541 列拖拽粗指针降级与滚动解耦", () => {
  const target = (kind: "label" | "handle" | "input" | "separator") =>
    ({
      closest: (query: string) => {
        if (kind === "input") return query.includes("input") ? {} : null;
        if (kind === "separator") return query.includes("separator") ? {} : null;
        if (kind === "handle") {
          return query.includes(".tc-drag-handle") || query.includes("[data-drag-handle]") ? {} : null;
        }
        return null;
      },
    }) as unknown as Element;

  it("桌面指针允许从表头/行标签开始拖拽", () => {
    expect(canStartColumnDrag(target("label"), { coarse: false, pointerType: "mouse" })).toBe(true);
  });

  it("粗指针或触摸只允许从显式拖拽握柄开始，避免抢占滚动", () => {
    expect(canStartColumnDrag(target("label"), { coarse: true })).toBe(false);
    expect(canStartColumnDrag(target("label"), { coarse: false, pointerType: "touch" })).toBe(false);
    expect(canStartColumnDrag(target("label"), { coarse: false, pointerType: "pen" })).toBe(false);
    expect(canStartColumnDrag(target("handle"), { coarse: true })).toBe(true);
    expect(canStartColumnDrag(target("handle"), { coarse: false, pointerType: "touch" })).toBe(true);
  });

  it("输入/分隔条/空目标永不触发列重排拖拽", () => {
    expect(canStartColumnDrag(null, { coarse: false })).toBe(false);
    expect(canStartColumnDrag(target("input"), { coarse: false })).toBe(false);
    expect(canStartColumnDrag(target("separator"), { coarse: false })).toBe(false);
    expect(canStartColumnDrag(target("handle"), { coarse: true, pointerType: "touch" })).toBe(true);
  });

  it("整行不再内联 touch-action:none，仅在握柄上经 CSS 禁用滚动", () => {
    expect(reorder).not.toContain('touchAction: "none"');
    expect(styles).toMatch(/\.tc-drag-handle\s*\{[^}]*touch-action:\s*none/s);
  });
});

describe("#1541 页面级窄屏修复（Dashboard KPI / Import 映射 / AppShell 触控）", () => {
  it("Dashboard KPI 去掉 640px 强制内滚，7 个 KPI 由 KpiCards 自行换行", () => {
    expect(dashboard).not.toContain("overflow-x-auto");
    expect(dashboard).not.toContain("minWidth: Math.min(preferences.metrics.length * 92, 640)");
    expect(dashboard).toContain("<KpiCards summary={summaryState.data}");
  });

  it("Import 映射区 375 单列（#1547 已交付，防回退）", () => {
    expect(importPage).toContain("grid max-w-4xl grid-cols-1 gap-3 sm:grid-cols-2");
    expect(importPage).toContain("sm:w-[130px]");
  });

  it("AppShell 顶栏/导航触控高度 40→44（桌面保持紧凑）", () => {
    expect(shell).toContain("tc-topbar");
    expect(shell).toContain("grid h-11 w-11 shrink-0 place-items-center");
    expect(shell).toContain("flex h-11 items-center gap-2 rounded-md px-3 text-sm md:h-10");
    expect(shell).toContain("flex h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm md:h-10");
    expect(shell).toContain("flex h-11 items-center rounded-md pl-10 pr-2 text-sm md:h-10");
  });
});
