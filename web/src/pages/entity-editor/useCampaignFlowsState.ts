/**
 * @module web/src/pages/entity-editor/useCampaignFlowsState
 * Hook managing Campaign Flows table queries, row mutations, stats range, and inline Create Flow draft state.
 */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MonitoringDraft } from "../../components/FlowMonitoringDrafts";
import type { FlowSchemaMode } from "../../../../shared/flow-schema";
import { deleteEntity, listAllEntities, type EntityName } from "../../lib/entities";
import { refreshEntityCache } from "../../lib/entity-cache";
import { archiveFlowErrorText } from "../../lib/entity-feedback";
import type { EntityEditorFeedback } from "../../lib/entity-feedback";
import { inlineFlowDraftDirty } from "../../lib/entity-leave-guard";
import {
  detachFlowFromCampaign,
  updateFlowAssociation,
  type CampaignFlowAssociationPatch,
} from "../../lib/flow-associations";
import { cloneFlow as duplicateFlow } from "../../lib/flow-clone";
import { flowFilterCount, type FlowFilterDraftCount } from "../../lib/flow-display";
import { flowFiltersFormError } from "../../lib/flow-filter-form";
import type { FlowPoolEntry } from "../../lib/flow-pools";
import { flowRoutingFormError, flowTypeForm } from "../../lib/flow-type-form";
import { progressionRequestRange } from "../../lib/progression";
import { fetchGroupedReport, sinceFromHours } from "../../lib/report";
import { EMPTY_FLOW, FLOW_STATS_HOURS } from "./constants";
import type { FlowForm, FlowRowEntry, FlowStatsRange } from "./types";

/**
 * Options for {@link useCampaignFlowsState}.
 */
export interface UseCampaignFlowsStateOptions {
  name: EntityName;
  id: string | undefined;
  isNew: boolean;
  feedback: EntityEditorFeedback;
  monitoringDrafts: MonitoringDraft[];
}

function useCampaignFlowMutations(
  id: string | undefined,
  feedback: EntityEditorFeedback,
  refetchStats: () => Promise<unknown>,
) {
  const qc = useQueryClient();
  const [associationBusy, setAssociationBusy] = useState<string | null>(null);
  const [associationReset, setAssociationReset] = useState(0);
  const [flowActionError, setFlowActionError] = useState("");

  const archiveFlow = useMutation({
    mutationFn: (flowId: string) => deleteEntity("flows", flowId),
    onSuccess: (_, flowId) => {
      void refreshEntityCache(qc, "flows", [flowId]);
      void refetchStats();
      setFlowActionError("");
      feedback.flowOk("Flow archived");
    },
    onError: (e: unknown) => setFlowActionError(feedback.fail(archiveFlowErrorText(e), "Failed to archive Flow")),
  });

  const cloneFlow = useMutation({
    mutationFn: (f: Record<string, unknown>) => duplicateFlow(String(f.id), String(id)),
    onSuccess: () => {
      void refreshEntityCache(qc, "flows");
      setFlowActionError("");
      feedback.flowOk("Flow cloned");
    },
    onError: (e: unknown) => setFlowActionError(feedback.fail(e, "Failed to clone Flow")),
  });

  const updateAssociation = useMutation({
    mutationFn: ({ flowId, patch }: { flowId: string; patch: CampaignFlowAssociationPatch }) =>
      updateFlowAssociation(flowId, String(id), patch),
    onSuccess: async () => {
      setFlowActionError("");
      await refreshEntityCache(qc, "flows");
      void refetchStats();
    },
    onError: (e: unknown) => setFlowActionError(feedback.fail(e, "Failed to update the Flow association")),
    onSettled: () => {
      setAssociationBusy(null);
      setAssociationReset((value) => value + 1);
    },
  });

  const detachMutation = useMutation({
    mutationFn: (flowId: string) => detachFlowFromCampaign(flowId, String(id)),
    onSuccess: async (_, flowId) => {
      setFlowActionError("");
      await refreshEntityCache(qc, "flows", [flowId]);
      void refetchStats();
      feedback.flowOk("Flow detached");
    },
    onError: (e: unknown) => setFlowActionError(feedback.fail(e, "Failed to detach the Flow")),
    onSettled: () => setAssociationBusy(null),
  });

  const patchAssociation = (flowId: string, patch: CampaignFlowAssociationPatch) => {
    setAssociationBusy(flowId);
    updateAssociation.mutate({ flowId, patch });
  };

  return {
    associationBusy,
    setAssociationBusy,
    associationReset,
    flowActionError,
    archiveFlow,
    cloneFlow,
    detachMutation,
    patchAssociation,
  };
}

/**
 * Manages Campaign-scoped Flow list queries, association/clone/archive mutations, stats, and inline Create Flow state.
 */
