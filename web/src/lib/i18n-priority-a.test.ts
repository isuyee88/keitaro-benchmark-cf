// #1549 priority-A i18n helpers: injectable translators keep English defaults while zh resolves semantic keys.
import { describe, expect, it } from "vitest";

import enUS from "../locales/en-US.json";
import zhCN from "../locales/zh-CN.json";
import type { FlowFilterRow } from "../../../shared/flow-filters";
import { flowFilterRowError, parseFlowFilters } from "../../../shared/flow-filters";
import { countryProfileInsertion } from "../../../shared/countries";
import { formulaError, parseFormula } from "../../../shared/custom-metrics";
import { validateImportRow } from "../../../shared/import-conversions";
import {
  monitoringActionLabel,
  monitoringConditionLabel,
  schemaActionLabel,
  type FlowEnumResolver,
} from "../../../shared/flow-display-labels";
import { filterRowEditorError, flowFiltersFormError } from "./flow-filter-form";
import { flowTabCount, flowStatusLabel } from "./flow-display";
import { validateCustomMetricDraft } from "./custom-metric-form";
import { validateAlarmRuleDraft } from "./alarm-rule-form";
import { importTextNeedsHeaderError, parseImportText } from "./import-paste";
import { toImportRows, validateRows } from "./import-conversions";
import { entityArchivedMessage, entitySavedMessage, archiveFlowErrorText } from "./entity-feedback";
import { offerCapacityText } from "./offer-capacity";
import {
  flowFilterCatalogLabel,
  flowFilterGroupLabel,
  flowFilterOptionLabel,
  flowFilterUnavailableReason,
} from "./flow-filter-labels";

const en = enUS as Record<string, string>;
const zh = zhCN as Record<string, string>;

function resolverFrom(bundle: Record<string, string>): FlowEnumResolver {
  return (key, defaultValue, values) => {
    const template = bundle[key];
    if (template === undefined) return defaultValue;
    return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_match, name: string) =>
      values && name in values ? String(values[name]) : `{{${name}}}`,
    );
  };
}

const zhT = resolverFrom(zh);
const enT = resolverFrom(en);

const row = (patch: Partial<FlowFilterRow>): FlowFilterRow => ({
  type: "country",
  values: ["US"],
  mode: "IS",
  valueMode: "OR",
  match: "exact",
  ...patch,
});

describe("#1549 priority-A locale keys", () => {
  it("ships bilingual keys for flow filters, labels, components and helpers", () => {
    const keys = [
      "flowFilters.addFilter",
      "flowFilters.capability.matching",
      "flowFilters.catalog.country",
      "flowFilters.group.geo",
      "flowFilters.unavailable.operator",
      "flowFilters.error.invalidJson",
      "flowFilters.error.ipValues",
      "flowAction.show_text",
      "monitoringCondition.not_respond",
      "monitoringAction.disable_flow",
      "flowEnum.notSelected",
      "flowTabs.filters",
      "flowTabs.filterMany",
      "flowStatus.active",
      "offerCapacity.disabled",
      "offerCapacity.dayLeft",
      "flowFavourite.filter",
      "flowFavourite.add",
      "templateCombobox.noMatch",
      "landingSimulator.title",
      "campaignFlows.empty",
      "statusModal.components",
      "monitoringTask.targetType",
      "customMetricForm.nameRequired",
      "customMetricFormula.empty",
      "alarmRuleForm.idRequired",
      "importPaste.empty",
      "importConversions.error.duplicateId",
      "entityFeedback.created",
      "entityFeedback.usedByCampaigns",
      "entityList.clearSelection",
    ];
    for (const key of keys) {
      expect(en[key], `en ${key}`).toBeTruthy();
      expect(zh[key], `zh ${key}`).toBeTruthy();
      expect(zh[key], `zh ${key} translated`).not.toBe(en[key]);
    }
  });
});

