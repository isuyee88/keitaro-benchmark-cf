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
});
