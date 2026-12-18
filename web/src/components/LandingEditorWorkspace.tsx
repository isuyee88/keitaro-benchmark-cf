import { Suspense, lazy, type ReactNode } from "react";
import { Badge, Button, Tabs } from "@mantine/core";
import { Link } from "react-router";
import {
  isRichMutexActive,
  transitionFocusRichMedia,
  transitionSelectContentTab,
  transitionTopPanel,
  type LandingContentTab,
} from "../lib/landing-workspace-layout";
import LandingRoutingPanel from "./LandingRoutingPanel";

const ModularTemplateForm = lazy(() => import("./ModularTemplateForm"));

export type LandingWorkspaceTab = LandingContentTab;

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
  onSetMetaCollapsed: (collapsed: boolean) => void;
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

function LandingTopSummaryBar({
  isNew,
  id,
  form,
  metaCollapsed,
  routingRuleCount,
  onToggle,
  onDoneCollapse,
}: {
  isNew: boolean;
  id?: string;
  form: Record<string, unknown>;
  metaCollapsed: boolean;
  routingRuleCount: number;
  onToggle: () => void;
  onDoneCollapse: () => void;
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
          {metaCollapsed ? "▾ 展开基础设置与规则" : "▴ 收起基础设置与规则"}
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
            <Button
              type="button"
              size="compact-xs"
              variant="light"
              data-testid="landing-rules-quick-btn"
              onClick={onToggle}
            >
              规则与分流{routingRuleCount > 0 ? ` (${routingRuleCount})` : ""}
            </Button>
          </>
        )}
      </div>
      {!metaCollapsed && (
        <Button type="button" size="xs" variant="light" data-testid="landing-top-done-btn" onClick={onDoneCollapse}>
          完成并收起
        </Button>
      )}
    </div>
  );
}

function LandingLinkedRefs({ isNew, linkedRefs }: { isNew: boolean; linkedRefs?: LandingFlowRefItem[] }) {
  if (isNew || !linkedRefs || linkedRefs.length === 0) return null;
  return (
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
  );
}

function LandingRichTabPanel({
  isLocal,
  richCollapsed,
  form,
  onExpandRich,
  onFormPatch,
}: {
  isLocal: boolean;
  richCollapsed: boolean;
  form: Record<string, unknown>;
  onExpandRich: () => void;
  onFormPatch: (patch: Record<string, string | number>) => void;
}) {
  if (!isLocal) {
    return <p className="text-xs text-[var(--tc-muted)]">仅 Local 类型着陆页支持富媒体积木编辑。</p>;
  }
  if (richCollapsed) {
    return (
      <div
        data-testid="landing-rich-collapsed-bar"
        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] px-4 py-3"
      >
        <div className="flex items-center gap-2 text-sm text-[var(--tc-muted)]">
          <span className="font-medium text-[var(--tc-text)]">富媒体积木编辑区 (Puck) 已自动收起</span>
          <span className="text-xs">展开时将自动收起上方基础设置与规则，防止画布挤压变形</span>
        </div>
        <Button type="button" size="xs" variant="light" data-testid="landing-rich-expand-btn" onClick={onExpandRich}>
          ▾ 展开富媒体编辑区
        </Button>
      </div>
    );
  }
  return (
    <div onPointerDownCapture={onExpandRich}>
      <Suspense fallback={<p className="text-xs text-[var(--tc-muted)]">Loading modular editor…</p>}>
        <ModularTemplateForm
          templateUrl={String(form.template_url ?? "")}
          modularContentJson={String(form.modular_content_json ?? "")}
          onChangeTemplateUrl={(next: string) => onFormPatch({ template_url: next })}
          onChangeModularContentJson={(next: string) => onFormPatch({ modular_content_json: next })}
        />
      </Suspense>
    </div>
  );
}

interface LandingContentTabsProps {
  isNew: boolean;
  id?: string;
  form: Record<string, unknown>;
  isLocal: boolean;
  richCollapsed: boolean;
  activeTab: LandingWorkspaceTab;
  htmlFieldsNode: ReactNode;
  templateFieldsNode: ReactNode;
  zipPanelNode?: ReactNode;
  onTabChange: (tab: LandingWorkspaceTab) => void;
  onFocusRich: () => void;
  onFormPatch: (patch: Record<string, string | number>) => void;
}

