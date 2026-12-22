/**
 * @module web/src/pages/entity-editor/CampaignEditorSection
 * Split-pane Campaign editor section (top bar, left tabbed form, right Flows panel, MAB, attach, and inline Flow overlay).
 */
import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import ConfirmDialog from "../../components/ConfirmDialog";
import FlowAttachDialog from "../../components/FlowAttachDialog";
import type { MonitoringDraft } from "../../components/FlowMonitoringDrafts";
import type { FlowSchemaMode } from "../../../../shared/flow-schema";
import type { CampaignFlowAssociationPatch } from "../../lib/flow-associations";
import type { FlowCountState, FlowFilterDraftCount } from "../../lib/flow-display";
import type { FlowPoolEntry } from "../../lib/flow-pools";
import type { parseRulesResult } from "../../lib/lists";
import { safeErrorMessage } from "../../lib/safe-error";
import type { useFlowCreation } from "../../lib/use-flow-creation";
import { CampaignEditorTopBar } from "./CampaignEditorTopBar";
import { CampaignFlowsPanel } from "./CampaignFlowsPanel";
import { CampaignFormPane } from "./CampaignFormPane";
import { CampaignInlineFlowModal } from "./CampaignInlineFlowModal";
import { SingleLeaveBlocker } from "./EditorSharedUi";
import { EMPTY_FLOW } from "./constants";
import type { EditorConfirmState, FlowForm, FlowRowEntry, FlowStatsRange } from "./types";

/**
 * Props for {@link CampaignEditorSection}.
 */
export interface CampaignEditorSectionProps {
  id: string | undefined;
  isNew: boolean;
  embedded?: boolean;
  singular: string;
  tabs?: string[];
  formId: string;
  tab: string;
  changeTab: (next: string) => void;
  tabKeys: string[];
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  qData: Record<string, unknown> | undefined;
  seenQData: unknown;
  qIsError: boolean;
  detailError: ReactNode;
  err: unknown;
  inboundError: string;
  selectorCatalogBlocked: boolean;
  listsInvalid: boolean;
  listsMalformed: boolean;
  blacklistSource: string;
  whitelistSource: string;
  blackListRepair: ReturnType<typeof parseRulesResult> | null;
  whiteListRepair: ReturnType<typeof parseRulesResult> | null;
  trackingMethod: "js" | "code";
  setTrackingMethod: (next: "js" | "code") => void;
  copied: boolean;
  setCopied: (next: boolean) => void;
  tracking: {
    isPending: boolean;
    error: unknown;
    data?: { url: string };
    mutate: () => void;
  };
  savePending: boolean;
  saveDisabled: boolean;
  saveSuccess?: boolean;
  removePending: boolean;
  offersBlocked: boolean;
  setMabOpen: (open: boolean) => void;
  flowOverlayId: string | null;
  openFlowEditor: (flowId: string) => void;
  renderFlowOverlay: (flowId: string) => ReactNode;
  campaignFlows: Array<Record<string, unknown>>;
  flowsLoading: boolean;
  flowsError: Error | null;
  refetchFlows: () => Promise<unknown>;
  flowStats: Map<string, { clicks: number; uniques: number; bots: number }>;
  refetchFlowStats: () => Promise<unknown>;
  favouriteFlowsOnly: boolean;
  setFavouriteFlowsOnly: (next: boolean) => void;
  statsRange: FlowStatsRange;
  setStatsRange: (next: FlowStatsRange) => void;
  progressionFlowId: string | null;
  setProgressionFlowId: Dispatch<SetStateAction<string | null>>;
  progressionRange: { since: string; until: string };
  setProgressionMoment: (next: number) => void;
  flowActionError: string;
  associationBusy: string | null;
  setAssociationBusy: (next: string | null) => void;
  associationReset: number;
  patchAssociation: (flowId: string, patch: CampaignFlowAssociationPatch) => void;
  clonePending: boolean;
  archivePending: boolean;
  onCloneFlow: (flow: Record<string, unknown>) => void;
  onDetachFlow: (flowId: string) => void;
  onArchiveFlow: (flowId: string) => void;
  flowOpen: boolean;
  setFlowOpen: (next: boolean) => void;
  attachOpen: boolean;
  setAttachOpen: (next: boolean) => void;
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
  setValidateMonitoring: (next: boolean) => void;
  newFlowRulesError: string;
  creation: ReturnType<typeof useFlowCreation>;
  restoreCreationDraft: (payload: NonNullable<ReturnType<typeof useFlowCreation>["recovery"]["payload"]>) => void;
  flowCloseBlocked: boolean;
  inlineFlowLayer: { depth: number; zIndex: number };
  inlineFlowDialogRef: RefObject<HTMLDivElement | null>;
  onRequestCloseInlineFlow: () => void;
  onCreateFlow: () => void;
  editorConfirm: EditorConfirmState | null;
  setEditorConfirm: (next: EditorConfirmState | null) => void;
  onClose: () => void;
  onNavigate: (to: string) => void;
  onSubmit: () => void;
  onRequestSave: () => void;
  onRequestSaveAndOpenFlow?: (mode: "create" | "attach") => void;
  onDelete: () => void;
  renderFormBody: (keys: string[]) => ReactNode;
}

/**
 * Renders the split-pane Campaign editor with left tabbed configuration and right Flows management.
 */
