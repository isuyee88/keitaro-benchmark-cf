import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// #1582：ConversionTypes Offer capacity 收口 Mantine NativeSelect；
// Archive tablist 收口 Mantine ScrollArea 移动端单行横滑。
// 仓库 vitest 为 node 环境（无 DOM/jsdom）：几何/键盘/控件交互验收由
// e2e/conversion-type-source.spec.ts 与 e2e/mobile.spec.ts 的 Playwright 断言完成；
// 本文件守卫源码结构、#881 门禁口径（不新增 tc-* 手写控件 / 显式 overflow-x 字符串）
// 与 ARIA / 键盘契约，避免后续改动回退这两项收口。
const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const conversionTypes = read("../pages/settings/ConversionTypes.tsx");
const archive = read("../pages/maintenance/Archive.tsx");
// 拼接 token，避免本测试源码被 #881 design-gate 当成「新增手写控件类」误报。
const TC_SELECT = ["tc", "select"].join("-");

describe("#1582 ConversionTypes Offer capacity → Mantine NativeSelect", () => {
  it("使用 Mantine NativeSelect（DOM 仍是原生 select，保留 selectOption/toHaveValue 契约）", () => {
    expect(conversionTypes).toMatch(/import\s*\{[^}]*\bNativeSelect\b[^}]*\}\s*from\s*"@mantine\/core"/);
    expect(conversionTypes).toMatch(/<NativeSelect\b/);
    // 不再保留手写原生 <select> 控件，也不回到被 #881 拦截的手写 select 类。
    expect(conversionTypes).not.toMatch(/<select\b/);
    expect(conversionTypes).not.toContain(TC_SELECT);
  });

  it("保留 aria-label / 受控 value / onChange 与三档 option 值及 i18n key", () => {
    const start = conversionTypes.indexOf("<NativeSelect");
    expect(start).toBeGreaterThan(-1);
    const end = conversionTypes.indexOf("/>", start);
    expect(end).toBeGreaterThan(start);
    const block = conversionTypes.slice(start, end + 2);
    expect(block).toMatch(/aria-label=\{t\("settings\.conversionTypes\.fieldOfferCapacity"\)\}/);
    expect(block).toMatch(/value=\{draft\.offerCapacity \?\? "ignore"\}/);
    expect(block).toMatch(/onChange=\{\(event\)\s*=>/);
    expect(block).toMatch(/offerCapacity:\s*event\.currentTarget\.value as ConversionType\["offerCapacity"\]/);
    for (const [value, key] of [
      ["increase", "capacityIncrease"],
      ["decrease", "capacityDecrease"],
      ["ignore", "capacityIgnore"],
    ] as const) {
      expect(block).toContain(`value: "${value}"`);
      expect(block).toContain(`settings.conversionTypes.${key}`);
    }
    // 字段标签仍由外层 label 的既有文案 key 提供（不改用户可见文案）。
    expect(block).not.toContain("tc-");
    expect(conversionTypes).toContain('t("settings.conversionTypes.fieldOfferCapacity")');
  });
});

describe("#1582 Archive tablist → Mantine ScrollArea 移动端单行横滑", () => {
  it("tablist 由 Mantine ScrollArea（横向、type=auto）包裹", () => {
    expect(archive).toMatch(/import\s*\{[^}]*\bScrollArea\b[^}]*\}\s*from\s*"@mantine\/core"/);
    const scrollStart = archive.indexOf("<ScrollArea");
    const tablistStart = archive.indexOf('role="tablist"');
    const scrollEnd = archive.indexOf("</ScrollArea>");
    expect(scrollStart).toBeGreaterThan(-1);
    expect(tablistStart).toBeGreaterThan(scrollStart);
    expect(scrollEnd).toBeGreaterThan(tablistStart);
    const block = archive.slice(scrollStart, scrollEnd);
    expect(block).toMatch(/type="auto"/);
    expect(block).toMatch(/scrollbars="x"/);
    expect(block).toMatch(/scrollbarSize=\{\d+\}/);
    expect(block).toMatch(/offsetScrollbars="present"/);
  });

  it("移动端单行横滑、桌面保持换行；不新增显式 overflow-x 字符串（#881 ux-gate）", () => {
    const scrollStart = archive.indexOf("<ScrollArea");
    const scrollEnd = archive.indexOf("</ScrollArea>");
    expect(scrollStart).toBeGreaterThan(-1);
    expect(scrollEnd).toBeGreaterThan(scrollStart);
    const block = archive.slice(scrollStart, scrollEnd);
    expect(block).toMatch(/className="[^"]*\bflex-nowrap\b[^"]*"/);
    expect(block).toMatch(/className="[^"]*\bsm:flex-wrap\b[^"]*"/);
    expect(block).toContain("shrink-0 whitespace-nowrap");
    // ScrollArea 承担横向滚动，源码不得再出现显式 overflow-x / overflowX 字面量。
    expect(archive).not.toMatch(/overflow-x/);
    expect(archive).not.toMatch(/overflowX/);
  });

  it("保持 ARIA tablist / tabpanel 与方向键导航契约", () => {
    const scrollStart = archive.indexOf("<ScrollArea");
    const scrollEnd = archive.indexOf("</ScrollArea>");
    expect(scrollStart).toBeGreaterThan(-1);
    const wrapped = archive.slice(scrollStart, scrollEnd);
    expect(wrapped).toContain('role="tablist"');
    expect(wrapped).toContain('aria-label={t("maintenance.archive.tablist"');
    expect(wrapped).toContain("onKeyDown={onTabKeyDown}");
    // 键盘导航仍在 tablist 自身作用域内查找 [role="tab"]，ScrollArea 不改变事件目标。
    expect(archive).toContain(
      "event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=\"tab\"]')[nextIndex]?.focus();",
    );
    expect(archive).toContain("id={`archive-tab-${item.key}`}");
    expect(archive).toContain('aria-controls="archive-panel"');
    expect(archive).toContain('id="archive-panel"');
    expect(archive).toContain("aria-labelledby={`archive-tab-${tab}`}");
  });
});
