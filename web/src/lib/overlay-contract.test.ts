// overlay-contract.test.ts —— #1545 浮层/弹层/Portal/焦点栈/层级收敛的静态与 SSR 契约。
// 仓库单测运行在 node（无 DOM）：可 SSR 的用 renderToStaticMarkup 断言初始无障碍契约；
// 交互面（Esc 只关最上层、Portal 不被裁剪、焦点归还、拖拽取消）由
// e2e/overlay-contract.spec.ts、column-picker-responsive.spec.ts、settings-responsive.spec.ts 覆盖。
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { describe, expect, it, vi } from "vitest";

import ColumnPicker from "../components/ColumnPicker";
import HelpTip from "../components/HelpTip";
import StackedMultiSelect from "../components/StackedMultiSelect";
import TemplateCombobox from "../components/TemplateCombobox";
import { UI_1641_BASELINE_CONTRACT } from "../components/ui-blocks/index";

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

  it("LandingSimulatorDrawer：改走共享 Modal（dialog 栈 + footer 常驻 + closeDisabled），不再用裸 Mantine Modal", () => {
    const source = read("../components/LandingSimulatorDrawer.tsx");
    expect(source).toContain('import Modal from "./Modal"');
    expect(source).not.toMatch(/import\s*\{[^}]*Modal[^}]*\}\s*from\s*["']@mantine\/core["']/);
    expect(source).toContain("closeDisabled={sim.isPending}");
    expect(source).toContain("footer=");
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
    const page = read("../pages/create-report/ReportChipsBar.tsx");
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

  it("LogQuickFilterBar 三个 Select 走共享 StackedSelect 入栈（不再写死 350）", () => {
    const source = read("../components/LogQuickFilterBar.tsx");
    expect(source).toContain("StackedSelect");
    expect(source).not.toContain("zIndex: 350");
    // 三个快捷筛选都走受控 dropdownOpened 的共享 StackedSelect，才能被 Esc 栈顶正确关闭。
    expect((source.match(/<StackedSelect/g) ?? []).length).toBe(3);
    expect(source).not.toContain("function StackedSelect");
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
    expect(source).toContain('import Modal from "./Modal"');
    expect(source).toContain("closeDisabled={sim.isPending}");
    expect(source).toContain("closeIntent(");
    expect(source).toContain("Retry");
    expect(source).toContain('role="alert"');
  });
});

describe("#1545 残余：共享 StackedSelect 统一 Mantine Select 浮层", () => {
  const stacked = read("../components/StackedSelect.tsx");

  it("StackedSelect：受控 dropdownOpened + Esc 入栈 + dropdownZIndex 语义 token", () => {
    expect(stacked).toContain("useEscapeLayer");
    expect(stacked).toContain("dropdownOpened={open}");
    expect(stacked).toContain("onDropdownOpen");
    expect(stacked).toContain("onDropdownClose");
    expect(stacked).toContain("dropdownZIndex");
    expect(stacked).toContain("DialogDepth");
    expect(stacked).not.toMatch(/zIndex:\s*\d+/);
  });

  it("TrendsQuickFilters：两个快捷 Select 走 StackedSelect，不再写死 zIndex 350", () => {
    const source = read("../components/TrendsQuickFilters.tsx");
    expect(source).toContain("StackedSelect");
    expect((source.match(/<StackedSelect/g) ?? []).length).toBe(2);
    expect(source).not.toContain("zIndex: 350");
    expect(source).not.toContain("@mantine/core");
  });

  it("MantineEntityList / MantinePager / AlarmRulesSection：Select 浮层统一走 StackedSelect", () => {
    const entityListDir = fileURLToPath(new URL("../components/entity-list", import.meta.url));
    const entityListFiles = readdirSync(entityListDir)
      .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
      .sort();
    const entityList = [
      read("../components/MantineEntityList.tsx"),
      ...entityListFiles.map((f) => read(`../components/entity-list/${f}`)),
    ].join("\n");
    expect(entityList).toContain("StackedSelect");
    expect((entityList.match(/<StackedSelect/g) ?? []).length).toBe(3);
    expect(entityList).not.toMatch(/zIndex:\s*(?:350|1000)/);

    const pager = read("../components/MantinePager.tsx");
    expect(pager).toContain("StackedSelect");
    expect((pager.match(/<StackedSelect/g) ?? []).length).toBe(1);

    const alarms = read("../pages/settings/AlarmRulesSection.tsx");
    expect(alarms).toContain("StackedSelect");
    expect((alarms.match(/<StackedSelect/g) ?? []).length).toBe(2);
    // #1185 D4 F4：作用域目标/渠道+冷却控件拆到 AlarmRuleTargetFields（仍统一走 StackedSelect，不引入原生 Select）。
    const alarmTargetFields = read("../pages/settings/AlarmRuleTargetFields.tsx");
    expect(alarmTargetFields).toContain("StackedSelect");
    expect((alarmTargetFields.match(/<StackedSelect/g) ?? []).length).toBe(2);
  });
});

