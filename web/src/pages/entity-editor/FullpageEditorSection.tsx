/**
 * @module web/src/pages/entity-editor/FullpageEditorSection
 * Full-page multi-tab workspace editor section (used by Offers and Flows).
 */
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Button } from "@mantine/core";
import ConfirmDialog from "../../components/ConfirmDialog";
import FlowBotUaEditor from "../../components/FlowBotUaEditor";
import FlowCreationRecovery from "../../components/FlowCreationRecovery";
import FlowFiltersEditor from "../../components/FlowFiltersEditor";
import FlowMonitoringDrafts, { type MonitoringDraft } from "../../components/FlowMonitoringDrafts";
import FlowMonitoringPanel from "../../components/FlowMonitoringPanel";
import { Icon } from "../../components/icons";
import NetworkSyncPanel from "../../components/NetworkSyncPanel";
import OfferCapacityStatus from "../../components/OfferCapacityStatus";
import { useHelp } from "../../components/HelpPanel";
import type { EntityName } from "../../lib/entities";
import type { FlowCountState, FlowFilterDraftCount } from "../../lib/flow-display";
import type { useFlowMonitoringTasks } from "../../lib/flow-monitoring";
import { entityHelpTopic } from "../../lib/help";
import { safeErrorMessage } from "../../lib/safe-error";
import type { useFlowCreation } from "../../lib/use-flow-creation";
import { EditorTabButton, SingleLeaveBlocker } from "./EditorSharedUi";
import { entityClicksLogUrl } from "./constants";
import type { EditorConfirmState } from "./types";

/**
 * Props for {@link FullpageEditorSection}.
 */
export interface FullpageEditorSectionProps {
  name: EntityName;
  id: string | undefined;
  isNew: boolean;
  embedded?: boolean;
  singular: string;
  ui: { createTitle: string; editTitle: string; submitLabel: string; tabs?: string[] };
  formId: string;
  tab: string;
  changeTab: (next: string) => void;
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  qData: Record<string, unknown> | undefined;
  seenQData: unknown;
  qIsError: boolean;
  detailError: ReactNode;
  err: unknown;
  editorValidationError: string;
  defaultFlowRepairHint?: string;
  savePending: boolean;
  saveDisabled: boolean;
  removePending: boolean;
  offersBlocked: boolean;
  offersIdentity: string | undefined;
  flowType: { showFilters: boolean };
  savedFilterCount: FlowCountState;
  savedMonitoringCount: FlowCountState;
  tabKeys: string[];
  creation: ReturnType<typeof useFlowCreation>;
  monitoringDrafts: MonitoringDraft[];
  setMonitoringDrafts: (next: MonitoringDraft[]) => void;
  validateMonitoring: boolean;
  setFilterDraftCount: (next: FlowFilterDraftCount | undefined) => void;
  monitoringTasks: ReturnType<typeof useFlowMonitoringTasks>;
  monitoringFlowChanged: boolean;
  onMonitoringFlowChanged: () => void;
  onReloadFlow: () => Promise<void>;
  editorConfirm: EditorConfirmState | null;
  setEditorConfirm: (next: EditorConfirmState | null) => void;
  onClose: () => void;
  onNavigate: (to: string) => void;
  onSubmit: () => void;
  onDelete: () => void;
  renderFormBody: (keys: string[]) => ReactNode;
}

