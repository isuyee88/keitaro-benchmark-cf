// log-cell-truncation.test.ts —— Issue #1641 Steps 3/5：日志单元格长文本截断 + 完整值入口契约。
// 仓库单测运行在 node（无 DOM）：可 SSR 的用 renderToStaticMarkup 断言渲染契约；
// 纯展示逻辑之外，其余（悬停 title、列宽、详情抽屉）以源码静态断言 + e2e/click-log.spec.ts、
// e2e/conversion-log.spec.ts、e2e/log-details.spec.ts 的现有交互契约共同守护。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import LogTextCell, { LOG_TEXT_CELL_TITLE_MIN_LENGTH } from "../components/LogTextCell";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const dshGlobal = globalThis as typeof globalThis & { React?: unknown };
if (!dshGlobal.React) dshGlobal.React = React;

const LONG_URL = "https://track.example/click?campaign=long-campaign-name&sub_id_1=0123456789abcdef";

afterEach(() => vi.unstubAllGlobals());

describe("Issue #1641 log long-text cells", () => {
  it("SSR: long values truncate at 280px and expose the full value through title", () => {
    const html = renderToStaticMarkup(createElement(LogTextCell, { text: LONG_URL }));
    expect(html).toContain('class="block max-w-[280px] truncate"');
    expect(html).toContain(`title="${LONG_URL.replaceAll("&", "&amp;")}"`);
    expect(html).toContain(`>${LONG_URL.replaceAll("&", "&amp;")}</span>`);
  });

  it("SSR: localized/redacted display text never leaks the raw value through title", () => {
    const raw = "Collection disabled (privacy) — reason retained in full";
    const display = "已按隐私设置关闭采集（完整原因仅在详情抽屉展示，列表 tooltip 不暴露原始值）";
    const html = renderToStaticMarkup(createElement(LogTextCell, { text: raw, display }));
    expect(html).toContain(`>${display}</span>`);
    expect(html).toContain(`title="${display}"`);
    expect(html).not.toContain(raw);
  });

  it("SSR: short values do not add a noisy title", () => {
    const html = renderToStaticMarkup(createElement(LogTextCell, { text: "Approved" }));
    expect(html).toBe('<span class="block max-w-[280px] truncate">Approved</span>');
    expect(LOG_TEXT_CELL_TITLE_MIN_LENGTH).toBe(24);
  });

  it("ConversionLog: non-entity cells use the shared truncating cell and keep entity/missing/detail rendering", () => {
    const source = read("../pages/ConversionLog.tsx");
    expect(source).toMatch(/import LogTextCell[\s,].*from "\.\.\/components\/LogTextCell"/);
    expect(source).toContain("<LogTextCell");
    expect(source).toContain("display={logCellText(column.key");
    expect(source).toContain("<EntityRefLink");
    expect(source).toContain("logEntityForColumn");
    expect(source).toContain("logs.column.notStoredConversion");
    expect(source).toContain("LogRecordDetails");
    expect(source).toContain("conversionDetails(details.selected)");
    // The old bare raw-text return (no truncation/title) must not come back.
    expect(source).not.toContain("logCellText(column.key, String(column.value(row)))");
  });

  it("ClickLog: plain cells share the same primitive while entity and dimension cells keep their titles", () => {
    const source = read("../pages/ClickLog.tsx");
    expect(source).toMatch(/import LogTextCell[\s,].*from "\.\.\/components\/LogTextCell"/);
    expect(source).toContain("<LogTextCell");
    expect(source).toContain("dimensionKindForColumn");
    expect(source).toContain("<DimensionValue");
    expect(source).toContain("<EntityRefLink");
    expect(source).toContain("title={text}");
  });

  it("table CSS keeps the 280px ellipsis bound as the last line of defence", () => {
    const css = read("../components/MantineLogTable.css");
    expect(css).toMatch(/\.tc-log-table tbody td\s*\{[^}]*max-width:\s*280px/s);
    expect(css).toMatch(/text-overflow:\s*ellipsis/);
    expect(css).toMatch(/overflow:\s*hidden/);
  });

  it("MantineLogTable keeps a stable DataTable instance during column resize without key={widthVersion} remount", () => {
    const source = read("../components/MantineLogTable.tsx");
    expect(source).not.toContain("widthVersion");
    expect(source).not.toContain("setWidthVersion");
    expect(source).toContain("syncTableColumnWidths");
    expect(source).toContain('tableLayout = hasCustomWidths ? "fixed" : ""');
    expect(source).toContain('document.body.style.userSelect = "none"');
    expect(source).toContain('document.body.style.cursor = "col-resize"');
    expect(source).toContain("resizeCleanupRef");
  });

  it("GlobalSearch exposes keyboard shortcut hint Tooltip and aria-keyshortcuts without breaking aria-label", () => {
    const source = read("../components/GlobalSearch.tsx");
    expect(source).toContain('aria-label={t("shell.search.open")}');
    expect(source).toContain('aria-keyshortcuts="Control+k Meta+k"');
    expect(source).toContain("<Tooltip");
    expect(source).toContain('shortcut="mod + K"');
  });
});
