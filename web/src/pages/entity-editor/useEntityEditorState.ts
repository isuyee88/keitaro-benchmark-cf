/**
 * @module web/src/pages/entity-editor/useEntityEditorState
 * Master orchestration hook for EntityEditor: queries, form hydration, dirty leave-guard, and validation.
 */
import { useId } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { ApiError } from "../../lib/api";
import { DialogDepth } from "../../lib/dialog-layer";
import { entityConfig, rowToForm } from "../../lib/entities";
import { ENTITY_UI } from "../../lib/entity-ui";
import { fetchSettings } from "../../lib/settings";
import { settingsRetryOptions } from "../../lib/settings-retry";
import { useEntityEditor } from "../../lib/useEntityEditor";
import { TAB_FIELDS } from "./constants";
import { computeEditorValidation, hydrateFlowDetailState } from "./editorValidation";
import type { EntityEditorProps } from "./types";
import { useCampaignFlowsState } from "./useCampaignFlowsState";
import {
  useEditorFormSnapshots,
  useEditorGuardsAndLayers,
  useEditorLocalUiState,
  useEditorTabsState,
  useEntityDetailQueries,
} from "./useEditorSupportHooks";
import { useEntityMutations } from "./useEntityMutations";
import { useFlowCreationLifecycle } from "./useFlowCreationLifecycle";
import { useFlowEditorState } from "./useFlowEditorState";

function useDetailAndTemplatesSync(params: {
  name: EntityEditorProps["name"];
  config: ReturnType<typeof entityConfig>;
  detail: ReturnType<typeof useEntityDetailQueries>;
  uiState: ReturnType<typeof useEditorLocalUiState>;
  snapshots: ReturnType<typeof useEditorFormSnapshots>;
  flowState: ReturnType<typeof useFlowEditorState>;
}) {
  const { name, config, detail, uiState, snapshots, flowState } = params;
  if (detail.q.isSuccess && !detail.q.isFetching && detail.q.data && uiState.seenQData === null) {
    uiState.setSeenQData(detail.q.data);
    snapshots.setForm(rowToForm(config, detail.q.data));
    snapshots.setPendingClean(JSON.stringify(rowToForm(config, detail.q.data)));
    if (name === "flows") {
      hydrateFlowDetailState({
        config,
        raw: detail.q.data as Record<string, unknown>,
        setForm: snapshots.setForm,
        setPendingClean: snapshots.setPendingClean,
        flowState,
      });
    }
  }
  const templatesQ = useQuery({
    queryKey: ["settings"],
    queryFn: fetchSettings,
    enabled: config.fields.some((f) => f.type === "template"),
    ...settingsRetryOptions,
  });
  const selectorCatalogBlocked =
    config.fields.some((f) => f.type === "template") && (templatesQ.isLoading || templatesQ.isError);
  return { templatesQ, selectorCatalogBlocked };
}