function LandingContentTabs({
  isNew,
  id,
  form,
  isLocal,
  richCollapsed,
  activeTab,
  htmlFieldsNode,
  templateFieldsNode,
  zipPanelNode,
  onTabChange,
  onFocusRich,
  onFormPatch,
}: LandingContentTabsProps) {
  return (
    <Tabs
      value={activeTab}
      onChange={(v) => onTabChange((v as LandingWorkspaceTab) || "rich")}
      keepMounted={false}
      data-testid="landing-workspace-tabs"
    >
      <Tabs.List grow className="mb-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2">
        <Tabs.Tab value="rich" data-testid="landing-tab-rich" onClick={onFocusRich}>
          富媒体 (Puck)
        </Tabs.Tab>
        <Tabs.Tab value="html" data-testid="landing-tab-html">
          HTML 源码
        </Tabs.Tab>
        <Tabs.Tab value="template" data-testid="landing-tab-template">
          模板 / 压缩包
        </Tabs.Tab>
      </Tabs.List>

      <Tabs.Panel value="rich">
        <LandingRichTabPanel
          isLocal={isLocal}
          richCollapsed={richCollapsed}
          form={form}
          onExpandRich={onFocusRich}
          onFormPatch={onFormPatch}
        />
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
    </Tabs>
  );
}

export default function LandingEditorWorkspace(props: LandingEditorWorkspaceProps) {
  const { isNew, id, form, metaCollapsed, onSetMetaCollapsed, activeTab, onTabChange, routingRuleCount } = props;
  const isLocal = String(form.type ?? "local") === "local";
  const isRedirect = String(form.type ?? "") === "redirect";
  const richCollapsed = isRichMutexActive(activeTab, isLocal) && !metaCollapsed;

  const setTopCollapsed = (collapsed: boolean) =>
    onSetMetaCollapsed(
      transitionTopPanel({ topCollapsed: metaCollapsed, richCollapsed }, collapsed, activeTab, isLocal).topCollapsed,
    );
  const handleFocusRich = () => {
    if (!metaCollapsed) onSetMetaCollapsed(transitionFocusRichMedia().topCollapsed);
  };
  const handleTabChange = (nextTab: LandingWorkspaceTab) => {
    onSetMetaCollapsed(
      transitionSelectContentTab({ topCollapsed: metaCollapsed, richCollapsed }, nextTab, isLocal).topCollapsed,
    );
    onTabChange(nextTab);
  };

  return (
    <div className="space-y-4">
      <div
        data-testid="landing-top-settings-card"
        className="w-full rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)]"
      >
        <LandingTopSummaryBar
          isNew={isNew}
          id={id}
          form={form}
          metaCollapsed={metaCollapsed}
          routingRuleCount={routingRuleCount}
          onToggle={() => setTopCollapsed(!metaCollapsed)}
          onDoneCollapse={() => setTopCollapsed(true)}
        />
        {!metaCollapsed && (
          <div className="grid gap-4 border-t border-[var(--tc-border)] p-4 lg:grid-cols-2">
            <div data-testid="landing-meta-pane" className="min-w-0">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--tc-muted)]">基础设置</div>
              <div className="grid gap-3 md:grid-cols-2">{props.metaFieldsNode}</div>
              <LandingLinkedRefs isNew={isNew} linkedRefs={props.linkedRefs} />
            </div>
            <div
              data-testid="landing-rules-panel"
              className="min-w-0 border-t border-[var(--tc-border)] pt-4 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0"
            >
              <LandingRoutingPanel
                value={String(form.routing_rules ?? "")}
                onChange={(next) => props.onFormPatch({ routing_rules: next ?? "" })}
              />
            </div>
          </div>
        )}
      </div>

      {isRedirect && props.redirectOfferLinkNode}

      {isLocal && (
        <LandingContentTabs
          isNew={isNew}
          id={id}
          form={form}
          isLocal={isLocal}
          richCollapsed={richCollapsed}
          activeTab={activeTab}
          htmlFieldsNode={props.htmlFieldsNode}
          templateFieldsNode={props.templateFieldsNode}
          zipPanelNode={props.zipPanelNode}
          onTabChange={handleTabChange}
          onFocusRich={handleFocusRich}
          onFormPatch={props.onFormPatch}
        />
      )}
    </div>
  );
}