describe("#1545 残余：SavedReportsPopover 入栈与焦点归还", () => {
  const source = read("../components/SavedReportsPopover.tsx");

  it("受控 opened + useEscapeLayer + returnFocus + Portal + popupZIndex token", () => {
    expect(source).toContain("opened={opened}");
    expect(source).toContain("useEscapeLayer");
    expect(source).toContain("returnFocus");
    expect(source).toContain("closeOnEscape={false}");
    expect(source).toContain("withinPortal");
    expect(source).toContain("popupZIndex");
    expect(source).toContain("DialogDepth");
  });

  it("保留既有 data-testid/行为契约", () => {
    expect(source).toContain('data-testid="saved-reports-trigger"');
    expect(source).toContain('data-testid="saved-report-name-input"');
    expect(source).toContain('data-testid="saved-report-save-btn"');
    expect(source).toContain("saved-report-apply-${preset.name}");
    expect(source).toContain("saved-report-delete-${preset.name}");
    expect(source).toContain("saved-reports-empty");
  });
});

describe("#1545 残余：PostbackModal / StatusModal footer、守卫与重试", () => {
  it("PostbackModal：操作区移入 footer、保存中阻止关闭、别名草稿关闭确认、加载失败可重试", () => {
    const source = read("../components/PostbackModal.tsx");
    expect(source).toContain("footer=");
    expect(source).toContain("closeDisabled={saving}");
    expect(source).toContain("closeIntent(");
    expect(source).toContain("ConfirmDialog");
    expect(source).toContain("q.refetch()");
    expect(source).toContain('data-testid="postback-panel"');
    expect(source).toContain('data-testid="postback-save"');
    // 既有操作按钮只迁移到 footer（存量类名行迁移，非净新增）；新 Retry 走 Mantine Button。
    expect(source).toContain("@mantine/core");
  });

  it("StatusModal：主查询失败提供 Retry（保留既有 status-panel/文案）", () => {
    const source = read("../components/StatusModal.tsx");
    expect(source).toContain("q.refetch()");
    expect(source).toContain("Retry");
    expect(source).toContain('data-testid="status-panel"');
    expect(source).toContain("Load failed:");
  });
});

describe("#1545 残余：CampaignMabDialog 改走共享 Modal footer/守卫/重试", () => {
  const source = read("../components/CampaignMabDialog.tsx");

  it("使用共享 Modal（dialog 栈 + footer 插槽），不再用裸 Mantine Modal", () => {
    expect(source).toContain('from "./Modal"');
    expect(source).not.toMatch(/import\s*\{\s*Modal\s*\}\s*from\s*"@mantine\/core"/);
    expect(source).toContain("footer=");
    expect(source).toContain("closeDisabled={apply.isPending}");
    expect(source).toContain("preview.refetch()");
    expect(source).toContain("onOpenChange");
    expect(source).toContain('data-testid="campaign-mab-apply"');
  });
});

describe("#1545 残余：Users / ApiKeysModal footer、守卫与重试", () => {
  it("Users EditorModal：操作区移入 footer、提交中阻止关闭、既有未保存确认保留", () => {
    const source = read("../pages/users/UserEditorModal.tsx");
    expect(source).toContain("footer=");
    expect(source).toContain("closeDisabled={form.submitting}");
    expect(source).toContain("closeIntent(");
    expect(source).toContain("ConfirmDialog");
    expect(source).toContain('data-testid="user-editor"');
    expect(source).toContain('data-testid="user-save"');
  });

  it("ApiKeysModal：关闭按钮移入 footer、创建进行中阻止关闭、列表失败可重试", () => {
    const source = read("../pages/users/ApiKeysModal.tsx");
    expect(source).toContain("footer=");
    expect(source).toContain("closeDisabled={creating}");
    expect(source).toContain("keys.refetch()");
    expect(source).toContain('data-testid="api-keys-close"');
    // #1546 一次性明文未复制保护拆到 use-created-key.ts 后仍保留。
    expect(read("../pages/users/use-created-key.ts")).toContain("keyAtRisk");
  });
});

