/**
 * @module web/src/pages/entity-editor/CampaignInlineFlowModal
 * Inline "Create Flow" modal dialog rendered inside CampaignEditorSection.
 */
import type { Dispatch, RefObject, SetStateAction } from "react";
import { ActionIcon, Button, Checkbox, NativeSelect, Radio, TextInput, Textarea } from "@mantine/core";
import EntityModal from "../../components/EntityModal";
import FlowCreationRecovery from "../../components/FlowCreationRecovery";
import FlowFiltersEditor from "../../components/FlowFiltersEditor";
import FlowMonitoringDrafts, { type MonitoringDraft } from "../../components/FlowMonitoringDrafts";
import { Icon } from "../../components/icons";
import type { FlowSchemaMode } from "../../../../shared/flow-schema";
import { flowStatusLabel, type FlowCountState, type FlowFilterDraftCount } from "../../lib/flow-display";
import type { FlowPoolEntry } from "../../lib/flow-pools";
import { flowSchemaFormError } from "../../lib/flow-schema-form";
import type { useFlowCreation } from "../../lib/use-flow-creation";
import { EditorTabButton } from "./EditorSharedUi";
import { FlowSchemaFields } from "./FlowSchemaFields";
import type { FlowForm, FlowRowEntry } from "./types";

/**
 * Props for {@link CampaignInlineFlowModal}.
 */
export interface CampaignInlineFlowModalProps {
  campaignId: string;
  flowForm: FlowForm;
  setFlowForm: Dispatch<SetStateAction<FlowForm>>;
  flowTab: string;
  setFlowTab: (next: string) => void;
  newFlowType: { isDefault: boolean; showPosition: boolean; showFilters: boolean };
  newFlowMode: FlowSchemaMode;
  setNewFlowMode: (next: FlowSchemaMode) => void;
  newFlowRows: FlowRowEntry[];
  setNewFlowRows: (next: FlowRowEntry[]) => void;
  newLandingPool: FlowPoolEntry[];
  setNewLandingPool: (next: FlowPoolEntry[]) => void;
  newOfferPool: FlowPoolEntry[];
  setNewOfferPool: (next: FlowPoolEntry[]) => void;
  newFilterCount: FlowCountState;
  setNewFilterDraftCount: (next: FlowFilterDraftCount | undefined) => void;
  monitoringDrafts: MonitoringDraft[];
  setMonitoringDrafts: (next: MonitoringDraft[]) => void;
  validateMonitoring: boolean;
  newFlowRulesError: string;
  creation: ReturnType<typeof useFlowCreation>;
  flowCloseBlocked: boolean;
  inlineFlowLayer: { depth: number; zIndex: number };
  inlineFlowDialogRef: RefObject<HTMLDivElement | null>;
  onRequestClose: () => void;
  onCreateFlow: () => void;
}

function InlineFlowTypeRadio({
  flowForm,
  setFlowForm,
  isDefault,
}: {
  flowForm: FlowForm;
  setFlowForm: Dispatch<SetStateAction<FlowForm>>;
  isDefault: boolean;
}) {
  return (
    <fieldset className="space-y-2 text-sm">
      <legend>Flow type</legend>
      <div className="flex flex-wrap items-center gap-5">
        <Radio
          name="new-flow-type"
          label="Regular"
          checked={flowForm.is_default === 0}
          onChange={() => setFlowForm((s) => ({ ...s, is_default: 0 }))}
        />
        <Radio
          name="new-flow-type"
          label="Default"
          checked={flowForm.is_default === 1}
          onChange={() => setFlowForm((s) => ({ ...s, is_default: 1 }))}
        />
        <Radio
          name="new-flow-type"
          label="Forced"
          data-testid="new-flow-type-forced"
          checked={flowForm.is_default === 2}
          onChange={() => setFlowForm((s) => ({ ...s, is_default: 2 }))}
        />
      </div>
      <p className="text-xs text-[var(--tc-muted)]">
        {isDefault
          ? "Default is the fallback when no other Flow applies. Filters, Position and Weight are kept but do not affect fallback selection."
          : "Forced flows take priority by position before regular rotation."}
      </p>
    </fieldset>
  );
}