describe("#1549 flow-display labels and tab counts", () => {
  it("localizes flow action and monitoring enum labels when a translator is injected", () => {
    expect(schemaActionLabel("show_text")).toBe("Show as text");
    expect(schemaActionLabel("show_text", zhT)).toBe("显示为文本");
    expect(monitoringConditionLabel("not_respond", zhT)).toBe("无响应");
    expect(monitoringActionLabel("disable_flow", zhT)).toBe("禁用 Flow");
    expect(schemaActionLabel("future_action", zhT)).toBe("future_action（未知）");
    expect(monitoringConditionLabel("", zhT)).toBe("未选择");
  });

  it("localizes flow status and tab count while preserving English defaults", () => {
    expect(flowStatusLabel("active", zhT)).toBe("启用");
    expect(flowStatusLabel("draft", zhT)).toBe("draft");
    expect(flowTabCount("Filters", { status: "known", count: 2 }, zhT)).toEqual({
      text: "过滤条件（2）",
      description: "2 个过滤条件",
    });
    expect(flowTabCount("Monitoring", { status: "loading" }, zhT)).toEqual({
      text: "监控（…）",
      description: "监控任务数量加载中",
    });
    expect(flowTabCount("Filters", { status: "error" }, zhT)).toEqual({
      text: "过滤条件（?）",
      description: "过滤条件数量不可用",
    });
    expect(flowTabCount("Monitoring", { status: "known", count: 1 })).toEqual({
      text: "Monitoring (1)",
      description: "1 monitoring task",
    });
  });
});

describe("#1549 flow filter catalog + validation localization", () => {
  it("localizes catalog labels, groups and unavailable reasons", () => {
    expect(flowFilterCatalogLabel({ type: "country", label: "Country" }, zhT)).toBe("国家/地区");
    expect(flowFilterGroupLabel("GEO", zhT)).toBe("地理位置");
    expect(
      flowFilterOptionLabel({ type: "operator", label: "Mobile operator", availability: "provider_required" }, zhT),
    ).toBe("移动运营商（需要 provider）");
    expect(
      flowFilterOptionLabel(
        { type: "connection_type", label: "Connection type", availability: "provider_required" },
        zhT,
      ),
    ).toBe("连接类型（需要 provider）");
    expect(flowFilterOptionLabel({ type: "country", label: "Country", availability: "supported" }, zhT)).toBe(
      "国家/地区",
    );
    expect(
      flowFilterOptionLabel({ type: "operator", label: "Mobile operator", availability: "provider_required" }, enT),
    ).toBe("Mobile operator (provider required)");
    expect(
      flowFilterUnavailableReason(
        {
          type: "operator",
          unavailableReason: "Carrier identification is not available from the current request metadata.",
        },
        zhT,
      ),
    ).toBe("当前请求元数据无法识别运营商。");
    expect(flowFilterCatalogLabel({ type: "country", label: "Country" })).toBe("Country");
  });

  it("localizes shared row/parse errors and editor wrapper errors", () => {
    expect(flowFilterRowError(row({ type: "ip", values: ["bad-ip"] }))).toContain("IP values");
    expect(flowFilterRowError(row({ type: "ip", values: ["bad-ip"] }), zhT)).toContain("IP 值");
    expect(flowFilterRowError(row({ type: "country", values: ["USA"] }), zhT)).toContain("两位");
    const parsed = parseFlowFilters("{broken", zhT);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.issues[0].message).toBe("无效的过滤 JSON");
    expect(filterRowEditorError(row({ type: "operator", values: ["true"] }), zhT)).toContain("当前请求元数据");
    expect(flowFiltersFormError("{broken", 0, zhT)).toContain("无效的过滤 JSON");
    expect(flowFiltersFormError('{"version":2,"rows":[{"type":"ip","values":["bad-ip"]}]}', 0, zhT)).toContain("IP 值");
  });

  it("localizes Geo profile insertion errors", () => {
    expect(countryProfileInsertion(["FR"], ["Atlantis"])).toMatchObject({ ok: false });
    expect(countryProfileInsertion(["FR"], ["Atlantis"], zhT)).toMatchObject({
      ok: false,
      error: expect.stringContaining("未知国家"),
    });
  });
});

