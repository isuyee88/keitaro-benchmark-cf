// #1669 guards: the top settings collapse must never unmount the content tabs, routing rules live
// only in the 2-column top panel, and entering Rich (Puck) collapses the top settings panel.
import { createElement, Fragment, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import LandingEditorWorkspace, {
  landingTabCollapsesSettings,
  type LandingWorkspaceTab,
} from "../components/LandingEditorWorkspace";
import i18n from "./i18n";
import enUS from "../locales/en-US.json";
import zhCN from "../locales/zh-CN.json";
import { DialogDepth } from "./dialog-layer";

vi.mock("../components/ModularTemplateForm", () => ({ default: () => null }));

async function useZh(): Promise<void> {
  i18n.addResourceBundle("zh-CN", "translation", zhCN, true, true);
  await i18n.changeLanguage("zh-CN");
}

function render(node: ReturnType<typeof createElement>): string {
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

type WorkspaceProps = ComponentProps<typeof LandingEditorWorkspace>;

function workspaceProps(overrides: Partial<WorkspaceProps> = {}): WorkspaceProps {
  return {
    isNew: true,
    id: undefined,
    form: { type: "local", name: "", state: "active" },
    metaCollapsed: false,
    onMetaCollapsedChange: () => {},
    activeTab: "rich" as LandingWorkspaceTab,
    onTabChange: () => {},
    routingRuleCount: 0,
    metaFieldsNode: createElement("div", { "data-testid": "landing-meta-fields" }),
    htmlFieldsNode: createElement("div", { "data-testid": "landing-html-fields" }),
    templateFieldsNode: createElement("div", { "data-testid": "landing-template-fields" }),
    onFormPatch: () => {},
    ...overrides,
  };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en-US");
});

describe("#1669 LandingEditorWorkspace progressive disclosure", () => {
  it("keeps content tabs mounted while the top settings panel is expanded and Rich is active", () => {
    const html = render(createElement(LandingEditorWorkspace, workspaceProps()));
    expect(html).toContain('data-testid="landing-top-settings-card"');
    expect(html).toContain('data-testid="landing-meta-fields"');
    expect(html).toContain('data-testid="landing-workspace-tabs"');
    expect(html).toContain('data-testid="landing-tab-rich"');
    expect(html).toContain('data-testid="landing-tab-html"');
    expect(html).toContain('data-testid="landing-tab-template"');
    // The old in-place "open Rich instead of tabs" button must not replace the tab bar.
    expect(html).not.toContain('data-testid="landing-workspace-expand-btn"');
    expect(html).not.toContain("landing-workspace-expand-btn");
    // Top settings and Puck remain mutually exclusive: the rich panel shows a hint until entered.
    expect(html).toContain('data-testid="landing-rich-collapsed-hint"');
  });

  it("renders routing rules only in the top settings panel, not as a second rules tab", () => {
    const html = render(createElement(LandingEditorWorkspace, workspaceProps({ routingRuleCount: 2 })));
    expect(html).not.toContain('data-testid="landing-tab-rules"');
    expect(html).not.toContain('data-testid="landing-rules-panel"');
    expect(html).toContain('data-testid="landing-top-settings-card"');
    expect(html).toContain("Routing rules (2)");

    // Collapsed summary keeps the rule-count badge while the content tabs stay available.
    const collapsed = render(
      createElement(LandingEditorWorkspace, workspaceProps({ metaCollapsed: true, routingRuleCount: 2 })),
    );
    expect(collapsed).toContain("Rules: 2");
    expect(collapsed).toContain('data-testid="landing-workspace-tabs"');
    // Expanded Puck canvas replaces the mutual-exclusion hint.
    expect(collapsed).not.toContain('data-testid="landing-rich-collapsed-hint"');
  });

  it("only Local landings own the content tabs; non-Local types keep the top config panel", () => {
    const html = render(
      createElement(
        LandingEditorWorkspace,
        workspaceProps({ form: { type: "redirect", name: "External", state: "active" } }),
      ),
    );
    expect(html).toContain('data-testid="landing-top-settings-card"');
    expect(html).not.toContain('data-testid="landing-workspace-tabs"');
  });

  it("collapses the top panel only when entering Rich (Puck)", () => {
    expect(landingTabCollapsesSettings("rich")).toBe(true);
    expect(landingTabCollapsesSettings("html")).toBe(false);
    expect(landingTabCollapsesSettings("template")).toBe(false);
  });

  it("ships bilingual copy for the workspace chrome in both locale bundles", async () => {
    const en = enUS as Record<string, string>;
    const zh = zhCN as Record<string, string>;
    const keys = [
      "landingWorkspace.expandSettings",
      "landingWorkspace.collapseSettings",
      "landingWorkspace.rulesBadge",
      "landingWorkspace.rulesHeading",
      "landingWorkspace.tabRich",
      "landingWorkspace.tabHtml",
      "landingWorkspace.tabTemplate",
      "landingWorkspace.richLocalOnly",
      "landingWorkspace.richLoading",
      "landingWorkspace.richCollapsedHint",
      "landingWorkspace.richEnter",
      "landingWorkspace.zipRequiresSave",
    ];
    for (const key of keys) {
      expect(en[key], `en ${key}`).toBeTruthy();
      expect(zh[key], `zh ${key}`).toBeTruthy();
      expect(zh[key], `zh ${key} translated`).not.toBe(en[key]);
    }

    const enMarkup = render(createElement(LandingEditorWorkspace, workspaceProps()));
    expect(enMarkup).toContain("Collapse basic settings &amp; rules");
    expect(enMarkup).toContain("HTML source");

    await useZh();
    const zhMarkup = render(createElement(LandingEditorWorkspace, workspaceProps()));
    expect(zhMarkup).toContain("收起基础配置与规则");
    expect(zhMarkup).toContain("HTML 源码");
    expect(zhMarkup).toContain("规则与分流");
  });
});