function InlineFlowMainTab({
  flowForm,
  setFlowForm,
  newFlowType,
}: {
  flowForm: FlowForm;
  setFlowForm: Dispatch<SetStateAction<FlowForm>>;
  newFlowType: { isDefault: boolean; showPosition: boolean };
}) {
  return (
    <>
      <label className="block space-y-2 text-sm">
        <span>Flow name</span>
        <TextInput
          aria-label="Flow name"
          autoFocus
          value={flowForm.name}
          onChange={(e) => {
            const value = e.currentTarget.value;
            setFlowForm((s) => ({ ...s, name: value }));
          }}
        />
      </label>
      <label className="block space-y-2 text-sm">
        <span>Status</span>
        <NativeSelect
          aria-label="Status"
          data={[
            { value: "active", label: flowStatusLabel("active") },
            { value: "inactive", label: flowStatusLabel("inactive") },
          ]}
          value={flowForm.state}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setFlowForm((current) => ({ ...current, state: value }));
          }}
        />
      </label>
      <InlineFlowTypeRadio flowForm={flowForm} setFlowForm={setFlowForm} isDefault={newFlowType.isDefault} />
      {newFlowType.showPosition && (
        <label className="block space-y-2 text-sm">
          <span>Position</span>
          <TextInput
            aria-label="Position"
            type="number"
            min={0}
            max={10000}
            step={1}
            value={flowForm.position}
            onChange={(e) => {
              const value = e.currentTarget.value;
              setFlowForm((s) => ({ ...s, position: Number(value) }));
            }}
          />
        </label>
      )}
      <Checkbox
        label="Collect clicks"
        aria-label="Collect clicks"
        checked={flowForm.collect_clicks === 1}
        onChange={(e) => {
          const value = e.currentTarget.checked;
          setFlowForm((s) => ({ ...s, collect_clicks: value ? 1 : 0 }));
        }}
      />
    </>
  );
}

function InlineFlowMonitoringTab({
  flowForm,
  setFlowForm,
  monitoringDrafts,
  setMonitoringDrafts,
  validateMonitoring,
}: Pick<
  CampaignInlineFlowModalProps,
  "flowForm" | "setFlowForm" | "monitoringDrafts" | "setMonitoringDrafts" | "validateMonitoring"
>) {
  return (
    <div className="space-y-4">
      <Checkbox
        label="Monitoring"
        aria-label="Monitoring"
        checked={flowForm.monitoring === 1}
        onChange={(e) => {
          const value = e.currentTarget.checked;
          setFlowForm((s) => ({ ...s, monitoring: value ? 1 : 0 }));
        }}
      />
      <FlowMonitoringDrafts tasks={monitoringDrafts} onChange={setMonitoringDrafts} validate={validateMonitoring} />
    </div>
  );
}

function InlineFlowModalBody(props: CampaignInlineFlowModalProps) {
  const {
    campaignId,
    flowForm,
    setFlowForm,
    flowTab,
    newFlowType,
    newFlowMode,
    setNewFlowMode,
    newFlowRows,
    setNewFlowRows,
    newLandingPool,
    setNewLandingPool,
    newOfferPool,
    setNewOfferPool,
    setNewFilterDraftCount,
    newFlowRulesError,
    creation,
  } = props;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
      <FlowCreationRecovery creation={creation} />
      {newFlowRulesError && (
        <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
          {newFlowRulesError}{" "}
          {newFlowType.isDefault &&
            "Temporarily select Regular to edit Filters or Position, then switch back to Default."}
        </p>
      )}
      <fieldset disabled={creation.isPending || creation.locked} className="min-w-0 space-y-5 border-0 p-0">
        {flowTab === "Main" && (
          <InlineFlowMainTab flowForm={flowForm} setFlowForm={setFlowForm} newFlowType={newFlowType} />
        )}
        {flowTab === "Schema" && (
          <FlowSchemaFields
            form={{ ...flowForm, campaign_id: campaignId }}
            mode={newFlowMode}
            onModeChange={setNewFlowMode}
            onChange={(patch) => setFlowForm((s) => ({ ...s, ...patch }))}
            rows={newFlowRows}
            onRowsChange={setNewFlowRows}
            landingPool={newLandingPool}
            offerPool={newOfferPool}
            onLandingPoolChange={setNewLandingPool}
            onOfferPoolChange={setNewOfferPool}
            landingCampaignId={campaignId}
          />
        )}
        <div hidden={!newFlowType.showFilters || flowTab !== "Filters"}>
          <FlowFiltersEditor
            value={flowForm.filters}
            active={newFlowType.showFilters && flowTab === "Filters"}
            onChange={(filters) => setFlowForm((s) => ({ ...s, filters }))}
            onCountChange={setNewFilterDraftCount}
          />
        </div>
        {flowTab === "Monitoring" && <InlineFlowMonitoringTab {...props} />}
        {flowTab === "Notes" && (
          <label className="block space-y-2 text-sm">
            <span>Notes</span>
            <Textarea
              aria-label="Notes"
              rows={5}
              value={flowForm.notes}
              onChange={(e) => {
                const value = e.currentTarget.value;
                setFlowForm((s) => ({ ...s, notes: value }));
              }}
            />
          </label>
        )}
      </fieldset>
    </div>
  );
}

