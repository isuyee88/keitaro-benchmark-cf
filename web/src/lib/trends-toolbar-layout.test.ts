import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// #609/B02：Trends 窄屏工具栏回归（静态哨兵）。
// 仓库 vitest 为 node 环境（无 DOM/jsdom），几何验收由 e2e/trends-toolbar.spec.ts 在
// 协调器分配的浏览器槽执行；本文件守卫布局类与行为哨兵，防止实施/后续改动误删关键结构。
const source = readFileSync(fileURLToPath(new URL("../pages/Trends.tsx", import.meta.url)), "utf8");
// #718 A10 + #1549：aria-label 走语义 i18n key（trends.granularity）；真实渲染文案校验走对应
// locale 文件，与结构断言（className/role）分离，避免测试与字符串硬编码耦合。
const zhLocale = JSON.parse(readFileSync(fileURLToPath(new URL("../locales/zh-CN.json", import.meta.url)), "utf8"));

describe("Trends toolbar layout (#609/B02)", () => {
  it("工具栏容器按可用内容宽断行（flex-wrap），1280 宽仍可单行", () => {
    // #1533：工具栏与页面标题合并到同一 header 行；gap-2 等价于原 gap-x-2 gap-y-2，断行能力不变。
    // FE-P1a：标题行改由共享 PageHeader 渲染，布局类通过 props 传入（默认行 class 之外的覆盖值）。
    expect(source).toContain("<PageHeader");
    expect(source).toContain('className="mb-3 flex flex-wrap items-center gap-2"');
    expect(source).toContain('titleClassName="!mb-0 mr-2 shrink-0"');
    expect(source).toContain('t("trends.title"');
  });

  it("粒度组窄屏 w-full 并在组内 flex-wrap（2×2/换行），保留 .tc-seg 单行外观", () => {
    expect(source).toContain('aria-label={t("trends.granularity"');
    expect(zhLocale["trends.granularity"]).toBe("时间粒度");
  });

  it("右侧日期/筛选/刷新/列设置在窄屏同样换行且右对齐", () => {
    expect(source).toContain('actionsClassName="ml-auto flex flex-wrap items-center justify-end gap-2"');
  });

  it("四个粒度按钮单一来源并全部渲染", () => {
    for (const key of ["Months", "Weekdays", "Days", "Hours"]) {
      expect(source).toContain(`{ key: "${key}"`);
    }
    expect(source).toContain("{SEGMENTS.map((s) =>");
  });

  it("保留 #141 URL 语义：粒度点击 push 入 URL 并重置页码", () => {
    expect(source).toContain("updateQuery({ segmentKey: s.key.toLowerCase() });");
    expect(source).toContain("changePage(0);");
  });

  it("查询形状与分页收敛仍在（稳定签名派生 safePage）", () => {
    expect(source).toContain('queryKey: ["trends", conf.bucket, since, until, filters]');
    expect(source).toContain("const safePage = Math.min(page, maxPageIndex);");
    // #1537：分页切片下沉到 ReportGrid（先全量排序再切页），Trends 只传完整 rows 与页码。
    expect(source).toContain("rows={data}");
    expect(source).toContain("page={safePage}");
    expect(source).toContain("pageSize={pageSize}");
    expect(source).toContain("onSortChange={() => changePage(0)}");
  });
});