describe("#1618 Track 3 interaction & overlay contracts", () => {
  it("ConfirmDialog：passes closeDisabled={busy} to shared Modal", () => {
    const source = read("../components/ConfirmDialog.tsx");
    expect(source).toContain("closeDisabled={busy}");
  });

  it("CreateReport：chip Popover uses useEscapeLayer + closeOnEscape={false} instead of raw document keydown", () => {
    const source = read("../pages/create-report/ReportChipsBar.tsx");
    expect(source).toContain("useEscapeLayer");
    expect(source).toContain("closeOnEscape={false}");
    expect(source).not.toContain('document.addEventListener("keydown"');
  });

  it("LandingRoutingPanel：uses StackedSelect and ConfirmDialog for rule deletion", () => {
    const source = read("../components/LandingRoutingPanel.tsx");
    expect(source).toContain("StackedSelect");
    expect(source).not.toContain("zIndex: 350");
    expect(source).toContain("ConfirmDialog");
  });

  it("ColumnPicker：sets indeterminate state on Select All checkbox", () => {
    const source = read("../components/ColumnPicker.tsx");
    expect(source).toContain(".indeterminate =");
  });

  it("SettingsShell：uses semantic button for settings-help", () => {
    const source = read("../pages/settings/SettingsShell.tsx");
    expect(source).toContain('type="button"');
    expect(source).toContain('data-testid="settings-help"');
    expect(source).not.toContain('href="#"');
  });
});

