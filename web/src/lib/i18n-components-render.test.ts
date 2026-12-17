// #1549 priority-A SSR guards: shared components resolve semantic keys in zh-CN and keep English defaults.
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import CampaignFlowsTable from "../components/CampaignFlowsTable";
import FlowFavouriteButton from "../components/FlowFavouriteButton";
import FlowFavouriteFilter from "../components/FlowFavouriteFilter";
import FlowFiltersEditor from "../components/FlowFiltersEditor";
import LandingSimulatorDrawer from "../components/LandingSimulatorDrawer";
import MonitoringTaskFields from "../components/MonitoringTaskFields";
import OfferCapacityStatus from "../components/OfferCapacityStatus";
import TemplateCombobox from "../components/TemplateCombobox";
import i18n from "./i18n";
import enUS from "../locales/en-US.json";
import zhCN from "../locales/zh-CN.json";
import { EMPTY_TASK_FORM } from "./monitoring-task-form";
import { DialogDepth } from "./dialog-layer";

vi.mock("../components/icons", () => ({ Icon: () => null }));

async function useZh(): Promise<void> {
  i18n.addResourceBundle("zh-CN", "translation", zhCN, true, true);
  await i18n.changeLanguage("zh-CN");
}

function render(node: ReturnType<typeof createElement>): string {
  // Vite transforms this .tsx tree with the classic runtime in tests, so fragments need React.Fragment.
  vi.stubGlobal("React", { createElement, Fragment });
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    createElement(
      MantineProvider,
      { env: "test" as const },
      createElement(QueryClientProvider, { client }, createElement(DialogDepth.Provider, { value: 1 }, node)),
    ),
  );
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en-US");
});

