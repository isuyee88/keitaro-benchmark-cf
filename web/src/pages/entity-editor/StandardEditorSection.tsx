/**
 * @module web/src/pages/entity-editor/StandardEditorSection
 * Standard full-page object editor (Sources, Networks, Domains, Groups) and legacy EntityModal fallback.
 */
import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import { Button, TextInput } from "@mantine/core";
import ConfirmDialog from "../../components/ConfirmDialog";
import EntityModal from "../../components/EntityModal";
import FlowCreationRecovery from "../../components/FlowCreationRecovery";
import OfferCapacityStatus from "../../components/OfferCapacityStatus";
import { DialogDepth } from "../../lib/dialog-layer";
import type { EntityName } from "../../lib/entities";
import type { FlowCountState } from "../../lib/flow-display";
import { safeErrorMessage } from "../../lib/safe-error";
import type { useFlowCreation } from "../../lib/use-flow-creation";
import { EditorFooter, EditorTabButton, SingleLeaveBlocker } from "./EditorSharedUi";
import { StandardEditorHeader } from "./StandardEditorHeader";
import { PAGE_EDITOR_ENTITIES } from "./constants";
import type { DomainBatchResult, DomainHostRow, EditorConfirmState } from "./types";

/**
 * Props for {@link StandardEditorSection}.
 */
export interface StandardEditorSectionProps {
  name: EntityName;
  id: string | undefined;
  isNew: boolean;
  embedded?: boolean;
  singular: string;
  ui: { createTitle: string; editTitle: string; submitLabel: string; tabs?: string[] };
  formId: string;
  tab: string;
  changeTab: (next: string) => void;
  tabKeys: string[];
  qData: Record<string, unknown> | undefined;
  seenQData: unknown;
  qIsError: boolean;
  detailError: ReactNode;
  err: unknown;
  selectorCatalogBlocked: boolean;
  flowRulesError: string;
  inboundError: string;
  landingError: string;
  schemaError: string;
  defaultFlowRepairHint?: string;
  batchResult: DomainBatchResult | null;
  moreHosts: DomainHostRow[];
  setMoreHosts: Dispatch<SetStateAction<DomainHostRow[]>>;
  flowType: { showFilters: boolean };
  savedFilterCount: FlowCountState;
  savedMonitoringCount: FlowCountState;
  creation: ReturnType<typeof useFlowCreation>;
  offersBlocked: boolean;
  offersIdentity: string | undefined;
  savePending: boolean;
  saveDisabled: boolean;
  removePending: boolean;
  entityModalLayer: { depth: number; zIndex: number };
  entityModalDialogRef: RefObject<HTMLDivElement | null>;
  entityModalCloseRef: RefObject<HTMLButtonElement | null>;
  editorConfirm: EditorConfirmState | null;
  setEditorConfirm: (next: EditorConfirmState | null) => void;
  onClose: () => void;
  onNavigate: (to: string) => void;
  onSubmit: () => void;
  onDelete: () => void;
  renderFormBody: (keys: string[]) => ReactNode;
}