function InlineFlowTabBar({
  flowTab,
  setFlowTab,
  showFilters,
  newFilterCount,
  monitoringCount,
}: {
  flowTab: string;
  setFlowTab: (next: string) => void;
  showFilters: boolean;
  newFilterCount: FlowCountState;
  monitoringCount: number;
}) {
  return (
    <div className="flex shrink-0 flex-wrap gap-x-4 border-b border-[var(--tc-border)] px-4 sm:px-6">
      {["Main", "Schema", "Filters", "Monitoring", "Notes"]
        .filter((tabItem) => tabItem !== "Filters" || showFilters)
        .map((tabItem) => (
          <EditorTabButton
            key={tabItem}
            label={tabItem}
            active={flowTab === tabItem}
            count={
              tabItem === "Filters"
                ? newFilterCount
                : tabItem === "Monitoring"
                  ? { status: "known", count: monitoringCount }
                  : undefined
            }
            onClick={() => setFlowTab(tabItem)}
          />
        ))}
    </div>
  );
}

function InlineFlowModalHeader({
  flowCloseBlocked,
  onRequestClose,
}: {
  flowCloseBlocked: boolean;
  onRequestClose: () => void;
}) {
  return (
    <header className="flex shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-4 sm:px-6 sm:pt-5">
      <h2 className="min-w-0 truncate text-[18px] font-medium">Create Flow</h2>
      <ActionIcon
        variant="default"
        size="input-sm"
        aria-label="Close"
        disabled={flowCloseBlocked}
        className="min-h-[44px] min-w-[44px] shrink-0 sm:min-h-0 sm:min-w-0"
        onClick={onRequestClose}
      >
        <Icon name="close" width={18} height={18} />
      </ActionIcon>
    </header>
  );
}

function resolveApplyBlockReason(
  flowName: string,
  newFlowRulesError: string,
  schemaError: string | null | undefined,
): string | null {
  if (!flowName.trim()) return "Enter a Flow name in Main before applying.";
  if (newFlowRulesError) return newFlowRulesError;
  if (schemaError) return schemaError;
  return null;
}

function InlineFlowModalFooter(p: {
  applyBlockReason: string | null;
  applyDisabled: boolean;
  creation: ReturnType<typeof useFlowCreation>;
  flowCloseBlocked: boolean;
  newFlowRulesError: string;
  onRequestClose: () => void;
  onCreateFlow: () => void;
}) {
  return (
    <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--tc-border)] px-6 py-4">
      <div className="min-w-0 flex-1">
        {!p.creation.isPending && !p.creation.locked && p.applyBlockReason && (
          <p role="status" data-testid="create-flow-block-reason" className="truncate text-xs text-[var(--tc-danger)]" title={p.applyBlockReason}>
            {p.applyBlockReason}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button type="button" variant="default" disabled={p.flowCloseBlocked} onClick={p.onRequestClose}>Cancel</Button>
        <Button variant="action-primary" type="button" disabled={p.applyDisabled} onClick={() => { if (!p.newFlowRulesError) p.onCreateFlow(); }}>
          {p.creation.isPending ? "Applying…" : "Apply"}
        </Button>
      </div>
    </footer>
  );
}

export function CampaignInlineFlowModal(props: CampaignInlineFlowModalProps) {
  const { campaignId, flowForm, flowTab, setFlowTab, newFlowType, newFlowMode, newLandingPool, newOfferPool, newFilterCount, monitoringDrafts, newFlowRulesError, creation, flowCloseBlocked, inlineFlowLayer, inlineFlowDialogRef, onRequestClose, onCreateFlow } = props;
  const schemaError = flowSchemaFormError(newFlowMode, { ...flowForm, campaign_id: campaignId }, window.location.href, { landingPool: newLandingPool, offerPool: newOfferPool });
  const applyBlockReason = resolveApplyBlockReason(flowForm.name, newFlowRulesError, schemaError);
  const applyDisabled = creation.isPending || creation.locked || Boolean(applyBlockReason);
  return (
    <EntityModal
      open
      onClose={onRequestClose}
      size={800}
      centered={false}
      yOffset="0.5rem"
      xOffset="0.5rem"
      transitionProps={{ duration: 0 }}
      zIndex={inlineFlowLayer.zIndex}
      dialogDepth={inlineFlowLayer.depth}
      dialogRef={inlineFlowDialogRef}
      ariaLabel="Create Flow"
      overlayTestId="create-flow-overlay"
    >
      <InlineFlowModalHeader flowCloseBlocked={flowCloseBlocked} onRequestClose={onRequestClose} />
      <InlineFlowTabBar flowTab={flowTab} setFlowTab={setFlowTab} showFilters={newFlowType.showFilters} newFilterCount={newFilterCount} monitoringCount={monitoringDrafts.length} />
      <InlineFlowModalBody {...props} />
      <InlineFlowModalFooter
        applyBlockReason={applyBlockReason}
        applyDisabled={applyDisabled}
        creation={creation}
        flowCloseBlocked={flowCloseBlocked}
        newFlowRulesError={newFlowRulesError}
        onRequestClose={onRequestClose}
        onCreateFlow={onCreateFlow}
      />
    </EntityModal>
  );
}
