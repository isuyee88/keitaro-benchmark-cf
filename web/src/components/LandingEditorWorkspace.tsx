import { Suspense, lazy, type ReactNode } from "react";
import { Badge, Button, Tabs } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import LandingHmacGatePanel from "./LandingHmacGatePanel";
import LandingRoutingPanel from "./LandingRoutingPanel";

const ModularTemplateForm = lazy(() => import("./ModularTemplateForm"));

export type LandingWorkspaceTab = "rich" | "html" | "template";

/** Rich (Puck) needs the full viewport, so entering it collapses the top settings panel. */
export function landingTabCollapsesSettings(tab: LandingWorkspaceTab): boolean {
  return tab === "rich";
}

export interface LandingFlowRefItem {
  flow_id: string | number;
  flow_name: string;
  campaign_id?: string | number | null;
  campaign_name?: string | null;
}

interface LandingEditorWorkspaceProps {
  isNew: boolean;
  id?: string;
  form: Record<string, unknown>;
  metaCollapsed: boolean;
  onMetaCollapsedChange: (collapsed: boolean) => void;
  activeTab: LandingWorkspaceTab;
  onTabChange: (tab: LandingWorkspaceTab) => void;
  routingRuleCount: number;
  metaFieldsNode: ReactNode;
  htmlFieldsNode: ReactNode;
  templateFieldsNode: ReactNode;
  zipPanelNode?: ReactNode;
  redirectOfferLinkNode?: ReactNode;
  linkedRefs?: LandingFlowRefItem[];
  onFormPatch: (patch: Record<string, string | number>) => void;
}

