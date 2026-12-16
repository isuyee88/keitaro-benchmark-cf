// #1549: SSR guards for shared semantic keys (no Close-for-Cancel misuse, localized aria/labels).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import ConfirmDialog from "../components/ConfirmDialog";
import MantinePager from "../components/MantinePager";
import Modal from "../components/Modal";
import ColumnPicker from "../components/ColumnPicker";
import DateRange from "../components/DateRange";
import CountrySelect from "../components/CountrySelect";
import i18n from "./i18n";
import zhCN from "../locales/zh-CN.json";
import { customRangeFromDayKeys } from "./calendar";
import { DialogDepth } from "./dialog-layer";

vi.mock("../components/icons", () => ({ Icon: () => null }));

async function useZh(): Promise<void> {
  i18n.addResourceBundle("zh-CN", "translation", zhCN, true, true);
  await i18n.changeLanguage("zh-CN");
}

function render(node: ReturnType<typeof createElement>): string {
  vi.stubGlobal("React", { createElement });
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  // depth > 0 disables Modal's scroll lock (react-remove-scroll touches document in SSR).
  return renderToStaticMarkup(
    createElement(MantineProvider, { env: "test" as const }, createElement(DialogDepth.Provider, { value: 1 }, node)),
  );
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en-US");
});

describe("#1549 shared component i18n", () => {
  it("ConfirmDialog defaults to Cancel/Confirm instead of Close/Confirm", async () => {
    const props = { open: true, title: "Delete", message: "Sure?", onConfirm: () => {}, onCancel: () => {} };
    const en = render(createElement(ConfirmDialog, props));
    expect(en).toContain('data-testid="confirm-cancel"');
    expect(en).toContain(">Cancel<");
    expect(en).toContain(">Confirm<");
    expect(en).not.toContain(">Close<");

    await useZh();
    const zh = render(createElement(ConfirmDialog, props));
    expect(zh).toContain(">取消<");
    expect(zh).toContain(">确认<");
    expect(zh).not.toContain(">关闭<");
  });

  it("ConfirmDialog keeps explicit labels", () => {
    const html = render(
      createElement(ConfirmDialog, {
        open: true,
        title: "Delete",
        message: "Sure?",
        confirmLabel: "Delete",
        cancelLabel: "Keep",
        onConfirm: () => {},
        onCancel: () => {},
      }),
    );
    expect(html).toContain(">Keep<");
    expect(html).toContain(">Delete<");
  });

  it("Modal close button uses common.close in both locales", async () => {
    const en = render(createElement(Modal, { title: "T", onClose: () => {}, children: "body" }));
    expect(en).toContain('aria-label="Close"');
    await useZh();
    const zh = render(createElement(Modal, { title: "T", onClose: () => {}, children: "body" }));
    expect(zh).toContain('aria-label="关闭"');
  });

  it("ColumnPicker defaults its trigger aria-label from the active locale", async () => {
    const props = {
      columns: [{ key: "a", label: "A" }],
      visible: ["a"],
      onToggle: () => {},
      onReset: () => {},
    };
    const en = render(createElement(ColumnPicker, props));
    expect(en).toContain('data-testid="column-picker"');
    expect(en).toContain('aria-label="Column settings"');
    expect(en).not.toContain("列设置");

    await useZh();
    const zh = render(createElement(ColumnPicker, props));
    expect(zh).toContain('aria-label="列设置"');
  });

  it("MantinePager localizes range/of and page labels (English + zh-CN)", async () => {
    const props = {
      pageSize: 25,
      onPageSize: () => {},
      from: 1,
      to: 25,
      total: 60,
      hasPrev: false,
      hasNext: true,
      onPrev: () => {},
      onNext: () => {},
      onExport: () => {},
      page: 1,
      onPage: () => {},
    };
    const en = render(createElement(MantinePager, props));
    expect(en).toContain("1 - 25 of 60");
    expect(en).toContain('aria-label="First page"');
    expect(en).toContain('aria-label="Last page"');
    expect(en).toContain('aria-label="Previous page"');
    expect(en).toContain('aria-label="Next page"');
    expect(en).toContain(">Export<");

    await useZh();
    const zh = render(createElement(MantinePager, props));
    expect(zh).toContain("1 - 25 共 60");
    expect(zh).toContain('aria-label="首页"');
    expect(zh).toContain('aria-label="末页"');
    expect(zh).toContain('aria-label="上一页"');
    expect(zh).toContain('aria-label="下一页"');
    expect(zh).toContain(">导出<");
  });

  it("DateRange presets, custom-range controls and validation copy follow the locale", async () => {
    const value = customRangeFromDayKeys("2026-11-01", "2026-11-05")!;
    const props = { value: { kind: "custom" as const, range: value }, onChange: () => {}, onClose: () => {} };
    await useZh();
    const zh = render(createElement(DateRange, props));
    expect(zh).toContain("今天");
    expect(zh).toContain("最近 7 天");
    expect(zh).toContain("自定义范围（UTC+8，不含结束时刻）");
    expect(zh).toContain("自定义开始时间");
    expect(zh).toContain("应用自定义范围");
    expect(zh).toContain("取消");
    expect(zh).not.toContain("Apply custom range");
    expect(zh).not.toContain("Pick dates for a custom range");
  });

  it("CountrySelect localizes its legend, search and listbox names (English + zh-CN)", async () => {
    const props = { value: [], onChange: () => {} };
    const en = render(createElement(CountrySelect, props));
    expect(en).toContain("Countries");
    expect(en).toContain('aria-label="Search Countries"');
    expect(en).toContain("Search country name or code");
    expect(en).not.toContain("国家/地区");

    await useZh();
    const zh = render(createElement(CountrySelect, props));
    expect(zh).toContain("国家/地区");
    expect(zh).toContain('aria-label="搜索国家/地区"');
    expect(zh).toContain("搜索国家名称或代码");
    expect(zh).not.toContain("Search country name or code");
  });
});