describe("#1549 helper translators keep defaults and localize when injected", () => {
  it("custom metric form and shared formula errors", () => {
    expect(validateCustomMetricDraft({ name: "", formula: "", decimals: 9, highlighting: [] }).nameError).toBe(
      "Name is required.",
    );
    const zhResult = validateCustomMetricDraft(
      { name: "", formula: "clicks; DROP", decimals: 9, highlighting: [] },
      zhT,
    );
    expect(zhResult.nameError).toBe("名称为必填项。");
    expect(zhResult.decimalsError).toContain("0 到 6");
    expect(zhResult.formulaError).toContain("不支持的字符");
    const enResult = validateCustomMetricDraft(
      { name: "x", formula: "clicks; DROP", decimals: 2, highlighting: [] },
      enT,
    );
    expect(enResult.formulaError).toContain("Unsupported character");
  });

  it("shared formula parser localizes through the injected resolver", () => {
    expect(formulaError("")).toBe("公式不能为空");
    expect(formulaError("", zhT)).toBe("公式不能为空");
    expect(formulaError("", enT)).toBe("Formula is required");
    expect(parseFormula("clicks; DROP", enT)).toMatchObject({
      ok: false,
      error: expect.stringContaining("Unsupported"),
    });
    expect(parseFormula("clicks + 1", zhT)).toMatchObject({ ok: true });
  });

  it("alarm rule form localizes messages", () => {
    expect(
      validateAlarmRuleDraft({ id: "", metric: "roi", channel: "console", threshold: "0", cooldownMin: "60" }).errors
        .id,
    ).toBe("Rule ID is required.");
    const zhResult = validateAlarmRuleDraft(
      { id: "", metric: "roi", channel: "console", threshold: "99999", cooldownMin: "0" },
      zhT,
    );
    expect(zhResult.errors.id).toBe("规则 ID 为必填项。");
    expect(zhResult.errors.threshold).toContain("阈值");
    expect(zhResult.errors.cooldown).toContain("冷却");
  });

  it("import paste and import row errors localize", () => {
    expect(() => parseImportText("  ")).toThrow("Paste at least one row, or choose a CSV file.");
    expect(() => parseImportText("  ", zhT)).toThrow("至少粘贴一行，或选择 CSV 文件。");
    const headerOnly = parseImportText("click_id", zhT);
    expect(importTextNeedsHeaderError(headerOnly, zhT)).toBe("CSV 需要表头行和至少一行数据。");
    expect(importTextNeedsHeaderError(headerOnly)).toBe("CSV needs a header row and at least one data row.");
    const missingColumns = parseImportText("click_id,foo\nx,1", zhT);
    expect(importTextNeedsHeaderError(missingColumns, zhT)).toContain("找不到点击 ID");
    expect(validateImportRow({ clickId: "k" }, 1)).toMatchObject({ error: { message: "revenue is required" } });
    expect(validateImportRow({ clickId: "k" }, 1, zhT)).toMatchObject({
      error: { message: expect.stringContaining("收入") },
    });
    const issues = validateRows(
      toImportRows(
        [
          ["k", "1"],
          ["k", "2"],
        ],
        { clickId: 0, revenue: 1 },
      ),
      zhT,
    );
    expect(issues.some((issue) => issue.message.includes("重复"))).toBe(true);
  });

  it("entity feedback and offer capacity localize", () => {
    expect(entitySavedMessage("Campaign", false)).toBe("Campaign saved");
    expect(entitySavedMessage("Campaign", true, zhT)).toBe("Campaign 已创建");
    expect(entityArchivedMessage("Campaign", zhT)).toBe("Campaign 已归档");
    expect(archiveFlowErrorText(new Error("x"), zhT)).toBe("x");
    expect(offerCapacityText({ status: "available", value: { enabled: false } })).toBe("Disabled");
    expect(offerCapacityText({ status: "available", value: { enabled: false } }, zhT)).toBe("已禁用");
    expect(
      offerCapacityText(
        {
          status: "available",
          value: {
            enabled: true,
            day: { used: 3, limit: 10, remaining: 7 },
            total: { used: 4, limit: 20, remaining: 16 },
          },
        },
        zhT,
      ),
    ).toBe("当日剩余 7 / 10 · 总计剩余 16 / 20");
  });
});