function DomainAddMoreHosts({
  moreHosts,
  setMoreHosts,
}: {
  moreHosts: DomainHostRow[];
  setMoreHosts: Dispatch<SetStateAction<DomainHostRow[]>>;
}) {
  return (
    <div className="mt-4 space-y-2" data-testid="domain-add-more">
      {moreHosts.map((row, i) => (
        <div key={row.id} className="flex items-center gap-2">
          <TextInput
            aria-label={`Add more domain ${i + 2}`}
            style={{ flex: 1 }}
            placeholder="domain.com"
            value={row.value}
            onChange={(e) => {
              const value = e.currentTarget.value;
              setMoreHosts((s) => s.map((x) => (x.id === row.id ? { ...x, value } : x)));
            }}
          />
          <Button
            type="button"
            variant="default"
            aria-label={`Remove more domain ${i + 2}`}
            onClick={() => setMoreHosts((s) => s.filter((x) => x.id !== row.id))}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="default"
        aria-label="Add more"
        onClick={() => setMoreHosts((s) => [...s, { id: crypto.randomUUID(), value: "" }])}
      >
        Add more
      </Button>
    </div>
  );
}

function StandardEditorAlerts(props: StandardEditorSectionProps) {
  const {
    name,
    tab,
    err,
    selectorCatalogBlocked,
    flowRulesError,
    inboundError,
    landingError,
    schemaError,
    batchResult,
  } = props;
  const rulesError = flowRulesError || inboundError || landingError;

  return (
    <>
      {selectorCatalogBlocked && (
        <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
          A selector catalog is still loading or unavailable. Retry it before saving.
        </p>
      )}
      {Boolean(err) && (
        <p role="alert" data-testid="entity-form-error" className="mb-4 text-sm text-[var(--tc-neg)]">
          {safeErrorMessage(err)}
        </p>
      )}
      {rulesError && (
        <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
          {rulesError} {props.defaultFlowRepairHint}
        </p>
      )}
      {schemaError && tab !== "Schema" && (
        <p role="alert" className="mb-4 text-sm text-[var(--tc-neg)]">
          {schemaError} Open the Schema tab to review its targets.
        </p>
      )}
      {batchResult && name === "domains" && (
        <div className="mb-4 space-y-1" data-testid="domain-batch-result" role="status">
          {batchResult.created.length > 0 && (
            <p className="text-sm text-[var(--tc-pos)]">Created: {batchResult.created.join(", ")}</p>
          )}
          {batchResult.failed.map((f) => (
            <p key={f.hostname} role="alert" className="text-sm text-[var(--tc-neg)]">
              Failed: {f.hostname} — {f.reason}
            </p>
          ))}
        </div>
      )}
    </>
  );
}

function StandardEditorTabs({
  name,
  ui,
  tab,
  changeTab,
  flowType,
  savedFilterCount,
  savedMonitoringCount,
}: StandardEditorSectionProps) {
  if (!ui.tabs) return null;
  return (
    <div className="flex shrink-0 flex-wrap gap-x-4 border-b border-[var(--tc-border)] px-4 sm:px-6">
      {ui.tabs
        .filter((tItem) => name !== "flows" || tItem !== "Filters" || flowType.showFilters)
        .map((tItem) => {
          const count =
            name !== "flows"
              ? undefined
              : tItem === "Filters"
                ? savedFilterCount
                : tItem === "Monitoring"
                  ? savedMonitoringCount
                  : undefined;
          return (
            <EditorTabButton
              key={tItem}
              label={tItem}
              active={tab === tItem}
              count={count}
              onClick={() => changeTab(tItem)}
            />
          );
        })}
    </div>
  );
}

function StandardFormBanners(props: StandardEditorSectionProps) {
  const { name, id, isNew, tab, qData, offersIdentity, creation } = props;
  if (name === "offers" && !isNew && tab === "Main") {
    return (
      <OfferCapacityStatus
        offerId={id!}
        enabled={Number(qData?.conversion_cap_enabled) === 1}
        identity={offersIdentity!}
      />
    );
  }
  if (name === "flows" && isNew) return <FlowCreationRecovery creation={creation} />;
  return null;
}

function StandardFormContent(props: StandardEditorSectionProps) {
  const { name, isNew, tabKeys, offersBlocked, creation } = props;
  const visibleKeys = name === "flows" ? tabKeys.filter((key) => key !== "filters") : tabKeys;
  const fieldsetDisabled = offersBlocked || (name === "flows" && isNew && (creation.isPending || creation.locked));
  const pageLayout = PAGE_EDITOR_ENTITIES.has(name);
  return (
    <div className={pageLayout ? "p-5" : "min-h-0 overflow-y-auto px-6 py-5"}>
      <StandardEditorAlerts {...props} />
      <StandardFormBanners {...props} />
      <fieldset disabled={fieldsetDisabled} className="min-w-0 border-0 p-0">
        {props.renderFormBody(visibleKeys)}
        {name === "domains" && isNew && (
          <DomainAddMoreHosts moreHosts={props.moreHosts} setMoreHosts={props.setMoreHosts} />
        )}
      </fieldset>
      {name === "domains" && (
        <p className="mt-4 text-xs text-[var(--tc-muted)]">
          DNS and SSL status are managed by Cloudflare; this build does not expose per-zone DNS/SSL state.
        </p>
      )}
    </div>
  );
}

function StandardEditorForm(props: StandardEditorSectionProps & { footer: ReactNode }) {
  const { name, isNew, formId, saveDisabled, onSubmit, footer } = props;
  const pageLayout = PAGE_EDITOR_ENTITIES.has(name);
  return (
    <form
      id={formId}
      data-testid="entity-form"
      className={
        pageLayout
          ? "flex flex-col rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] shadow-sm"
          : "flex min-h-0 flex-1 flex-col overflow-hidden"
      }
      noValidate={name === "flows" && isNew}
      onSubmit={(e) => {
        e.preventDefault();
        if (!saveDisabled) onSubmit();
      }}
    >
      <StandardFormContent {...props} />
      {!pageLayout && footer}
    </form>
  );
}

function StandardEditorBody(props: StandardEditorSectionProps) {
  const { isNew, singular, ui, formId, seenQData, qIsError, detailError } = props;
  const renderFooter = (label: string) => (
    <EditorFooter
      label={label}
      isNew={isNew}
      singular={singular}
      formId={formId}
      savePending={props.savePending}
      saveDisabled={props.saveDisabled}
      removePending={props.removePending}
      offersBlocked={props.offersBlocked}
      onClose={props.onClose}
      onDelete={props.onDelete}
      onConfirm={props.setEditorConfirm}
    />
  );

  return (
    <>
      <StandardEditorHeader
        name={props.name}
        id={props.id}
        isNew={props.isNew}
        singular={props.singular}
        ui={props.ui}
        formId={props.formId}
        savePending={props.savePending}
        saveDisabled={props.saveDisabled}
        removePending={props.removePending}
        offersBlocked={props.offersBlocked}
        entityModalCloseRef={props.entityModalCloseRef}
        setEditorConfirm={props.setEditorConfirm}
        onClose={props.onClose}
        onNavigate={props.onNavigate}
        onDelete={props.onDelete}
      />
      <StandardEditorTabs {...props} />
      {!isNew && !qIsError && seenQData === null ? (
        <p className="px-6 py-8 text-sm text-[var(--tc-muted)]">Loading…</p>
      ) : qIsError ? (
        <>
          {detailError}
          {!PAGE_EDITOR_ENTITIES.has(props.name) && renderFooter("Save")}
        </>
      ) : (
        <StandardEditorForm {...props} footer={renderFooter(isNew ? ui.submitLabel : "Save")} />
      )}
    </>
  );
}

/**
 * Renders the standard full-page object editor or the legacy centered EntityModal fallback.
 */
export function StandardEditorSection(props: StandardEditorSectionProps) {
  const { name, id, isNew, embedded, singular, ui, entityModalLayer, entityModalDialogRef, editorConfirm } = props;
  const isPageEditor = PAGE_EDITOR_ENTITIES.has(name);

  return (
    <>
      {!embedded && <SingleLeaveBlocker />}
      <section>
        {!isPageEditor && <h1 className="sr-only">{singular} 编辑器</h1>}
        <DialogDepth value={entityModalLayer.depth}>
          {isPageEditor ? (
            <section className="tc-page-enter w-full space-y-4" data-testid="object-editor">
              <StandardEditorBody {...props} />
            </section>
          ) : (
            <EntityModal
              open
              onClose={props.onClose}
              size={840}
              centered
              transitionProps={{ transition: "pop", duration: 180 }}
              zIndex={entityModalLayer.zIndex}
              dialogDepth={entityModalLayer.depth}
              dialogRef={entityModalDialogRef}
              overlayTestId="entity-modal-backdrop"
              contentTestId="entity-modal"
              ariaLabel={isNew ? ui.createTitle : `${ui.editTitle} #${id}`}
            >
              <StandardEditorBody {...props} />
            </EntityModal>
          )}
        </DialogDepth>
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
      </section>
    </>
  );
}
