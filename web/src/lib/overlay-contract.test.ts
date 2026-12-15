// overlay-contract.test.ts —— #1545 浮层/弹层/Portal/焦点栈/层级收敛的静态与 SSR 契约。
// 仓库单测运行在 node（无 DOM）：可 SSR 的用 renderToStaticMarkup 断言初始无障碍契约；
// 交互面（Esc 只关最上层、Portal 不被裁剪、焦点归还、拖拽取消）由
// e2e/overlay-contract.spec.ts、column-picker-responsive.spec.ts、settings-responsive.spec.ts 覆盖。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { describe, expect, it, vi } from "vitest";

import ColumnPicker from "../components/ColumnPicker";
import HelpTip from "../components/HelpTip";
import TemplateCombobox from "../components/TemplateCombobox";

vi.mock("../components/icons", () => ({ Icon: () => null }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

const dshGlobal = globalThis as typeof globalThis & { React?: unknown };
if (!dshGlobal.React) dshGlobal.React = React;

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

function render(node: unknown) {
  return renderToStaticMarkup(createElement(MantineProvider as never, { env: "test" as const }, node as never));
}

describe("#1545 ColumnPicker：Mantine Popover + Portal + ARIA 触发契约", () => {
  const picker = read("../components/ColumnPicker.tsx");

  it("SSR：触发按钮暴露 aria-haspopup/aria-expanded 与 data-testid 契约", () => {
    const html = render(
      createElement(
        ColumnPicker as never,
        {
          columns: [{ key: "id", label: "ID" }],
          visible: ["id"],
          onToggle: () => {},
          onChange: () => {},
          onReset: () => {},
        } as never,
      ),
    );
    expect(html).toContain('data-testid="column-picker"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    // 关闭态不渲染面板；打开时经 Portal 挂到 body（不被 overflow 容器裁剪）。
    expect(html).not.toContain('data-testid="column-picker-panel"');
  });

  it("源码契约：Popover withinPortal + useEscapeLayer + 保留搜索/全选/拖拽/testid", () => {
    expect(picker).toContain("Popover");
    expect(picker).toContain("withinPortal");
    expect(picker).toContain("useEscapeLayer");
    expect(picker).toContain("popupZIndex");
    expect(picker).toContain('data-testid="column-picker-panel"');
    expect(picker).toContain('data-testid="column-search"');
    expect(picker).toContain("col-toggle-");
    expect(picker).toContain('data-testid="column-order-list"');
    expect(picker).toContain("useColumnReorder");
    expect(picker).not.toContain("<details");
  });
});

describe("#1545 TcDataTable 列菜单：列勾选项 + Portal + 滚动/视口", () => {
  const table = read("../components/TcDataTable.tsx");

  it("源码契约：未设置 toggleable 的列进入菜单；withinPortal 且限高滚动", () => {
    expect(table).toContain("columnToggleOptions");
    expect(table).toContain("withinPortal");
    expect(table).not.toContain("withinPortal={false}");
    expect(table).toContain("dropdownZIndex");
    expect(table).toContain("closeOnItemClick={false}");
    expect(table).toMatch(/maxHeight/);
    expect(table).toMatch(/overflowY:\s*"auto"/);
  });
});

describe("#1545 浮层入栈与 Mantine capture Esc 协调", () => {
  it("Modal：z-index 走语义 token，Esc 由栈独占（不依赖 Mantine capture listener）", () => {
    const modal = read("../components/Modal.tsx");
    expect(modal).toContain("layerZIndex(depth)");
    expect(modal).not.toMatch(/300\s*\+\s*depth/);
    expect(modal).toContain("closeOnEscape={false}");
  });

  it("EntityModal：开启背景滚动锁并保留 closeOnEscape={false}", () => {
    const entityModal = read("../components/EntityModal.tsx");
    expect(entityModal).toContain("closeOnEscape={false}");
    expect(entityModal).not.toContain("lockScroll={false}");
    expect(entityModal).toMatch(/lockScroll/);
    expect(entityModal).toContain("layerZIndex(");
  });

  it("TimezoneSelect：展开时注册更高层并消费 Esc", () => {
    const source = read("../components/TimezoneSelect.tsx");
    expect(source).toContain("useEscapeLayer");
    expect(source).toContain("popupZIndex");
    expect(source).toContain("withinPortal");
  });

  it("FlowFiltersEditor MultiSelect：受控 dropdown 入栈 + 层级 token", () => {
    const source = read("../components/FlowFiltersEditor.tsx");
    expect(source).toContain("useEscapeLayer");
    expect(source).toContain("popupZIndex");
    expect(source).toContain("dropdownOpened");
    expect(source).toContain("onDropdownOpen");
  });

  it("LandingSimulatorDrawer：注册更高层且关闭裸 Mantine Modal 的重复 Esc", () => {
    const source = read("../components/LandingSimulatorDrawer.tsx");
    expect(source).toContain("useEscapeLayer");
    expect(source).toContain("closeOnEscape={false}");
    expect(source).toContain("layerZIndex(");
    expect(source).toContain("DialogDepth");
  });
});

describe("#1545 TemplateCombobox：Portal + listbox/aria-activedescendant", () => {
  const source = read("../components/TemplateCombobox.tsx");

  it("SSR：输入框初始角色与 aria 契约", () => {
    const html = render(
      createElement(
        TemplateCombobox as never,
        {
          label: "From template",
          value: "",
          options: [{ id: "rollerads", label: "RollerAds", hint: "", legacy: false }],
          onChange: () => {},
          testId: "tpl",
        } as never,
      ),
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="tpl-listbox"');
    expect(html).toContain('data-testid="tpl"');
    // 关闭态不渲染 listbox（保持旧实现的条件挂载语义）。
    expect(html).not.toContain('role="listbox"');
  });

  it("源码契约：Mantine Combobox withinPortal + aria-activedescendant + useEscapeLayer", () => {
    expect(source).toContain("Combobox");
    expect(source).toContain("withinPortal");
    expect(source).toContain("aria-activedescendant");
    expect(source).toContain("aria-selected");
    expect(source).toContain("useEscapeLayer");
    expect(source).toContain("popupZIndex");
    expect(source).toContain("filterTemplateOptions");
  });
});

describe("#1545 HelpTip：Esc 入栈 + 边界翻转/最大宽度", () => {
  const source = read("../components/HelpTip.tsx");

  it("SSR：触发按钮 aria-expanded/controls 与隐藏文本仍在场", () => {
    const html = render(createElement(HelpTip as never, { text: "Helpful copy", label: "Help" } as never));
    expect(html).toContain('data-testid="help-tip"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-testid="help-tip-content"');
    expect(html).toContain("Helpful copy");
  });

  it("源码契约：useEscapeLayer + Mantine stop-propagation 标记 + 视口内翻转/限宽", () => {
    expect(source).toContain("useEscapeLayer");
    expect(source).toContain("data-mantine-stop-propagation");
    expect(source).toContain("innerWidth");
    expect(source).toContain("innerHeight");
    expect(source).toMatch(/maxWidth/);
  });
});

describe("#1545 z-index 语义 token 替换散落硬编码", () => {
  it("TcMantineProvider Notifications 使用 --z-toast token", () => {
    const provider = read("../components/TcMantineProvider.tsx");
    expect(provider).toContain("Z_INDEX.toast");
    expect(provider).not.toContain("zIndex={400}");
  });

  it("CreateReport 浮层使用 --z-popover token 而非 350 字面量", () => {
    const page = read("../pages/CreateReport.tsx");
    expect(page).toContain("Z_INDEX.popover");
    expect(page).not.toContain("zIndex={350}");
  });

  it("RelationSelect 下拉使用 --z-popover/--z-modal-popover token 而非 360 字面量", () => {
    const source = read("../components/RelationSelect.tsx");
    expect(source).toContain("popupZIndex(depth)");
    expect(source).toContain("DialogDepth");
    expect(source).not.toContain("zIndex={360}");
    expect(source).toContain("useEscapeLayer");
  });

  it("DateRange 浮层使用 popupZIndex 而非手写 300 + (depth + 1) * 10 公式", () => {
    const source = read("../components/DateRange.tsx");
    expect(source).toContain("popupZIndex(depth)");
    expect(source).not.toMatch(/300\s*\+\s*\(depth\s*\+\s*1\)\s*\*\s*10/);
    expect(source).toContain("withinPortal");
    expect(source).toContain("useEscapeLayer");
  });

  it("LogQuickFilterBar 三个 Select 使用 dropdownZIndex token 并注册 Esc 栈（不再写死 350）", () => {
    const source = read("../components/LogQuickFilterBar.tsx");
    expect(source).toContain("dropdownZIndex");
    expect(source).toContain("useEscapeLayer");
    expect(source).toContain("DialogDepth");
    expect(source).not.toContain("zIndex: 350");
    // 三个快捷筛选都必须受控 dropdownOpened，才能被 Esc 栈顶正确关闭。
    expect((source.match(/<StackedSelect/g) ?? []).length).toBe(3);
    expect(source).toContain("dropdownOpened={open}");
  });
});

describe("#1545 Modal footer 常驻 + 关闭守卫（F-MODAL-05/08/09）", () => {
  it("Modal：footer 插槽固定在滚动体之外，支持 closeDisabled 阻止 Esc/X/遮罩关闭", () => {
    const modal = read("../components/Modal.tsx");
    expect(modal).toContain("closeDisabled");
    expect(modal).toContain('data-testid="modal-footer"');
    expect(modal).toContain('data-testid="modal-body"');
    expect(modal).toContain("closeOnClickOutside={!closeDisabled}");
    expect(modal).toContain('overflowY: "auto"');
    expect(modal).toContain('flexDirection: "column"');
    expect(modal).not.toContain('maxHeight: "calc(100dvh - 11rem)"');
  });

  it("FlowAttachDialog：操作区移入 footer、pending 阻止关闭、选中草稿关闭前确认、失败可重试", () => {
    const source = read("../components/FlowAttachDialog.tsx");
    expect(source).toContain("footer=");
    expect(source).toContain("closeDisabled={attach.isPending}");
    expect(source).toContain("flow-attach-submit");
    expect(source).toContain("closeIntent(");
    expect(source).toContain("ConfirmDialog");
    expect(source).toContain("flowsQ.refetch()");
  });

  it("BlackWhiteListsModal：操作区移入 footer、pending 阻止关闭/切换、草稿关闭确认、加载失败 Retry", () => {
    const source = read("../components/BlackWhiteListsModal.tsx");
    expect(source).toContain("footer=");
    expect(source).toContain("closeDisabled={saving}");
    expect(source).toContain("closeIntent(");
    expect(source).toContain("ConfirmDialog");
    expect(source).toContain("campaigns.refetch()");
    expect(source).toContain("Retry campaigns");
  });

  it("SimulateTrafficModal：操作区移入 footer，模拟进行中阻止 Esc/X/遮罩关闭", () => {
    const source = read("../components/SimulateTrafficModal.tsx");
    expect(source).toContain("footer=");
    expect(source).toContain("closeDisabled={run.isPending}");
    expect(source).toContain("closeIntent(");
    expect(source).toContain("simulate-result");
  });

  it("FlowFavouriteInsert：操作区移入 footer，submitting ref 与 closeDisabled 双重守卫", () => {
    const source = read("../components/FlowFavouriteInsert.tsx");
    expect(source).toContain("footer=");
    expect(source).toContain("closeDisabled={insert.isPending}");
    expect(source).toContain("closeIntent(");
    expect(source).toContain("submitting.current");
  });

  it("RelationSelect 内联 Create 弹窗：操作区移入 footer 且 pending 时保持原关闭守卫", () => {
    const source = read("../components/RelationSelect.tsx");
    expect(source).toContain("footer=");
    expect(source).toContain("closeDisabled={create.isPending}");
    expect(source).toContain("closeIntent(");
    expect(source).toContain("dismissCreate");
  });

  it("LandingSimulatorDrawer：模拟进行中不关闭，失败保留输入并给 Retry", () => {
    const source = read("../components/LandingSimulatorDrawer.tsx");
    expect(source).toContain("closeIntent(");
    expect(source).toContain("Retry");
    expect(source).toContain('role="alert"');
    expect(source).toContain("useEscapeLayer");
    expect(source).toContain("closeOnEscape={false}");
  });
});
