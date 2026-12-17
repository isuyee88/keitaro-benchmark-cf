/**
 * @module web/src/pages/entity-editor/LandingEditorSection
 * Full-page Landing editor section combining collapsible metadata with the 4-tab LandingEditorWorkspace.
 */
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Button } from "@mantine/core";
import { useHelp } from "../../components/HelpPanel";
import { Icon } from "../../components/icons";
import LandingEditorWorkspace, { type LandingWorkspaceTab } from "../../components/LandingEditorWorkspace";
import LandingSimulatorDrawer from "../../components/LandingSimulatorDrawer";
import type { EntityName } from "../../lib/entities";
import { entityHelpTopic } from "../../lib/help";
import {
  countRoutingRules,
  detectInitialLandingContentMode,
  type LandingContentMode,
} from "../../lib/puck-landing-adapter";
import { SingleLeaveBlocker } from "./EditorSharedUi";
import { ExternalLandingOfferLink, LandingZipPanel } from "./LandingHelpers";
import { entityClicksLogUrl } from "./constants";

/**
 * Props for {@link LandingEditorSection}.
 */
export interface LandingEditorSectionProps {
  name: EntityName;
  id: string | undefined;
  isNew: boolean;
  embedded?: boolean;
  ui: { createTitle: string; editTitle: string };
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  tabKeys: string[];
  seenQData: unknown;
  qIsError: boolean;
  detailError: ReactNode;
  err: unknown;
  editorValidationError: string;
  landingError: string;
  landingMetaCollapsed: boolean;
  setLandingMetaCollapsed: Dispatch<SetStateAction<boolean>>;
  landingTabOverride: LandingWorkspaceTab | null;
  setLandingTabOverride: (next: LandingWorkspaceTab | null) => void;
  landingRefs:
    Array<{ flow_id: number; flow_name: string; campaign_id: number | null; campaign_name: string | null }> | undefined;
  savePending: boolean;
  saveDisabled: boolean;
  onClose: () => void;
  onNavigate: (to: string) => void;
  onRequestSave: () => void;
  renderFormBody: (keys: string[]) => ReactNode;
}

function LandingEditorHeader({
  name,
  id,
  isNew,
  ui,
  landingError,
  setLandingMetaCollapsed,
  setLandingTabOverride,
  savePending,
  saveDisabled,
  onClose,
  onNavigate,
  onRequestSave,
}: Pick<
  LandingEditorSectionProps,
  | "name"
  | "id"
  | "isNew"
  | "ui"
  | "landingError"
  | "setLandingMetaCollapsed"
  | "setLandingTabOverride"
  | "savePending"
  | "saveDisabled"
  | "onClose"
  | "onNavigate"
  | "onRequestSave"
>) {
  const help = useHelp();
  const logUrl = !isNew ? entityClicksLogUrl(name, id) : null;
  return (
    <header className="sticky top-[44px] z-10 -mx-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tc-border)] bg-[var(--tc-bg)] px-4 pb-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <Button type="button" variant="default" onClick={onClose}>
          ← Back
        </Button>
        <h1 className="text-lg font-medium text-[var(--tc-text)]">
          {isNew ? ui.createTitle : `${ui.editTitle} #${id}`}
        </h1>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!isNew && id && <LandingSimulatorDrawer landingId={id} />}
        {logUrl && (
          <Button type="button" variant="default" onClick={() => onNavigate(logUrl)}>
            Log
          </Button>
        )}
        <a
          className="tc-link inline-flex items-center gap-1 text-sm"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            help.open(entityHelpTopic(name));
          }}
        >
          <Icon name="external" width={14} height={14} />
          Documentation
        </a>
        <Button type="button" variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="action-primary"
          type="button"
          disabled={saveDisabled}
          onClick={() => {
            const ruleErr = landingError && landingError.toLowerCase().includes("rule");
            setLandingMetaCollapsed(!ruleErr);
            if (ruleErr) setLandingTabOverride("rules");
            onRequestSave();
          }}
        >
          {savePending ? "Saving…" : isNew ? "Create" : "Save"}
        </Button>
      </div>
    </header>
  );
}

/**
 * Renders the Landing Page editor with collapsible configuration bar and 4-tab workspace.
 */
function LandingWorkspaceBody(props: LandingEditorSectionProps) {
  const {
    id,
    isNew,
    form,
    setForm,
    tabKeys,
    seenQData,
    qIsError,
    detailError,
    landingMetaCollapsed,
    setLandingMetaCollapsed,
    landingTabOverride,
    setLandingTabOverride,
    landingRefs,
    renderFormBody,
  } = props;
  if (!isNew && !qIsError && seenQData === null) return <p className="py-8 text-sm text-[var(--tc-muted)]">Loading…</p>;
  if (qIsError) return <>{detailError}</>;
  const initialMode: LandingContentMode = detectInitialLandingContentMode(
    String(form.modular_content_json ?? ""),
    String(form.html ?? ""),
  );
  const defaultTab: LandingWorkspaceTab =
    form.type !== "local" ? "rules" : initialMode === "zip" ? "template" : initialMode;
  const activeLandingTab = landingTabOverride ?? defaultTab;
  const routingRuleCount = countRoutingRules(String(form.routing_rules ?? ""));
  const metaTabKeys = tabKeys.filter((k) => k !== "html" && k !== "template_url");
  const templateTabKeys = tabKeys.filter((k) => k === "template_url");
  return (
    <LandingEditorWorkspace
      isNew={isNew}
      id={id}
      form={form}
      metaCollapsed={landingMetaCollapsed}
      onToggleMetaCollapsed={() => setLandingMetaCollapsed((v) => !v)}
      activeTab={activeLandingTab}
      onTabChange={setLandingTabOverride}
      routingRuleCount={routingRuleCount}
      metaFieldsNode={renderFormBody(metaTabKeys)}
      htmlFieldsNode={renderFormBody(["html"])}
      templateFieldsNode={renderFormBody(templateTabKeys)}
      zipPanelNode={!isNew && id ? <LandingZipPanel id={id} html={String(form.html ?? "")} /> : undefined}
      redirectOfferLinkNode={<ExternalLandingOfferLink />}
      linkedRefs={landingRefs}
      onFormPatch={(patch) => setForm((s) => ({ ...s, ...patch }))}
    />
  );
}

export function LandingEditorSection(props: LandingEditorSectionProps) {
  const { embedded, qIsError, err, editorValidationError } = props;
  return (
    <>
      {!embedded && <SingleLeaveBlocker />}
      <section data-testid="landing-page-editor" className="space-y-4">
        <LandingEditorHeader {...props} />
        {Boolean(err) && !qIsError && (
          <p role="alert" data-testid="entity-form-error" className="text-sm text-[var(--tc-neg)]">
            {(err as Error).message}
          </p>
        )}
        {editorValidationError && (
          <p role="alert" data-testid="entity-validation-error" className="text-sm text-[var(--tc-neg)]">
            {editorValidationError}
          </p>
        )}
        <LandingWorkspaceBody {...props} />
      </section>
    </>
  );
}