function LandingMetaSummaryBar({
  isNew,
  id,
  form,
  metaCollapsed,
  routingRuleCount,
  onToggle,
}: {
  isNew: boolean;
  id?: string;
  form: Record<string, unknown>;
  metaCollapsed: boolean;
  routingRuleCount: number;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const titleText = isNew ? t("landingWorkspace.newLanding", "新建 Landing") : `Landing #${id ?? ""}`;
  const nameText = String(form.name ?? "").trim() || t("landingWorkspace.unnamed", "未命名");
  const typeText = String(form.type ?? "local");
  const stateText = String(form.state ?? "active");
  const campaignId = String(form.campaign_id ?? "").trim();

  return (
    <div data-testid="landing-meta-header" className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        <Button type="button" size="xs" variant="subtle" data-testid="landing-meta-toggle-btn" onClick={onToggle}>
          {metaCollapsed
            ? t("landingWorkspace.expandSettings", "▾ 展开基础配置与规则")
            : t("landingWorkspace.collapseSettings", "▴ 收起基础配置与规则")}
        </Button>
        <span className="font-medium text-[var(--tc-text)]">{titleText}</span>
        {metaCollapsed && (
          <>
            <span className="text-[var(--tc-muted)]">·</span>
            <span className="truncate font-medium text-[var(--tc-text)]">{nameText}</span>
            {campaignId && (
              <>
                <span className="text-[var(--tc-muted)]">·</span>
                <span className="text-xs text-[var(--tc-muted)]">Camp #{campaignId}</span>
              </>
            )}
            <Badge size="xs" variant="light">
              {typeText}
            </Badge>
            <Badge size="xs" variant="light" color={stateText === "active" ? "teal" : "gray"}>
              {stateText === "active" ? "Active" : stateText}
            </Badge>
            {routingRuleCount > 0 && (
              <Badge size="xs" variant="light" color="blue">
                {t("landingWorkspace.rulesBadge", "Rules: {{count}}", { count: routingRuleCount })}
              </Badge>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function LandingRichTabPanel({
  isLocal,
  form,
  onFormPatch,
}: {
  isLocal: boolean;
  form: Record<string, unknown>;
  onFormPatch: (patch: Record<string, string | number>) => void;
}) {
  const { t } = useTranslation();
  if (!isLocal) {
    return (
      <p className="text-xs text-[var(--tc-muted)]">
        {t("landingWorkspace.richLocalOnly", "仅 Local 类型着陆页支持富媒体积木编辑。")}
      </p>
    );
  }
  return (
    <Suspense
      fallback={
        <p className="text-xs text-[var(--tc-muted)]">{t("landingWorkspace.richLoading", "Loading modular editor…")}</p>
      }
    >
      <ModularTemplateForm
        templateUrl={String(form.template_url ?? "")}
        modularContentJson={String(form.modular_content_json ?? "")}
        onChangeTemplateUrl={(next: string) => onFormPatch({ template_url: next })}
        onChangeModularContentJson={(next: string) => onFormPatch({ modular_content_json: next })}
      />
    </Suspense>
  );
}

/** Shown inside the Rich panel while the top settings expand, keeping the tab bar interactive. */
const STARTER_LANDING_HTML = [
  "<!doctype html>",
  '<html lang="en">',
  "<head>",
  '  <meta charset="utf-8" />',
  '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
  "  <title>Landing Page</title>",
  "</head>",
  "<body>",
  "  <main>",
  "    <h1>Landing Page</h1>",
  '    <a href="{offer}">Continue</a>',
  "  </main>",
  "</body>",
  "</html>",
].join("\n");

function LandingHtmlTabPanel({
  htmlValue,
  htmlFieldsNode,
  onInsertStarter,
}: {
  htmlValue: string;
  htmlFieldsNode: ReactNode;
  onInsertStarter: () => void;
}) {
  const { t } = useTranslation();
  const hasHtml = htmlValue.trim().length > 0;
  return (
    <div
      data-testid="landing-html-mode-panel"
      className="w-full space-y-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tc-border)] pb-2 text-xs text-[var(--tc-muted)]">
        <span>
          {hasHtml
            ? t("landingWorkspace.htmlStats", "HTML 源码已加载（{{chars}} 字符）", { chars: htmlValue.length })
            : t("landingWorkspace.htmlEmptyHint", "当前 HTML 源码为空；可直接粘贴源码，或点击右侧插入基础响应式骨架。")}
        </span>
        {!hasHtml && (
          <Button
            type="button"
            size="compact-xs"
            variant="default"
            data-testid="landing-html-insert-starter"
            onClick={onInsertStarter}
          >
            {t("landingWorkspace.insertStarterHtml", "插入基础 HTML 骨架")}
          </Button>
        )}
      </div>
      {htmlFieldsNode}
    </div>
  );
}

function LandingRichCollapsedHint({ onActivateRich }: { onActivateRich: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="landing-rich-collapsed-hint"
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-[var(--tc-border)] bg-[var(--tc-surface)] px-4 py-3 text-xs text-[var(--tc-muted)]"
    >
      <span>
        {t(
          "landingWorkspace.richCollapsedHint",
          "顶部「基础配置与规则」已展开，富媒体画布已收起以保留完整视口空间；点击「富媒体 (Puck)」即可收起顶部并进入画布编辑。",
        )}
      </span>
      <Button type="button" size="xs" variant="default" onClick={onActivateRich} data-testid="landing-rich-enter-btn">
        {t("landingWorkspace.richEnter", "▾ 收起配置并进入富媒体 (Puck)")}
      </Button>
    </div>
  );
}

interface LandingWorkspaceTabsProps {
  isNew: boolean;
  id?: string;
  form: Record<string, unknown>;
  metaCollapsed: boolean;
  activeTab: LandingWorkspaceTab;
  onTabChange: (tab: LandingWorkspaceTab) => void;
  onActivateRich: () => void;
  htmlFieldsNode: ReactNode;
  templateFieldsNode: ReactNode;
  zipPanelNode?: ReactNode;
  onFormPatch: (patch: Record<string, string | number>) => void;
}

function LandingWorkspaceTabs({
  isNew,
  id,
  form,
  metaCollapsed,
  activeTab,
  onTabChange,
  onActivateRich,
  htmlFieldsNode,
  templateFieldsNode,
  zipPanelNode,
  onFormPatch,
}: LandingWorkspaceTabsProps) {
  const { t } = useTranslation();
  const isLocal = String(form.type ?? "local") === "local";
  return (
    <Tabs
      value={activeTab}
      onChange={(v) => onTabChange((v as LandingWorkspaceTab) || "rich")}
      keepMounted={false}
      data-testid="landing-workspace-tabs"
    >
      <Tabs.List grow className="mb-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2">
        <Tabs.Tab value="rich" disabled={!isLocal} data-testid="landing-tab-rich" onClick={onActivateRich}>
          {t("landingWorkspace.tabRich", "富媒体 (Puck)")}
        </Tabs.Tab>
        <Tabs.Tab value="html" disabled={!isLocal} data-testid="landing-tab-html">
          {t("landingWorkspace.tabHtml", "HTML 源码")}
        </Tabs.Tab>
        <Tabs.Tab value="template" disabled={!isLocal} data-testid="landing-tab-template">
          {t("landingWorkspace.tabTemplate", "模板 / 压缩包")}
        </Tabs.Tab>
      </Tabs.List>

      <Tabs.Panel value="rich">
        {metaCollapsed ? (
          <LandingRichTabPanel isLocal={isLocal} form={form} onFormPatch={onFormPatch} />
        ) : (
          // Top settings and the Puck canvas are mutually exclusive: keep the tab bar available,
          // but collapse the heavy canvas until the user enters Rich (or collapses the top panel).
          <LandingRichCollapsedHint onActivateRich={onActivateRich} />
        )}
      </Tabs.Panel>

      <Tabs.Panel value="html">
        <LandingHtmlTabPanel
          htmlValue={String(form.html ?? "")}
          htmlFieldsNode={htmlFieldsNode}
          onInsertStarter={() => onFormPatch({ html: STARTER_LANDING_HTML })}
        />
      </Tabs.Panel>

      <Tabs.Panel value="template">
        <div
          data-testid="landing-zip-mode-panel"
          className="w-full space-y-4 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4"
        >
          <div className="grid gap-3 md:grid-cols-2">{templateFieldsNode}</div>
          {!isNew && id ? (
            zipPanelNode
          ) : (
            <p className="text-xs text-[var(--tc-muted)]">
              {t("landingWorkspace.zipRequiresSave", "请先创建并保存着陆页，随后即可上传 .zip 压缩包。")}
            </p>
          )}
        </div>
      </Tabs.Panel>
    </Tabs>
  );
}

function LandingTopSettingsBody({
  isNew,
  form,
  metaFieldsNode,
  linkedRefs,
  routingRuleCount,
  routingRules,
  onFormPatch,
}: Pick<
  LandingEditorWorkspaceProps,
  "isNew" | "form" | "metaFieldsNode" | "linkedRefs" | "routingRuleCount" | "onFormPatch"
> & { routingRules: string }) {
  const { t } = useTranslation();
  return (
    <div className="border-t border-[var(--tc-border)] p-4">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="min-w-0">
          <div className="grid gap-3 md:grid-cols-2">{metaFieldsNode}</div>
          {!isNew && linkedRefs && linkedRefs.length > 0 && (
            <div className="mt-4 border-t border-[var(--tc-border)] pt-3" data-testid="landing-linked-flows">
              <div className="mb-1.5 text-xs font-medium text-[var(--tc-muted)]">
                {t("landingWorkspace.linkedRefs", "关联的 Campaigns / Flows ({{count}})", {
                  count: linkedRefs.length,
                })}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {linkedRefs.map((ref) => (
                  <Link
                    key={`${ref.flow_id}-${ref.campaign_id ?? "none"}`}
                    to={ref.campaign_id ? `/campaigns/${ref.campaign_id}` : `/flows/${ref.flow_id}`}
                    className="rounded border border-[var(--tc-border)] bg-[var(--tc-bg)] px-2 py-0.5 text-xs text-[var(--tc-link)] hover:bg-[var(--tc-active)]"
                  >
                    {ref.campaign_id ? `Camp #${ref.campaign_id} ${ref.campaign_name ?? ""} → ` : ""}
                    Flow #{ref.flow_id} {ref.flow_name}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="min-w-0 border-t border-[var(--tc-border)] pt-4 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--tc-muted)]">
            {t("landingWorkspace.rulesHeading", "规则与分流")}
            {routingRuleCount > 0 ? ` (${routingRuleCount})` : ""}
          </h3>
          <LandingRoutingPanel value={routingRules} onChange={(next) => onFormPatch({ routing_rules: next ?? "" })} />
          <LandingHmacGatePanel form={form} onFormPatch={onFormPatch} />
        </div>
      </div>
    </div>
  );
}

export default function LandingEditorWorkspace({
  isNew,
  id,
  form,
  metaCollapsed,
  onMetaCollapsedChange,
  activeTab,
  onTabChange,
  routingRuleCount,
  metaFieldsNode,
  htmlFieldsNode,
  templateFieldsNode,
  zipPanelNode,
  redirectOfferLinkNode,
  linkedRefs,
  onFormPatch,
}: LandingEditorWorkspaceProps) {
  const isLocal = String(form.type ?? "local") === "local";
  const isRedirect = String(form.type ?? "") === "redirect";
  // HTML/template tabs stay lightweight and keep the panel as-is; the tab bar itself is never
  // unmounted by the collapse state so tab switching is always available.
  const activateRich = () => onMetaCollapsedChange(true);
  const handleTabChange = (tab: LandingWorkspaceTab) => {
    if (landingTabCollapsesSettings(tab)) activateRich();
    onTabChange(tab);
  };

  return (
    <div className="space-y-4">
      <div
        data-testid="landing-top-settings-card"
        className="w-full rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)]"
      >
        <LandingMetaSummaryBar
          isNew={isNew}
          id={id}
          form={form}
          metaCollapsed={metaCollapsed}
          routingRuleCount={routingRuleCount}
          onToggle={() => onMetaCollapsedChange(!metaCollapsed)}
        />
        {!metaCollapsed && (
          <LandingTopSettingsBody
            isNew={isNew}
            form={form}
            metaFieldsNode={metaFieldsNode}
            linkedRefs={linkedRefs}
            routingRuleCount={routingRuleCount}
            routingRules={String(form.routing_rules ?? "")}
            onFormPatch={onFormPatch}
          />
        )}
      </div>

      {isRedirect && redirectOfferLinkNode}

      {/* Routing rules now live in the 2-column top settings panel, so only Local landings need
          the content-editor tab bar; non-Local types have no rich/html/template content to edit. */}
      {isLocal && (
        <LandingWorkspaceTabs
          isNew={isNew}
          id={id}
          form={form}
          metaCollapsed={metaCollapsed}
          activeTab={activeTab}
          onTabChange={handleTabChange}
          onActivateRich={activateRich}
          htmlFieldsNode={htmlFieldsNode}
          templateFieldsNode={templateFieldsNode}
          zipPanelNode={zipPanelNode}
          onFormPatch={onFormPatch}
        />
      )}
    </div>
  );
}