function FullpageEditorHeader(props: FullpageEditorSectionProps) {
  const help = useHelp();
  const { name, id, isNew, singular, ui, formId, savePending, saveDisabled, removePending, offersBlocked } = props;
  const logUrl = !isNew ? entityClicksLogUrl(name, id) : null;

  return (
    <header className="sticky top-[44px] z-10 -mx-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--tc-border)] bg-[var(--tc-bg)] px-4 pb-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <Button type="button" variant="default" onClick={props.onClose}>
          ← Back
        </Button>
        <h1 className="text-lg font-medium text-[var(--tc-text-strong)]">
          {isNew ? ui.createTitle : `${ui.editTitle} #${id}`}
        </h1>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {logUrl && (
          <Button type="button" variant="default" onClick={() => props.onNavigate(logUrl)}>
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
        {!isNew && (
          <Button
            type="button"
            variant="light"
            color="red"
            disabled={removePending || offersBlocked}
            title={offersBlocked ? "Offers are read-only for this account" : undefined}
            onClick={() =>
              props.setEditorConfirm({
                title: `Delete ${singular}`,
                message: `Delete this ${singular}?`,
                confirmLabel: "Delete",
                tone: "danger",
                onConfirm: props.onDelete,
              })
            }
          >
            Delete
          </Button>
        )}
        <Button type="button" variant="default" onClick={props.onClose}>
          Cancel
        </Button>
        <Button variant="action-primary" type="submit" form={formId} disabled={saveDisabled}>
          {savePending ? "Saving…" : isNew ? ui.submitLabel : "Save"}
        </Button>
      </div>
    </header>
  );
}

function FlowTabPanels({
  isNew,
  tab,
  form,
  setForm,
  showFilters,
  monitoringDrafts,
  setMonitoringDrafts,
  validateMonitoring,
  setFilterDraftCount,
}: {
  isNew: boolean;
  tab: string;
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  showFilters: boolean;
  monitoringDrafts: MonitoringDraft[];
  setMonitoringDrafts: (next: MonitoringDraft[]) => void;
  validateMonitoring: boolean;
  setFilterDraftCount: (next: FlowFilterDraftCount | undefined) => void;
}) {
  return (
    <>
      {isNew && tab === "Monitoring" && (
        <div className="mt-4">
          <FlowMonitoringDrafts tasks={monitoringDrafts} onChange={setMonitoringDrafts} validate={validateMonitoring} />
        </div>
      )}
      <div hidden={!showFilters || tab !== "Filters"} className="space-y-2">
        <span className="block text-sm text-[var(--tc-text)]">Filters</span>
        <FlowFiltersEditor
          value={String(form.filters ?? "")}
          active={showFilters && tab === "Filters"}
          onChange={(filters) => setForm((current) => ({ ...current, filters }))}
          onCountChange={setFilterDraftCount}
        />
      </div>
      <div hidden={!showFilters || tab !== "Filters"} className="mt-6 space-y-2">
        <span className="block text-sm text-[var(--tc-text)]">Custom Bot UA Patterns</span>
        <FlowBotUaEditor
          value={String(form.custom_bot_ua_patterns ?? "")}
          active={showFilters && tab === "Filters"}
          onChange={(custom_bot_ua_patterns) =>
            setForm((current) => ({ ...current, custom_bot_ua_patterns: custom_bot_ua_patterns ?? "" }))
          }
        />
      </div>
    </>
  );
}

function FullpageFormAlerts({
  name,
  id,
  isNew,
  tab,
  qData,
  err,
  editorValidationError,
  defaultFlowRepairHint,
  creation,
  offersIdentity,
}: FullpageEditorSectionProps) {
  return (
    <>
      {Boolean(err) && (
        <p role="alert" data-testid="entity-form-error" className="mb-3 text-sm text-[var(--tc-neg)]">
          {safeErrorMessage(err)}
        </p>
      )}
      {editorValidationError && (
        <p role="alert" data-testid="entity-validation-error" className="mb-3 text-sm text-[var(--tc-neg)]">
          {editorValidationError} {defaultFlowRepairHint}
        </p>
      )}
      {name === "flows" && isNew && <FlowCreationRecovery creation={creation} />}
      {name === "offers" && !isNew && tab === "Main" && (
        <OfferCapacityStatus
          offerId={id!}
          enabled={Number(qData?.conversion_cap_enabled) === 1}
          identity={offersIdentity!}
        />
      )}
      {name === "networks" && !isNew && id && <NetworkSyncPanel networkId={id} />}
    </>
  );
}

function FullpageFormBody(props: FullpageEditorSectionProps) {
  const { name, isNew, formId, tab, creation } = props;
  const visibleKeys = name === "flows" ? props.tabKeys.filter((key) => key !== "filters") : props.tabKeys;
  const disabled = props.offersBlocked || (name === "flows" && isNew && (creation.isPending || creation.locked));
  return (
    <form
      id={formId}
      data-testid="entity-form"
      className="rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-5 shadow-sm"
      noValidate={name === "flows" && isNew}
      onSubmit={(e) => {
        e.preventDefault();
        if (!props.saveDisabled) props.onSubmit();
      }}
    >
      <FullpageFormAlerts {...props} />
      <fieldset disabled={disabled} className="min-w-0 border-0 p-0">
        <div className={name === "flows" && tab === "Schema" ? "w-full" : "max-w-[960px]"}>
          {props.renderFormBody(visibleKeys)}
          {name === "flows" && (
            <FlowTabPanels
              isNew={isNew}
              tab={tab}
              form={props.form}
              setForm={props.setForm}
              showFilters={props.flowType.showFilters}
              monitoringDrafts={props.monitoringDrafts}
              setMonitoringDrafts={props.setMonitoringDrafts}
              validateMonitoring={props.validateMonitoring}
              setFilterDraftCount={props.setFilterDraftCount}
            />
          )}
        </div>
      </fieldset>
    </form>
  );
}

/**
 * Renders the full-page multi-tab workspace for entities such as Offers and Flows.
 */
export function FullpageEditorSection(props: FullpageEditorSectionProps) {
  const { name, id, isNew, embedded, ui, tab, changeTab, seenQData, qIsError, detailError, editorConfirm } = props;
  const detailBlocked = !isNew && (qIsError || seenQData === null);

  return (
    <>
      {!embedded && <SingleLeaveBlocker />}
      <section data-testid="fullpage-entity-editor" className="tc-page-enter space-y-4">
        <FullpageEditorHeader {...props} />
        {ui.tabs && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-[var(--tc-border)]">
            {ui.tabs
              .filter((t) => name !== "flows" || t !== "Filters" || props.flowType.showFilters)
              .map((t) => (
                <EditorTabButton
                  key={t}
                  label={t}
                  active={tab === t}
                  count={
                    name === "flows"
                      ? t === "Filters"
                        ? props.savedFilterCount
                        : t === "Monitoring"
                          ? props.savedMonitoringCount
                          : undefined
                      : undefined
                  }
                  onClick={() => changeTab(t)}
                />
              ))}
          </div>
        )}
        {!isNew && !qIsError && seenQData === null ? (
          <div className="space-y-3 py-6">
            <div className="tc-skeleton h-8 w-1/3 rounded" />
            <div className="tc-skeleton h-24 w-full rounded" />
          </div>
        ) : qIsError ? (
          detailError
        ) : (
          <FullpageFormBody {...props} />
        )}
        {name === "flows" && !isNew && !detailBlocked && (
          <div hidden={tab !== "Monitoring"} className="mt-4 max-w-[960px]">
            <FlowMonitoringPanel
              flowId={id!}
              active={tab === "Monitoring"}
              tasks={props.monitoringTasks}
              flowChanged={props.monitoringFlowChanged}
              onFlowChanged={props.onMonitoringFlowChanged}
              onReloadFlow={props.onReloadFlow}
            />
          </div>
        )}
      </section>
      {editorConfirm && (
        <ConfirmDialog
          open
          title={editorConfirm.title}
          message={editorConfirm.message}
          confirmLabel={editorConfirm.confirmLabel}
          tone={editorConfirm.tone}
          onConfirm={() => {
            const action = editorConfirm.onConfirm;
            props.setEditorConfirm(null);
            action();
          }}
          onCancel={() => props.setEditorConfirm(null)}
        />
      )}
    </>
  );
}