function useWiredEntityMutations(params: {
  name: EntityEditorProps["name"];
  config: ReturnType<typeof entityConfig>;
  id: string | undefined;
  isNew: boolean;
  leaveTo: string;
  navigate: (to: string) => void;
  feedback: ReturnType<typeof useEntityEditor>["feedback"];
  detail: ReturnType<typeof useEntityDetailQueries>;
  uiState: ReturnType<typeof useEditorLocalUiState>;
  snapshots: ReturnType<typeof useEditorFormSnapshots>;
  flowState: ReturnType<typeof useFlowEditorState>;
  campaignFlowState: ReturnType<typeof useCampaignFlowsState>;
  lifecycle: ReturnType<typeof useFlowCreationLifecycle>;
  validation: ReturnType<typeof computeEditorValidation>;
  selectorCatalogBlocked: boolean;
}) {
  const {
    name,
    config,
    id,
    isNew,
    leaveTo,
    navigate,
    feedback,
    detail,
    uiState,
    snapshots,
    flowState,
    campaignFlowState,
    lifecycle,
    validation,
    selectorCatalogBlocked,
  } = params;
  const domainsBatchEmpty =
    name === "domains" &&
    isNew &&
    !String(snapshots.form.hostname ?? "").trim() &&
    !uiState.moreHosts.some((row) => row.value.trim() !== "");

  return useEntityMutations({
    name,
    config,
    id,
    isNew,
    leaveTo,
    navigate,
    feedback,
    ...detail,
    qIsSuccess: detail.q.isSuccess,
    qData: detail.q.data as Record<string, unknown> | undefined,
    seenQData: uiState.seenQData,
    ...snapshots,
    markSubmitted: (val) => {
      snapshots.markFormSubmitted(val);
      flowState.markPayloadSubmitted();
    },
    markPayloadClean: flowState.markPayloadClean,
    setLandingMetaCollapsed: uiState.setLandingMetaCollapsed,
    moreHosts: uiState.moreHosts,
    setMoreHosts: uiState.setMoreHosts,
    domainsBatchEmpty,
    ...validation,
    selectorCatalogBlocked,
    schemaLoadError: flowState.schemaLoadError,
    schemaRows: flowState.schemaRows,
    schemaMode: flowState.schemaMode,
    campaignFlows: campaignFlowState.campaignFlows,
    creation: lifecycle.creation,
    monitoringDrafts: flowState.monitoringDrafts,
    validateTaskDrafts: lifecycle.validateTaskDrafts,
    flowForm: campaignFlowState.flowForm,
    newFlowRows: campaignFlowState.newFlowRows,
    newFlowMode: campaignFlowState.newFlowMode,
    newLandingPool: campaignFlowState.newLandingPool,
    newOfferPool: campaignFlowState.newOfferPool,
    newFlowRulesError: campaignFlowState.newFlowRulesError,
    setEditorConfirm: uiState.setEditorConfirm,
  });
}

function useEditorIssues(
  name: EntityEditorProps["name"],
  err: unknown,
  isDefaultFlow: boolean,
  flowRulesError: string,
) {
  const fieldIssues = err instanceof ApiError ? err.fieldIssues : [];
  return {
    fieldIssueFor: (key: string) => fieldIssues.find((issue) => issue.path === key)?.message,
    fieldErrorId: (key: string) => `field-error-${name}-${key}`,
    defaultFlowRepairHint:
      name === "flows" && isDefaultFlow && flowRulesError
        ? "Temporarily select Regular to edit Filters, Position or Weight, then switch back to Default."
        : undefined,
  };
}

/**
 * Orchestrates all EntityEditor state, queries, validation, leave guards, and CRUD mutations.
 */
function useEditorStateAssembly(
  name: EntityEditorProps["name"],
  recordId: string | undefined,
  returnTo: string | undefined,
) {
  const config = entityConfig(name);
  const ui = ENTITY_UI[name];
  const { feedback } = useEntityEditor(config.singular);
  const { id: routeId } = useParams();
  const id = recordId ?? routeId;
  const isNew = !id || id === "new";
  const formId = `entity-form-${useId()}`;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const leaveTo = returnTo ?? config.path;
  const go = (to: string) => void navigate(to);

  const uiState = useEditorLocalUiState();
  const detail = useEntityDetailQueries(name, id, isNew);
  const snapshots = useEditorFormSnapshots(config);
  const tabsState = useEditorTabsState(ui.tabs, snapshots.form.is_default, name === "flows");
  const flowState = useFlowEditorState({
    name,
    id,
    isNew,
    seenQData: uiState.seenQData,
    qIsError: detail.q.isError,
    filtersValue: String(snapshots.form.filters ?? ""),
  });
  const campaignFlowState = useCampaignFlowsState({
    name,
    id,
    isNew,
    feedback,
    monitoringDrafts: flowState.monitoringDrafts,
  });
  const { templatesQ, selectorCatalogBlocked } = useDetailAndTemplatesSync({
    name,
    config,
    detail,
    uiState,
    snapshots,
    flowState,
  });
  const lifecycle = useFlowCreationLifecycle({
    name,
    config,
    id,
    isNew,
    navigate: go,
    setForm: snapshots.setForm,
    formRef: snapshots.formRef,
    markCleanSnapshot: snapshots.markCleanSnapshot,
    submittedFormSnapshot: snapshots.submittedFormSnapshot,
    changeTab: tabsState.changeTab,
    setEditorConfirm: uiState.setEditorConfirm,
    flowState,
    campaignFlowState,
  });
  return {
    config,
    ui,
    feedback,
    id,
    isNew,
    formId,
    qc,
    leaveTo,
    go,
    close: () => go(leaveTo),
    uiState,
    detail,
    snapshots,
    tabsState,
    flowState,
    campaignFlowState,
    templatesQ,
    selectorCatalogBlocked,
    lifecycle,
  };
}

