/**
 * @module web/src/pages/entity-editor/useFlowCreationLifecycle
 * Hook managing standalone/inline Flow creation, draft recovery hydration, and inline Flow discard confirmation.
 */
import { useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import type { MonitoringDraft } from "../../components/FlowMonitoringDrafts";
import type { FlowSchemaMode } from "../../../../shared/flow-schema";
import { entityConfig, rowToForm, type EntityConfig, type EntityName } from "../../lib/entities";
import { refreshEntityCache } from "../../lib/entity-cache";
import type { FlowFilterDraftCount } from "../../lib/flow-display";
import { parseFlowPool, type FlowPoolEntry } from "../../lib/flow-pools";
import { flowSchemaFormMode } from "../../lib/flow-schema-form";
import { monitoringTaskFormError, taskToForm } from "../../lib/monitoring-task-form";
import { useFlowCreation } from "../../lib/use-flow-creation";
import { EMPTY_FLOW, parseFlowRows } from "./constants";
import type { EditorConfirmState, FlowForm, FlowRowEntry } from "./types";

function safePool(raw: unknown, key: "landing_id" | "offer_id"): FlowPoolEntry[] {
  try {
    return parseFlowPool(raw, key);
  } catch {
    return [];
  }
}

/**
 * Options for {@link useFlowCreationLifecycle}.
 */
export interface UseFlowCreationLifecycleOptions {
  name: EntityName;
  config: EntityConfig;
  id: string | undefined;
  isNew: boolean;
  navigate: (to: string) => void;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  formRef: MutableRefObject<Record<string, string | number>>;
  markCleanSnapshot: (value: string) => void;
  submittedFormSnapshot: MutableRefObject<string>;
  changeTab: (next: string) => void;
  setEditorConfirm: (next: EditorConfirmState | null) => void;
  flowState: {
    monitoringDrafts: MonitoringDraft[];
    setMonitoringDrafts: (next: MonitoringDraft[]) => void;
    setValidateMonitoring: (next: boolean) => void;
    setSchemaRows: (next: FlowRowEntry[]) => void;
    setLandingPool: (next: FlowPoolEntry[]) => void;
    setOfferPool: (next: FlowPoolEntry[]) => void;
    setSchemaMode: (next: FlowSchemaMode | null) => void;
    setPendingRecoveryBaseline: (next: { form: string; payload: string } | null) => void;
    recoveryBaselineRef: MutableRefObject<{ form: string; payload: string } | null>;
    submittedPayloadSnapshot: MutableRefObject<string>;
    markPayloadClean: (payload?: string) => void;
  };
  campaignFlowState: {
    inlineFlowDirty: boolean;
    setFlowOpen: (next: boolean) => void;
    setFlowForm: Dispatch<SetStateAction<FlowForm>>;
    setNewFilterDraftCount: (next: FlowFilterDraftCount | undefined) => void;
    setNewFlowRows: (next: FlowRowEntry[]) => void;
    setNewLandingPool: (next: FlowPoolEntry[]) => void;
    setNewOfferPool: (next: FlowPoolEntry[]) => void;
    setNewFlowMode: (next: FlowSchemaMode) => void;
    setFlowTab: (next: string) => void;
  };
}

/**
 * Coordinates Flow creation submission, recovery draft restoration, and inline modal close guards.
 */
function applyRecoveredDraft(
  payload: NonNullable<ReturnType<typeof useFlowCreation>["recovery"]["payload"]>,
  opts: UseFlowCreationLifecycleOptions,
) {
  const { name, config, setForm, flowState, campaignFlowState } = opts;
  const tasks = Array.isArray(payload.monitoring_tasks) ? payload.monitoring_tasks : [];
  const drafts = tasks.map((task) => ({ key: crypto.randomUUID(), form: taskToForm(task) }));
  const safeRows = Array.isArray(payload.rows) ? parseFlowRows(payload.rows) : [];
  flowState.setMonitoringDrafts(drafts);
  if (name === "campaigns") {
    campaignFlowState.setFlowForm({
      ...EMPTY_FLOW,
      ...rowToForm(entityConfig("flows"), payload),
      landing_offer_mode: String(payload.landing_offer_mode ?? EMPTY_FLOW.landing_offer_mode),
      is_default: Number(payload.is_default ?? EMPTY_FLOW.is_default),
      position: Number(payload.position ?? EMPTY_FLOW.position),
      collect_clicks: Number(payload.collect_clicks ?? EMPTY_FLOW.collect_clicks),
      monitoring: Number(payload.monitoring ?? EMPTY_FLOW.monitoring),
    } as FlowForm);
    campaignFlowState.setNewFlowRows(safeRows);
    campaignFlowState.setNewLandingPool(safePool(payload.landing_pool, "landing_id"));
    campaignFlowState.setNewOfferPool(safePool(payload.offer_pool, "offer_id"));
    campaignFlowState.setNewFlowMode(flowSchemaFormMode(payload, safeRows) ?? "landings");
    return;
  }
  const derivedForm = {
    ...rowToForm(config, payload),
    landing_offer_mode: String(payload.landing_offer_mode ?? "paired"),
  };
  const derivedLandingPool = safePool(payload.landing_pool, "landing_id");
  const derivedOfferPool = safePool(payload.offer_pool, "offer_id");
  const derivedMode = flowSchemaFormMode(payload, safeRows);
  setForm(derivedForm);
  flowState.setSchemaRows(safeRows);
  flowState.setLandingPool(derivedLandingPool);
  flowState.setOfferPool(derivedOfferPool);
  flowState.setSchemaMode(derivedMode);
  flowState.setPendingRecoveryBaseline({
    form: JSON.stringify(derivedForm),
    payload: JSON.stringify({
      schemaRows: safeRows,
      schemaMode: derivedMode,
      landingPool: derivedLandingPool,
      offerPool: derivedOfferPool,
      monitoringDrafts: drafts.map((draft) => draft.form),
    }),
  });
}

export function useFlowCreationLifecycle(opts: UseFlowCreationLifecycleOptions) {
  const {
    name,
    config,
    id,
    isNew,
    navigate,
    formRef,
    markCleanSnapshot,
    submittedFormSnapshot,
    changeTab,
    setEditorConfirm,
    flowState,
    campaignFlowState,
  } = opts;
  const { t } = useTranslation();
  const qc = useQueryClient();

  const resetInlineFlow = () => {
    campaignFlowState.setFlowOpen(false);
    campaignFlowState.setFlowForm(EMPTY_FLOW);
    campaignFlowState.setNewFilterDraftCount(undefined);
    campaignFlowState.setNewFlowRows([]);
    campaignFlowState.setNewLandingPool([]);
    campaignFlowState.setNewOfferPool([]);
    campaignFlowState.setNewFlowMode("landings");
    campaignFlowState.setFlowTab("Main");
    flowState.setMonitoringDrafts([]);
    flowState.setValidateMonitoring(false);
  };

  const creation = useFlowCreation(
    name === "flows" && isNew ? "standalone" : name === "campaigns" && !isNew ? `inline:${id}` : null,
    () => {
      if (name === "flows") {
        const currentForm = JSON.stringify(formRef.current);
        const derived = flowState.recoveryBaselineRef.current;
        if (derived !== null && derived.form === currentForm) {
          markCleanSnapshot(derived.form);
          flowState.markPayloadClean(derived.payload);
        } else if (submittedFormSnapshot.current !== "" && submittedFormSnapshot.current === currentForm) {
          markCleanSnapshot(submittedFormSnapshot.current);
          flowState.markPayloadClean();
        }
      }
      void refreshEntityCache(qc, "flows");
      if (name === "campaigns") resetInlineFlow();
      else navigate(config.path);
    },
  );

  const restoreCreationDraft = (payload: NonNullable<typeof creation.recovery.payload>) =>
    applyRecoveredDraft(payload, opts);
  const [seenRecovery, setSeenRecovery] = useState<unknown>(null);
  const recoverySignature = creation.recovery.payload
    ? `${String(creation.recovery.payload.create_request_id ?? "")}|${JSON.stringify(creation.recovery.payload)}`
    : null;
  if (creation.recovery.payload && seenRecovery !== recoverySignature) {
    setSeenRecovery(recoverySignature);
    restoreCreationDraft(creation.recovery.payload);
  }

  const flowCloseBlocked = creation.isPending || creation.locked;
  const requestCloseInlineFlow = () => {
    if (flowCloseBlocked) return;
    if (!campaignFlowState.inlineFlowDirty) return resetInlineFlow();
    setEditorConfirm({
      title: t("editor.createFlow.discardTitle"),
      message: t("editor.createFlow.discardMessage"),
      confirmLabel: t("editor.createFlow.discardConfirm"),
      tone: "danger",
      onConfirm: () => resetInlineFlow(),
    });
  };
  const validateTaskDrafts = () => {
    flowState.setValidateMonitoring(true);
    if (!flowState.monitoringDrafts.some((draft) => monitoringTaskFormError(draft.form))) return true;
    if (name === "campaigns") campaignFlowState.setFlowTab("Monitoring");
    else changeTab("Monitoring");
    return false;
  };

  return { creation, flowCloseBlocked, requestCloseInlineFlow, restoreCreationDraft, validateTaskDrafts };
}
