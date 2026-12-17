import { Suspense, lazy, type ReactNode } from "react";
import { Badge, Button, Tabs } from "@mantine/core";
import { Link } from "react-router";
import LandingRoutingPanel from "./LandingRoutingPanel";

const ModularTemplateForm = lazy(() => import("./ModularTemplateForm"));

export type LandingWorkspaceTab = "rich" | "html" | "template" | "rules";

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
  onToggleMetaCollapsed: () => void;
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
  const titleText = isNew ? "新建 Landing" : `Landing #${id ?? ""}`;
  const nameText = String(form.name ?? "").trim() || "未命名";
  const typeText = String(form.type ?? "local");
  const stateText = String(form.state ?? "active");
  const campaignId = String(form.campaign_id ?? "").trim();

  return (
    <div data-testid="landing-meta-header" className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        <Button type="button" size="xs" variant="subtle" data-testid="landing-meta-toggle-btn" onClick={onToggle}>
          {metaCollapsed ? "▾ 展开基础配置与规则" : "▴ 收起基础配置与规则"}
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
                Rules: {routingRuleCount}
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
  if (!isLocal) {
    return <p className="text-xs text-[var(--tc-muted)]">仅 Local 类型着陆页支持富媒体积木编辑。</p>;
  }
  return (
    <Suspense fallback={<p className="text-xs text-[var(--tc-muted)]">Loading modular editor…</p>}>
      <ModularTemplateForm
        templateUrl={String(form.template_url ?? "")}
        modularContentJson={String(form.modular_content_json ?? "")}
        onChangeTemplateUrl={(next: string) => onFormPatch({ template_url: next })}
        onChangeModularContentJson={(next: string) => onFormPatch({ modular_content_json: next })}
      />
    </Suspense>
  );
}

interface LandingWorkspaceTabsProps {
  isNew: boolean;
  id?: string;
  form: Record<string, unknown>;
  activeTab: LandingWorkspaceTab;
  onTabChange: (tab: LandingWorkspaceTab) => void;
  routingRuleCount: number;
  htmlFieldsNode: ReactNode;
  templateFieldsNode: ReactNode;
  zipPanelNode?: ReactNode;
  onFormPatch: (patch: Record<string, string | number>) => void;
}

function LandingWorkspaceTabs({
  isNew,
  id,
  form,
  activeTab,
  onTabChange,
  routingRuleCount,
  htmlFieldsNode,
  templateFieldsNode,
  zipPanelNode,
  onFormPatch,
}: LandingWorkspaceTabsProps) {
  const isLocal = String(form.type ?? "local") === "local";
  return (
    <Tabs
      value={activeTab}
      onChange={(v) => onTabChange((v as LandingWorkspaceTab) || "rich")}
      keepMounted={false}
      data-testid="landing-workspace-tabs"
    >
      <Tabs.List grow className="mb-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2">
        <Tabs.Tab value="rich" disabled={!isLocal} data-testid="landing-tab-rich">
          富媒体 (Puck)
        </Tabs.Tab>
        <Tabs.Tab value="html" disabled={!isLocal} data-testid="landing-tab-html">
          HTML 源码
        </Tabs.Tab>
        <Tabs.Tab value="template" disabled={!isLocal} data-testid="landing-tab-template">
          模板 / 压缩包
        </Tabs.Tab>
        <Tabs.Tab value="rules" data-testid="landing-tab-rules">
          规则与分流{routingRuleCount > 0 ? ` (${routingRuleCount})` : ""}
        </Tabs.Tab>
      </Tabs.List>

      <Tabs.Panel value="rich">
        <LandingRichTabPanel isLocal={isLocal} form={form} onFormPatch={onFormPatch} />
      </Tabs.Panel>

      <Tabs.Panel value="html">
        <div
          data-testid="landing-html-mode-panel"
          className="w-full rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4"
        >
          {htmlFieldsNode}
        </div>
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
            <p className="text-xs text-[var(--tc-muted)]">请先创建并保存着陆页，随后即可上传 .zip 压缩包。</p>
          )}
        </div>
      </Tabs.Panel>

      <Tabs.Panel value="rules">
        <div
          data-testid="landing-rules-panel"
          className="w-full rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4"
        >
          <LandingRoutingPanel
            value={String(form.routing_rules ?? "")}
            onChange={(next) => onFormPatch({ routing_rules: next ?? "" })}
          />
        </div>
      </Tabs.Panel>
    </Tabs>
  );
}

function LandingTopSettingsBody({
  isNew,
  metaFieldsNode,
  linkedRefs,
  routingRuleCount,
  routingRules,
  onFormPatch,
}: {
  isNew: boolean;
  metaFieldsNode: ReactNode;
  linkedRefs?: LandingFlowRefItem[];
  routingRuleCount: number;
  routingRules: string;
  onFormPatch: (patch: Record<string, string | number>) => void;
}) {
  return (
    <div className="border-t border-[var(--tc-border)] p-4">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="min-w-0">
          <div className="grid gap-3 md:grid-cols-2">{metaFieldsNode}</div>
          {!isNew && linkedRefs && linkedRefs.length > 0 && (
            <div className="mt-4 border-t border-[var(--tc-border)] pt-3" data-testid="landing-linked-flows">
              <div className="mb-1.5 text-xs font-medium text-[var(--tc-muted)]">
                关联的 Campaigns / Flows ({linkedRefs.length})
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
            规则与分流{routingRuleCount > 0 ? ` (${routingRuleCount})` : ""}
          </h3>
          <LandingRoutingPanel value={routingRules} onChange={(next) => onFormPatch({ routing_rules: next ?? "" })} />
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
  onToggleMetaCollapsed,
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
          onToggle={onToggleMetaCollapsed}
        />
        {!metaCollapsed && (
          <LandingTopSettingsBody
            isNew={isNew}
            metaFieldsNode={metaFieldsNode}
            linkedRefs={linkedRefs}
            routingRuleCount={routingRuleCount}
            routingRules={String(form.routing_rules ?? "")}
            onFormPatch={onFormPatch}
          />
        )}
      </div>

      {isRedirect && redirectOfferLinkNode}

      {!metaCollapsed && activeTab === "rich" && isLocal ? (
        <div className="flex items-center justify-between rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] px-4 py-2.5">
          <span className="text-xs text-[var(--tc-muted)]">
            顶部「基础配置与规则」已展开，已自动收起富媒体画布以保留完整视口空间。
          </span>
          <Button
            type="button"
            size="xs"
            variant="default"
            onClick={onToggleMetaCollapsed}
            data-testid="landing-workspace-expand-btn"
          >
            ▾ 收起配置并展开富媒体 (Puck)
          </Button>
        </div>
      ) : (
        <LandingWorkspaceTabs
          isNew={isNew}
          id={id}
          form={form}
          activeTab={activeTab}
          onTabChange={onTabChange}
          routingRuleCount={routingRuleCount}
          htmlFieldsNode={htmlFieldsNode}
          templateFieldsNode={templateFieldsNode}
          zipPanelNode={zipPanelNode}
          onFormPatch={onFormPatch}
        />
      )}
    </div>
  );
}