describe("#1641 Step 4：日志详情右侧 Drawer + 嵌套 Esc + 图标一致性", () => {
  const drawer = read("../components/TcDetailDrawer.tsx");
  const details = read("../components/LogRecordDetails.tsx");
  const filter = read("../components/FilterDialog.tsx");
  const multi = read("../components/StackedMultiSelect.tsx");
  const dialogLayer = read("./dialog-layer.ts");
  const picker = read("../components/ColumnPicker.tsx");
  const postback = read("../components/PostbackModal.tsx");

  it("TcDetailDrawer：右侧 Mantine Drawer 复用 dialog-layer（Esc/层级/滚动锁/DialogDepth）", () => {
    expect(drawer).toContain('from "@mantine/core"');
    expect(drawer).toContain("Drawer");
    expect(drawer).toContain('position="right"');
    expect(drawer).toContain("DETAIL_DRAWER_SIZE");
    expect(drawer).toContain("min(480px, calc(100vw - 1rem))");
    expect(drawer).toContain("useDialogLayer(dialogRef, onClose)");
    expect(drawer).toContain("layerZIndex(depth)");
    expect(drawer).toContain("DialogDepth");
    expect(drawer).toContain("closeOnEscape={false}");
    expect(drawer).toContain("lockScroll={depth === 1}");
    expect(drawer).toContain("trapFocus");
    expect(drawer).toContain("returnFocus");
    expect(drawer).toContain('overflowWrap: "anywhere"');
    expect(drawer).toContain('overflowY: "auto"');
    // 不手动解锁 body overflow（滚动锁归 Mantine/RemoveScroll，避免泄漏）。
    expect(drawer).not.toMatch(/body\.style\.overflow/);
  });

  it("LogRecordDetails：改用 TcDetailDrawer，保留 props/testids/复制/分组/children 契约", () => {
    expect(details).toContain('from "./TcDetailDrawer"');
    expect(details).not.toContain('from "./Modal"');
    expect(details).toContain("<TcDetailDrawer title={title} onClose={onClose}>");
    for (const token of [
      'data-testid={"detail-" + field.key}',
      'data-testid="log-missing-fields-toggle"',
      "COPY_KEYS",
      "groupLogDetails",
      "useFieldText",
      "children",
      'role="status"',
    ]) {
      expect(details).toContain(token);
    }
    for (const key of ["clickId", "ip", "userAgent", "inboundUrl", "secFetchDest", "secFetchSite"]) {
      expect(details).toContain(key);
    }
  });

  it("FilterDialog：两处 MultiSelect 都走 StackedMultiSelect（受控入栈，Esc 不丢草稿）", () => {
    expect(filter).toContain('from "./StackedMultiSelect"');
    expect((filter.match(/<StackedMultiSelect/g) ?? []).length).toBe(2);
    expect(filter).not.toMatch(/<MultiSelect[\s>]/);
    expect(filter).not.toMatch(/import\s*\{[^}]*\bMultiSelect\b/);
    expect(filter).not.toContain("popupZIndex");
    // 嵌套日期浮层仍保留（overlay-contract.spec.ts 的 Esc 焦点栈用例依赖它）。
    expect(filter).toContain("<DateRange");
  });

  it("StackedMultiSelect：受控 dropdownOpened + useEscapeLayer + popupZIndex token", () => {
    expect(multi).toContain("useEscapeLayer");
    expect(multi).toContain("dropdownOpened={open}");
    expect(multi).toContain("onDropdownOpen");
    expect(multi).toContain("onDropdownClose");
    expect(multi).toContain("popupZIndex(depth)");
    expect(multi).toContain("DialogDepth");
    expect(multi).not.toMatch(/zIndex:\s*\d+/);
  });

  it("StackedMultiSelect SSR：保留 aria-label 与 combobox 触发契约", () => {
    const html = render(
      createElement(
        StackedMultiSelect as never,
        {
          "aria-label": "Filter value 1",
          data: [{ value: "US", label: "US" }],
          value: ["US"],
          onChange: () => {},
        } as never,
      ),
    );
    expect(html).toContain('aria-label="Filter value 1"');
    expect(html).toContain('role="combobox"');
  });

  it("dialog-layer：dialog 层的 capture Escape 先让出给嵌套 Mantine 浮层，popup 层语义不变", () => {
    expect(dialogLayer).toContain("isNestedPopupTarget(event.target)");
    expect(dialogLayer).toContain("NESTED_POPUP_STOP_PROPAGATION");
    // 让出规则只用于 dialog 层；useEscapeLayer 仍须为栈顶 popup 自身消费 Escape
    // （DateRange/HelpTip 的浮层自身也带该标记，不能因此被跳过）。
    const escapeLayer = dialogLayer.slice(dialogLayer.indexOf("export function useEscapeLayer"));
    expect(escapeLayer).not.toContain("isNestedPopupTarget");
  });

  it("ColumnPicker 触发按钮使用基线 columns 图标（不再是 gear）", () => {
    expect(UI_1641_BASELINE_CONTRACT.columnPickerIcon).toBe("columns");
    expect(picker).toContain(`name="${UI_1641_BASELINE_CONTRACT.columnPickerIcon}"`);
    expect(picker).not.toContain('name="gear"');
    expect(picker).toContain("width={18}");
    expect(picker).toContain("height={18}");
  });

  it("PostbackModal Copy URL 使用 copy 图标（不再误用 columns）", () => {
    const tcCopyButton = read("../components/ui-blocks/TcCopyButton.tsx");
    expect(postback).toContain("postback.copyUrlAria");
    expect(postback).toContain("<TcCopyButton");
    expect(postback).not.toContain('name="columns"');
    expect(tcCopyButton).toContain('iconName = "copy"');
    expect(tcCopyButton).not.toContain('name="columns"');
  });
});