function useCampaignFlowQueries(
  name: EntityName,
  id: string | undefined,
  isNew: boolean,
  favouriteFlowsOnly: boolean,
  statsRange: FlowStatsRange,
  progressionMoment: number,
) {
  const flowsQ = useQuery({
    queryKey: ["entities", "flows", "campaign", id, { favourite: favouriteFlowsOnly }],
    queryFn: () =>
      listAllEntities("flows", {
        campaignId: id,
        favourite: favouriteFlowsOnly ? true : undefined,
        sort: "position",
        order: "asc",
      }),
    enabled: name === "campaigns" && !isNew,
    retry: false,
  });

  const campaignFlows = flowsQ.data ?? [];
  const progressionRange = useMemo(
    () => progressionRequestRange(statsRange, progressionMoment),
    [statsRange, progressionMoment],
  );

  const flowStatsQ = useQuery({
    queryKey: ["flow-stats", id, statsRange],
    queryFn: () =>
      fetchGroupedReport(["flowId"], sinceFromHours(FLOW_STATS_HOURS[statsRange]), {
        filters: { campaignId: String(id) },
        limit: 2000,
      }),
    enabled: name === "campaigns" && !isNew,
    retry: false,
  });

  const flowStats = new Map<string, { clicks: number; uniques: number; bots: number }>();
  for (const r of flowStatsQ.data?.rows ?? []) {
    const key = String(r.values?.[0] ?? "");
    if (key) flowStats.set(key, { clicks: r.clicks, uniques: r.uniques, bots: r.bots });
  }

  return { flowsQ, flowStatsQ, campaignFlows, flowStats, progressionRange };
}

function readInitialOpenFlow(name: EntityName, isNew: boolean, id: string | undefined): "create" | "attach" | null {
  if (name !== "campaigns" || isNew || !id || typeof window === "undefined") return null;
  const openFlow = new URLSearchParams(window.location.search).get("openFlow");
  return openFlow === "create" || openFlow === "attach" ? openFlow : null;
}

export function useCampaignFlowsState({ name, id, isNew, feedback, monitoringDrafts }: UseCampaignFlowsStateOptions) {
  const [flowOpen, setFlowOpen] = useState(() => readInitialOpenFlow(name, isNew, id) === "create");
  const [attachOpen, setAttachOpen] = useState(() => readInitialOpenFlow(name, isNew, id) === "attach");

  useEffect(() => {
    if (!readInitialOpenFlow(name, isNew, id) || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    params.delete("openFlow");
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(window.history.state, "", nextUrl);
  }, [name, isNew, id]);
  const [mabOpen, setMabOpen] = useState(false);
  const [favouriteFlowsOnly, setFavouriteFlowsOnly] = useState(false);
  const [flowForm, setFlowForm] = useState<FlowForm>(EMPTY_FLOW);
  const [newFilterDraftCount, setNewFilterDraftCount] = useState<FlowFilterDraftCount>();
  const [requestedFlowTab, setFlowTab] = useState("Main");
  const newFlowType = flowTypeForm(flowForm.is_default, requestedFlowTab);
  const [newFlowMode, setNewFlowMode] = useState<FlowSchemaMode>("landings");
  const [newFlowRows, setNewFlowRows] = useState<FlowRowEntry[]>([]);
  const [newLandingPool, setNewLandingPool] = useState<FlowPoolEntry[]>([]);
  const [newOfferPool, setNewOfferPool] = useState<FlowPoolEntry[]>([]);
  const [statsRange, setStatsRange] = useState<FlowStatsRange>("24h");
  const [progressionFlowId, setProgressionFlowId] = useState<string | null>(null);
  const [progressionMoment, setProgressionMoment] = useState(() => Date.now());

  const queries = useCampaignFlowQueries(name, id, isNew, favouriteFlowsOnly, statsRange, progressionMoment);
  const mutations = useCampaignFlowMutations(id, feedback, () => queries.flowStatsQ.refetch());
  const inlineFlowDirty =
    flowOpen &&
    inlineFlowDraftDirty({
      flowForm: flowForm as unknown as Record<string, unknown>,
      baselineForm: EMPTY_FLOW as unknown as Record<string, unknown>,
      newFlowRows,
      newLandingPool,
      newOfferPool,
      monitoringDrafts,
      newFlowMode,
    });
  const newFilterCount = flowFilterCount(flowForm.filters, newFilterDraftCount);
  const newFlowRulesError =
    flowFiltersFormError(flowForm.filters, flowForm.is_default) || flowRoutingFormError(flowForm);

  return {
    flowOpen,
    setFlowOpen,
    attachOpen,
    setAttachOpen,
    mabOpen,
    setMabOpen,
    favouriteFlowsOnly,
    setFavouriteFlowsOnly,
    flowForm,
    setFlowForm,
    newFilterDraftCount,
    setNewFilterDraftCount,
    flowTab: newFlowType.effectiveTab,
    setFlowTab,
    newFlowType,
    newFlowMode,
    setNewFlowMode,
    newFlowRows,
    setNewFlowRows,
    newLandingPool,
    setNewLandingPool,
    newOfferPool,
    setNewOfferPool,
    statsRange,
    setStatsRange,
    progressionFlowId,
    setProgressionFlowId,
    setProgressionMoment,
    inlineFlowDirty,
    newFilterCount,
    newFlowRulesError,
    ...queries,
    ...mutations,
  };
}