function useEditorStateDerived(name: EntityEditorProps["name"], core: ReturnType<typeof useEditorStateAssembly>) {
  const {
    config,
    ui,
    feedback,
    id,
    isNew,
    leaveTo,
    go,
    close,
    uiState,
    detail,
    snapshots,
    tabsState,
    flowState,
    campaignFlowState,
    selectorCatalogBlocked,
    lifecycle,
  } = core;
  const flowOverlayId = name === "campaigns" ? tabsState.searchParams.get("flow") : null;
  const layers = useEditorGuardsAndLayers({
    name,
    uiEditor: ui.editor,
    leaveTo,
    navigate: go,
    close,
    isFormDirty: snapshots.isFormDirty,
    isPayloadDirty: flowState.isPayloadDirty,
    moreHosts: uiState.moreHosts,
    inlineFlowDirty: campaignFlowState.inlineFlowDirty,
    flowOverlayId,
    flowOpen: campaignFlowState.flowOpen,
    attachOpen: campaignFlowState.attachOpen,
    mabOpen: campaignFlowState.mabOpen,
    editorConfirm: uiState.editorConfirm,
    requestCloseInlineFlow: lifecycle.requestCloseInlineFlow,
  });
  const validation = computeEditorValidation({
    name,
    isNew,
    form: snapshots.form,
    qData: detail.q.data as Record<string, unknown> | undefined,
    flowState,
  });
  const mutations = useWiredEntityMutations({
    name,
    config,
    id,
    isNew,
    leaveTo,
    navigate: go,
    feedback,
    detail,
    uiState,
    snapshots,
    flowState,
    campaignFlowState,
    lifecycle,
    validation,
    selectorCatalogBlocked,
  });
  const err = detail.q.error ?? mutations.save.error ?? mutations.remove.error;
  const issues = useEditorIssues(name, err, tabsState.flowType.isDefault, validation.flowRulesError);
  return { flowOverlayId, layers, validation, mutations, err, issues };
}

export function useEntityEditorState({ name, recordId, returnTo }: EntityEditorProps) {
  const core = useEditorStateAssembly(name, recordId, returnTo);
  const {
    config,
    ui,
    id,
    isNew,
    formId,
    go,
    qc,
    close,
    uiState,
    detail,
    snapshots,
    tabsState,
    flowState,
    campaignFlowState,
    templatesQ,
    selectorCatalogBlocked,
    lifecycle,
  } = core;
  const { flowOverlayId, layers, validation, mutations, err, issues } = useEditorStateDerived(name, core);

  return {
    config,
    ui,
    id,
    isNew,
    formId,
    navigate: go,
    qc,
    ...detail,
    ...snapshots,
    ...uiState,
    tab: tabsState.tab,
    changeTab: tabsState.changeTab,
    tabKeys: TAB_FIELDS[name][tabsState.tab] ?? [],
    flowType: tabsState.flowType,
    flowOverlayId,
    openFlowEditor: (flowId: string) => {
      const next = new URLSearchParams(tabsState.searchParams);
      next.set("flow", flowId);
      tabsState.setSearchParams(next);
    },
    flowState,
    campaignFlowState,
    ...lifecycle,
    close,
    ...layers,
    ...validation,
    selectorCatalogBlocked,
    templatesQ,
    ...mutations,
    err,
    ...issues,
    DialogDepth,
  };
}