describe("#1185 OfferPoolDrawer：dialog-layer + StackedMultiSelect + 草稿关闭确认", () => {
  const source = read("../components/CampaignOfferPoolCard.tsx");
  const drawer = read("../components/TcDetailDrawer.tsx");

  it("TcDetailDrawer 导出可复用的 DrawerLayer（useDialogLayer + DialogDepth）", () => {
    expect(drawer).toContain("export function DrawerLayer");
    expect(drawer).toContain("useDialogLayer(dialogRef, onClose)");
    expect(drawer).toContain('data-testid="detail-drawer-body"');
  });

  it("Offer 池抽屉复用 DrawerLayer、关闭 Mantine Esc、使用 layerZIndex 与锁滚动", () => {
    expect(source).toContain('from "./TcDetailDrawer"');
    expect(source).toContain("DrawerLayer");
    expect(source).toContain("closeOnEscape={false}");
    expect(source).toContain("layerZIndex(depth)");
    expect(source).toContain("lockScroll={depth === 1}");
    expect(source).toContain("trapFocus");
    expect(source).toContain("returnFocus");
    expect(source).toContain("DialogDepth");
    // 保留既有 testid/几何（right / size="lg" / 保存按钮）。
    expect(source).toContain('data-testid="campaign-offer-pool-drawer"');
    expect(source).toContain('data-testid="save-offer-pool-btn"');
    expect(source).toContain('position="right"');
    expect(source).toContain('size="lg"');
  });

  it("MultiSelect 统一走 StackedMultiSelect（受控 dropdown 入栈，不再手写 popupZIndex）", () => {
    expect(source).toContain('from "./StackedMultiSelect"');
    expect(source).toContain("<StackedMultiSelect");
    expect(source).not.toMatch(/import\s*\{[^}]*\bMultiSelect\b[^}]*\}\s*from\s*"@mantine\/core"/);
    expect(source).not.toMatch(/<MultiSelect[\s>]/);
    expect(source).not.toContain("popupZIndex");
  });

  it("草稿（Offer 集合/主 Offer/顺序）变化时 Esc/关闭走 closeIntent + ConfirmDialog", () => {
    expect(source).toContain("closeIntent(");
    expect(source).toContain("ConfirmDialog");
    expect(source).toContain("poolSignature");
    expect(source).toContain("offerPool.discardTitle");
    expect(source).toContain("offerPool.discardMessage");
    expect(source).toContain("onClose={requestClose}");
  });

  it("安全错误：加载失败 EmptyOrErrorState + Retry；保存失败不回显上游原文，保留 400/409 可操作文案", () => {
    const pool = read("./campaign-offer-pool.ts");
    expect(source).toContain("EmptyOrErrorState");
    expect(source).toContain('testId="offer-pool-load-error"');
    expect(source).toContain("offerPool.loadFailedTitle");
    expect(source).toContain("offerPool.loadFailedDescription");
    expect(pool).toContain("ApiError");
    expect(pool).toContain("error.status === 409");
    expect(pool).toContain("error.status === 400");
    expect(pool).toContain("offerPool.saveConflict");
    expect(pool).toContain("offerPool.saveInvalid");
    expect(source).not.toContain("(error as Error).message");
    expect(source).not.toContain("error as Error");
  });
});

describe("#1185 ModularSettingsPanels / ModularTemplateForm：共享 Modal/DrawerLayer/StackedSelect", () => {
  const settings = read("../components/ModularSettingsPanels.tsx");
  const form = read("../components/ModularTemplateForm.tsx");
  const drawer = read("../components/ModularSettingsDrawer.tsx");

  it("SaveTemplateModal 使用共享 Modal（footer 常驻 + Esc 栈 + closeDisabled），不再裸 Mantine Modal", () => {
    expect(settings).toContain('from "./Modal"');
    expect(settings).toContain("<Modal");
    expect(settings).not.toMatch(/import\s*\{[^}]*\bModal\b[^}]*\}\s*from\s*"@mantine\/core"/);
    expect(settings).toContain("footer=");
    expect(settings).toContain("closeDisabled={form.saving}");
    expect(settings).toContain("useSaveTemplateForm");
    expect(settings).toContain('data-testid="save-template-submit"');
    expect(settings).toContain('data-testid="save-template-cancel"');
    expect(settings).toContain('data-testid="save-template-channel"');
  });

  it("SaveTemplateFields 的渠道 Select 走 StackedSelect（受控 dropdown 入栈 + 语义层级 token）", () => {
    expect(settings).toContain('from "./StackedSelect"');
    expect(settings).toContain("<StackedSelect");
    expect(settings).not.toMatch(/import\s*\{[^}]*\bSelect\b[^}]*\}\s*from\s*"@mantine\/core"/);
    expect(settings).not.toContain("useContext(DialogDepth)");
    expect(settings).not.toContain("popupZIndex");
  });

  it("SaveTemplateModal 保存失败使用安全文案，不回显上游错误原文", () => {
    expect(settings).toContain("landingModular.saveTemplateFailed");
    expect(settings).not.toContain("e.message");
    expect(settings).not.toContain("e instanceof Error ? e.message");
    expect(settings).not.toContain("Failed to save template");
  });

  it("模板设置抽屉复用 DrawerLayer + closeOnEscape={false} + layerZIndex，保留既有 testid", () => {
    expect(drawer).toContain('from "./TcDetailDrawer"');
    expect(drawer).toContain("DrawerLayer");
    expect(drawer).toContain("closeOnEscape={false}");
    expect(drawer).toContain("layerZIndex(depth)");
    expect(drawer).toContain("lockScroll={depth === 1}");
    for (const token of ['data-testid="modular-settings-drawer"', 'data-testid="modular-settings-drawer-body"']) {
      expect(drawer).toContain(token);
    }
    for (const token of [
      'data-testid="modular-template-form"',
      'data-testid="modular-settings-drawer-btn"',
      'data-testid="modular-advanced-drawer-btn"',
    ]) {
      expect(form).toContain(token);
    }
  });

  it("模板表单 Select 走 StackedSelect，皮肤选择用可视化色卡网格（不再手写 popupZIndex/裸 Select）", () => {
    expect(drawer).toContain('from "./StackedSelect"');
    expect((drawer.match(/<StackedSelect/g) ?? []).length).toBeGreaterThanOrEqual(1);
    expect(drawer).toContain("<ModularThemeSwatchGrid");
    expect(form).not.toContain("popupZIndex");
    expect(drawer).not.toContain("popupZIndex");
    expect(form).not.toMatch(/import\s*\{[^}]*\bSelect\b[^}]*\}\s*from\s*"@mantine\/core"/);
    expect(drawer).not.toMatch(/import\s*\{[^}]*\bSelect\b[^}]*\}\s*from\s*"@mantine\/core"/);
  });

  it("从抽屉内打开保存模板时嵌入抽屉 DialogDepth（避免同 z-index 兄弟碰撞）", () => {
    expect(form).toContain("useSaveModalState");
    expect(form).toContain("fromDrawer");
    expect(form).toContain("saveSlot");
    expect(form).toContain("saveModal=");
    expect(drawer).toContain("saveModal?: ReactNode");
    // 抽屉内嵌的 SaveTemplateModal 位于 DrawerLayer 的 DialogDepth 之下，故 Modal 深度 = 抽屉深度 + 1。
    const drawerLayer = drawer.slice(drawer.indexOf("<DrawerLayer"), drawer.indexOf("</DrawerLayer>"));
    expect(drawerLayer).toContain("saveModal");
  });
});