function CampaignEditorOverlays(props: CampaignEditorSectionProps) {
  const {
    id,
    form,
    flowOpen,
    attachOpen,
    setAttachOpen,
    refetchFlows,
    refetchFlowStats,
    flowOverlayId,
    renderFlowOverlay,
    editorConfirm,
    setEditorConfirm,
  } = props;
  return (
    <>
      {flowOpen && (
        <CampaignInlineFlowModal
          campaignId={String(id)}
          flowForm={props.flowForm}
          setFlowForm={props.setFlowForm}
          flowTab={props.flowTab}
          setFlowTab={props.setFlowTab}
          newFlowType={props.newFlowType}
          newFlowMode={props.newFlowMode}
          setNewFlowMode={props.setNewFlowMode}
          newFlowRows={props.newFlowRows}
          setNewFlowRows={props.setNewFlowRows}
          newLandingPool={props.newLandingPool}
          setNewLandingPool={props.setNewLandingPool}
          newOfferPool={props.newOfferPool}
          setNewOfferPool={props.setNewOfferPool}
          newFilterCount={props.newFilterCount}
          setNewFilterDraftCount={props.setNewFilterDraftCount}
          monitoringDrafts={props.monitoringDrafts}
          setMonitoringDrafts={props.setMonitoringDrafts}
          validateMonitoring={props.validateMonitoring}
          newFlowRulesError={props.newFlowRulesError}
          creation={props.creation}
          flowCloseBlocked={props.flowCloseBlocked}
          inlineFlowLayer={props.inlineFlowLayer}
          inlineFlowDialogRef={props.inlineFlowDialogRef}
          onRequestClose={props.onRequestCloseInlineFlow}
          onCreateFlow={props.onCreateFlow}
        />
      )}
      {attachOpen && (
        <FlowAttachDialog
          campaignId={String(id)}
          campaignName={String(form.name ?? "") || `Campaign #${String(id)}`}
          onClose={() => setAttachOpen(false)}
          onAttached={() => {
            void refetchFlows();
            void refetchFlowStats();
          }}
        />
      )}
      {flowOverlayId && renderFlowOverlay(flowOverlayId)}
      {editorConfirm && (
        <ConfirmDialog
          open
          title={editorConfirm.title}
          message={editorConfirm.message}
          confirmLabel={editorConfirm.confirmLabel}
          tone={editorConfirm.tone}
          onConfirm={() => {
            const action = editorConfirm.onConfirm;
            setEditorConfirm(null);
            action();
          }}
          onCancel={() => setEditorConfirm(null)}
        />
      )}
    </>
  );
}

function resetAndOpenCreateFlow(props: CampaignEditorSectionProps) {
  props.setFlowForm(EMPTY_FLOW);
  props.setNewFilterDraftCount(undefined);
  props.setNewFlowRows([]);
  props.setNewLandingPool([]);
  props.setNewOfferPool([]);
  props.setNewFlowMode("landings");
  props.setFlowTab("Main");
  props.setMonitoringDrafts([]);
  props.setValidateMonitoring(false);
  if (props.creation.recovery.payload) props.restoreCreationDraft(props.creation.recovery.payload);
  props.setFlowOpen(true);
}

export function CampaignEditorSection(props: CampaignEditorSectionProps) {
  const { embedded, singular, qIsError, err } = props;
  return (
    <>
      {!embedded && <SingleLeaveBlocker />}
      <section data-testid="campaign-editor">
        <h1 className="sr-only">{singular} 编辑器</h1>
        {Boolean(err) && !qIsError && (
          <p role="alert" data-testid="entity-form-error" className="mb-3 text-sm text-[var(--tc-neg)]">
            {safeErrorMessage(err)}
          </p>
        )}
        <CampaignEditorTopBar {...props} />
        <div className="flex min-h-[560px] flex-col lg:flex-row">
          <CampaignFormPane {...props} />
          <CampaignFlowsPanel
            id={props.id}
            isNew={props.isNew}
            savePending={props.savePending}
            campaignFlows={props.campaignFlows}
            flowsLoading={props.flowsLoading}
            flowsError={props.flowsError}
            refetchFlows={props.refetchFlows}
            refetchFlowStats={props.refetchFlowStats}
            flowStats={props.flowStats}
            favouriteFlowsOnly={props.favouriteFlowsOnly}
            setFavouriteFlowsOnly={props.setFavouriteFlowsOnly}
            statsRange={props.statsRange}
            setStatsRange={props.setStatsRange}
            progressionFlowId={props.progressionFlowId}
            setProgressionFlowId={props.setProgressionFlowId}
            progressionRange={props.progressionRange}
            setProgressionMoment={props.setProgressionMoment}
            flowActionError={props.flowActionError}
            associationBusy={props.associationBusy}
            setAssociationBusy={props.setAssociationBusy}
            associationReset={props.associationReset}
            patchAssociation={props.patchAssociation}
            clonePending={props.clonePending}
            archivePending={props.archivePending}
            onCloneFlow={props.onCloneFlow}
            onDetachFlow={props.onDetachFlow}
            onArchiveFlow={props.onArchiveFlow}
            onOpenCreateFlow={() =>
              props.isNew && props.onRequestSaveAndOpenFlow
                ? props.onRequestSaveAndOpenFlow("create")
                : resetAndOpenCreateFlow(props)
            }
            onOpenAttachFlow={() =>
              props.isNew && props.onRequestSaveAndOpenFlow
                ? props.onRequestSaveAndOpenFlow("attach")
                : props.setAttachOpen(true)
            }
            onOpenFlowEditor={props.openFlowEditor}
            setEditorConfirm={props.setEditorConfirm}
          />
        </div>
        <CampaignEditorOverlays {...props} />
      </section>
    </>
  );
}