describe("#1549 priority-A shared component i18n", () => {
  it("FlowFavouriteFilter and FlowFavouriteButton follow the locale", async () => {
    const en = render(createElement(FlowFavouriteFilter, { value: false, onChange: () => {} }));
    expect(en).toContain("Favourite flows");

    await useZh();
    const zh = render(createElement(FlowFavouriteFilter, { value: false, onChange: () => {} }));
    expect(zh).toContain("收藏的 Flow");
    expect(zh).not.toContain("Favourite flows");

    const zhButton = render(
      createElement(FlowFavouriteButton, { flowId: "f-1", flowName: "Flow One", isFavourite: false }),
    );
    expect(zhButton).toContain('aria-label="添加收藏 Flow One"');
    expect(zhButton).not.toContain("Add favourite");
  });

  it("MonitoringTaskFields localizes labels and enum options", async () => {
    const props = { taskForm: EMPTY_TASK_FORM, updateForm: () => {} };
    const en = render(createElement(MonitoringTaskFields, props));
    expect(en).toContain("Target type");
    expect(en).toContain(">Does not respond<");
    expect(en).toContain(">Disable flow<");

    await useZh();
    const zh = render(createElement(MonitoringTaskFields, props));
    expect(zh).toContain("目标类型");
    expect(zh).toContain(">无响应<");
    expect(zh).toContain(">禁用 Flow<");
    expect(zh).not.toContain("Does not respond");
  });

  it("FlowFiltersEditor localizes editor chrome, help popover and filter catalog", async () => {
    const props = { value: "", active: false, onChange: () => {} };
    const en = render(createElement(FlowFiltersEditor, props));
    expect(en).toContain("Add filter");
    expect(en).toContain("Loading Geo profiles");
    expect(en).toContain('data-testid="flow-filter-help-trigger"');
    expect(en).toContain('aria-label="Filter syntax and capability notes"');

    await useZh();
    const zh = render(createElement(FlowFiltersEditor, props));
    expect(zh).toContain("添加过滤条件");
    expect(zh).toContain("正在加载 Geo 档案");
    expect(zh).toContain('data-testid="flow-filter-help-trigger"');
    expect(zh).toContain('aria-label="过滤语法与能力说明"');
    expect(zh).not.toContain("Filter syntax and capability notes");
    expect(zh).not.toContain("Loading Geo profiles");

    // The capability notes now live behind the "?" Popover, whose content only mounts when opened
    // (exercised by e2e/flow-filters-v2.spec.ts). Assert every key that Popover renders resolves to
    // translated zh-CN copy, including the provider-required notes, instead of leaking English defaults.
    const popoverKeys = [
      "flowFilters.helpAria",
      "flowFilters.capability.missingData",
      "flowFilters.capability.matching",
      "flowFilters.catalog.operator",
      "flowFilters.catalog.connection_type",
      "flowFilters.unavailable.operator",
      "flowFilters.unavailable.connection_type",
    ] as const;
    for (const key of popoverKeys) {
      expect(zhCN[key], `zh ${key}`).toBeTruthy();
      expect(zhCN[key], `zh ${key} translated`).not.toBe(enUS[key]);
    }
    expect(zhCN["flowFilters.capability.missingData"]).toContain("缺少计数器、Geo 或 provider 数据");
    expect(zhCN["flowFilters.capability.matching"]).toContain("* 匹配任意跨度");

    // Existing country rows keep the original English aria labels under en-US and localize under zh-CN.
    const value = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "country", values: ["US"], mode: "IS", valueMode: "OR", match: "exact" }],
    });
    const zhRow = render(createElement(FlowFiltersEditor, { value, active: false, onChange: () => {} }));
    expect(zhRow).toContain('aria-label="过滤值选择 1"');
    expect(zhRow).toContain('aria-label="移除过滤条件 1"');
    expect(zhRow).toContain("条件 1");

    // Unknown stored filter types must still render a summary pill instead of crashing the editor.
    const unknown = JSON.stringify({ unknown_filter: ["keep-me"] });
    const zhUnknown = render(createElement(FlowFiltersEditor, { value: unknown, active: false, onChange: () => {} }));
    expect(zhUnknown).toContain('data-testid="flow-filter-summary"');
    expect(zhUnknown).toContain("unknown_filter（不支持）");

    await i18n.changeLanguage("en-US");
    const enRow = render(createElement(FlowFiltersEditor, { value, active: false, onChange: () => {} }));
    expect(enRow).toContain('aria-label="Filter values select 1"');
    expect(enRow).toContain('aria-label="Remove filter 1"');
    expect(enRow).toContain("Condition 1");
    const enUnknown = render(createElement(FlowFiltersEditor, { value: unknown, active: false, onChange: () => {} }));
    expect(enUnknown).toContain("unknown_filter (unsupported)");
  });

  it("TemplateCombobox localizes search placeholder and options aria", async () => {
    const options = [{ id: "t1", label: "Template One", hint: "", legacy: false }];
    const props = { label: "Template", value: "", options, onChange: () => {} };
    const en = render(createElement(TemplateCombobox, props));
    expect(en).toContain("Search 1 templates…");

    await useZh();
    const zh = render(createElement(TemplateCombobox, props));
    expect(zh).toContain("搜索 1 个模板…");
    const empty = render(createElement(TemplateCombobox, { ...props, options: [] }));
    expect(empty).toContain("模板库为空");
  });

  it("LandingSimulatorDrawer trigger uses the locale", async () => {
    const en = render(createElement(LandingSimulatorDrawer, { landingId: "l-1" }));
    expect(en).toContain(">Simulate<");

    await useZh();
    const zh = render(createElement(LandingSimulatorDrawer, { landingId: "l-1" }));
    expect(zh).toContain(">模拟访问<");
  });

  it("OfferCapacityStatus localizes its status line", async () => {
    const props = { offerId: "o-1", enabled: false, identity: "admin" };
    const en = render(createElement(OfferCapacityStatus, props));
    expect(en).toContain("Capacity: Disabled");
    expect(en).toContain('aria-label="Offer capacity"');

    await useZh();
    const zh = render(createElement(OfferCapacityStatus, props));
    expect(zh).toContain("容量：已禁用");
    expect(zh).toContain('aria-label="Offer 容量"');
  });

  it("CampaignFlowsTable localizes empty state and action labels", async () => {
    const base = {
      flows: [],
      flowStats: new Map(),
      associationBusy: null,
      associationReset: 0,
      progressionFlowId: null,
      clonePending: false,
      archivePending: false,
      onPatchAssociation: () => {},
      onToggleProgression: () => {},
      onOpenEdit: () => {},
      onClone: () => {},
      onDetach: () => {},
      onArchive: () => {},
    };
    const en = render(createElement(CampaignFlowsTable, base));
    expect(en).toContain("There are no flows yet.");

    await useZh();
    const zh = render(createElement(CampaignFlowsTable, base));
    expect(zh).toContain("暂无 Flow。");
    expect(zh).toContain("名称");
    expect(zh).toContain("状态");
  });
});