describe("#1185 首批安全错误：PostbackModal / CampaignMabDialog / SimulateTrafficModal", () => {
  it("PostbackModal：加载失败 EmptyOrErrorState + Retry；保存失败安全文案保留 400/409，不回显原文", () => {
    const source = read("../components/PostbackModal.tsx");
    expect(source).toContain("EmptyOrErrorState");
    expect(source).toContain('testId="postback-load-error"');
    expect(source).toContain("postback.loadFailedTitle");
    expect(source).toContain("postback.loadFailedDescription");
    expect(source).toContain("ApiError");
    expect(source).toContain("e.status === 409");
    expect(source).toContain("e.status === 400");
    expect(source).toContain("postback.saveConflict");
    expect(source).toContain("postback.saveInvalid");
    expect(source).toContain("postback.saveFailed");
    expect(source).not.toContain("(q.error as Error).message");
    expect(source).not.toContain("(e as Error).message");
    expect(source).not.toMatch(/postback\.loadFailed["']/);
  });

  it("CampaignMabDialog：预览失败 EmptyOrErrorState + Retry；应用失败通知安全文案，不回显 e.message", () => {
    const source = read("../components/CampaignMabDialog.tsx");
    expect(source).toContain("EmptyOrErrorState");
    expect(source).toContain('testId="mab-load-error"');
    expect(source).toContain("mab.loadFailedTitle");
    expect(source).toContain("mab.loadFailedDescription");
    expect(source).toContain("ApiError");
    expect(source).toContain("e.status === 409");
    expect(source).toContain("e.status === 400");
    expect(source).toContain("mab.applyConflict");
    expect(source).toContain("mab.applyInvalid");
    expect(source).toContain("mab.applyFailedMessage");
    expect(source).not.toContain("preview.error.message");
    expect(source).not.toContain("message: e.message");
    expect(source).toContain("preview.refetch()");
  });

  it("SimulateTrafficModal：本地校验保留可操作提示；上游错误安全文案，不回显 run.error.message", () => {
    const source = read("../components/SimulateTrafficModal.tsx");
    expect(source).toContain("SimulateInputError");
    expect(source).toContain("ApiError");
    expect(source).toContain("simulate.failed");
    expect(source).toContain("simulate.invalid");
    expect(source).toContain('data-testid="simulate-error"');
    expect(source).not.toContain("(run.error as Error).message");
  });
});
