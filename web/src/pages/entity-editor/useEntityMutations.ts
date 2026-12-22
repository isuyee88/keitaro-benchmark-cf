/**
 * @module web/src/pages/entity-editor/useEntityMutations
 * Hook encapsulating entity payload building, save/delete/batchSave/tracking mutations, and submit gating.
 */
import { useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { buildAutoCampaignName } from "../../lib/campaign-auto-name";
import {
  createEntity,
  createTrackingLink,
  deleteEntity,
  fieldValue,
  updateEntity,
  type EntityConfig,
  type EntityName,
} from "../../lib/entities";
import { readEntityDetail, refreshEntityCache } from "../../lib/entity-cache";
import { editorSubmitBlocked } from "../../lib/entity-editor-submit";
import type { EntityEditorFeedback } from "../../lib/entity-feedback";
import type { FlowPoolEntry } from "../../lib/flow-pools";
import { flowSchemaPayload } from "../../lib/flow-schema-form";
import type { FlowSchemaMode } from "../../../../shared/flow-schema";
import { landingVariantPayload } from "../../lib/landing-delivery-form";
import { monitoringTaskPayload } from "../../lib/monitoring-task-form";
import type { useFlowCreation } from "../../lib/use-flow-creation";
import { sessionIdentity } from "../../lib/use-me";
import type { MonitoringDraft } from "../../components/FlowMonitoringDrafts";
import { flowRowsToJson } from "./constants";
import type { DomainBatchResult, DomainHostRow, EditorConfirmState, FlowForm, FlowRowEntry } from "./types";

/**
 * Options for {@link useEntityMutations}.
 */
export interface UseEntityMutationsOptions {
  name: EntityName;
  config: EntityConfig;
  id: string | undefined;
  isNew: boolean;
  leaveTo: string;
  navigate: (to: string) => void;
  feedback: EntityEditorFeedback;
  offersBlocked: boolean;
  offersIdentity: string | undefined;
  qIsSuccess: boolean;
  qData: Record<string, unknown> | undefined;
  seenQData: unknown;
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  formRef: MutableRefObject<Record<string, string | number>>;
  markCleanSnapshot: (value: string) => void;
  markSubmitted: (value: Record<string, string | number>) => void;
  submittedFormSnapshot: MutableRefObject<string>;
  markPayloadClean: (payload?: string) => void;
  setLandingMetaCollapsed: (next: boolean) => void;
  moreHosts: DomainHostRow[];
  setMoreHosts: Dispatch<SetStateAction<DomainHostRow[]>>;
  domainsBatchEmpty: boolean;
  flowRulesError: string;
  inboundError: string;
  sourceScopeError: string;
  landingError: string;
  editorValidationError: string;
  selectorCatalogBlocked: boolean;
  listsInvalid: boolean;
  schemaLoadError: string;
  schemaRows: FlowRowEntry[];
  schemaMode: FlowSchemaMode | null;
  poolDraft: {
    landingPool: FlowPoolEntry[];
    offerPool: FlowPoolEntry[];
    revision?: string;
    runtimeRevision?: string;
    allowLegacyAfter: boolean;
  };
  campaignFlows: Array<Record<string, unknown>>;
  creation: ReturnType<typeof useFlowCreation>;
  monitoringDrafts: MonitoringDraft[];
  validateTaskDrafts: () => boolean;
  flowForm: FlowForm;
  newFlowRows: FlowRowEntry[];
  newFlowMode: FlowSchemaMode;
  newLandingPool: FlowPoolEntry[];
  newOfferPool: FlowPoolEntry[];
  newFlowRulesError: string;
  setEditorConfirm: (next: EditorConfirmState | null) => void;
}

function resolveCampaignAutoName(
  form: Record<string, string | number>,
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>,
  campaignFlows: Array<Record<string, unknown>>,
  qc: ReturnType<typeof useQueryClient>,
): string | undefined {
  const srcId = String(form.default_source_id ?? "").trim();
  const offId = String(form.default_offer_id ?? "").trim();
  const srcRow = srcId ? readEntityDetail<Record<string, unknown>>(qc, "sources", srcId) : undefined;
  const offRow = offId ? readEntityDetail<Record<string, unknown>>(qc, "offers", offId, sessionIdentity()) : undefined;
  const autoName = buildAutoCampaignName({
    sourceName: typeof srcRow?.name === "string" ? srcRow.name : undefined,
    offerName: typeof offRow?.name === "string" ? offRow.name : undefined,
    groupName: typeof form.group_name === "string" ? form.group_name : undefined,
    flowNames: campaignFlows.map((fl) => (typeof fl.name === "string" ? fl.name : "")),
  });
  if (autoName) setForm((s) => (String(s.name ?? "").trim() ? s : { ...s, name: autoName }));
  return autoName;
}

function collectConfiguredFields(
  config: EntityConfig,
  name: EntityName,
  isNew: boolean,
  form: Record<string, string | number>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of config.fields) {
    const isFlowInternal =
      ["rotation_panel", "monitoring_panel"].includes(f.key) || (!isNew && f.key === "campaign_id");
    if (name === "flows" && isFlowInternal) continue;
    out[f.key] = fieldValue(f, form[f.key] ?? "");
  }
  return out;
}

function buildEntitySubmitBody(
  opts: UseEntityMutationsOptions,
  qc: ReturnType<typeof useQueryClient>,
): Record<string, unknown> {
  const { name, config, isNew, form, setForm, flowRulesError, inboundError, sourceScopeError, landingError } = opts;
  const validationMsg = flowRulesError || inboundError || sourceScopeError || landingError;
  if (validationMsg) throw new Error(validationMsg);

  const out = collectConfiguredFields(config, name, isNew, form);
  if (name === "flows") {
    if (opts.schemaLoadError) throw new Error(opts.schemaLoadError);
    return { ...out, ...flowSchemaPayload(form, flowRowsToJson(opts.schemaRows), opts.schemaMode, opts.poolDraft) };
  }
  if (name === "campaigns" && !String(out.name ?? "").trim()) {
    const autoName = resolveCampaignAutoName(form, setForm, opts.campaignFlows, qc);
    if (autoName) out.name = autoName;
  }
  return name === "landings" ? landingVariantPayload(form, out) : out;
}

function flowImpactPrompt(flowImpactCount: unknown): string | null {
  if (typeof flowImpactCount !== "number" || !Number.isSafeInteger(flowImpactCount) || flowImpactCount < 0) {
    return "Could not verify how many Campaigns use this Flow. Changes apply to all linked Campaigns. Continue?";
  }
  if (flowImpactCount > 1) return `This Flow is used by ${flowImpactCount} Campaigns; changes apply to all of them.`;
  return null;
}

async function runDomainBatchHosts(params: {
  name: EntityName;
  payload: Record<string, unknown>;
  primary: string;
  validRows: Array<{ id: string; value: string }>;
}) {
  const { name, payload, primary, validRows } = params;
  const created: string[] = [];
  const failed: Array<{ hostname: string; reason: string }> = [];
  const succeededIds = new Set<string>();
  const firstNonEmpty = validRows[0];
  const firstHostname = primary || firstNonEmpty.value;
  const restRows = primary === firstNonEmpty.value ? validRows.slice(1) : primary ? validRows : validRows.slice(1);

  let firstSucceeded = false;
  try {
    await createEntity(name, { ...payload, hostname: firstHostname });
    created.push(firstHostname);
    if (primary === firstNonEmpty.value || !primary) succeededIds.add(firstNonEmpty.id);
    firstSucceeded = true;
  } catch (e) {
    failed.push({ hostname: firstHostname, reason: (e as Error).message });
  }
  for (const row of restRows) {
    try {
      await createEntity(name, { ...payload, hostname: row.value });
      created.push(row.value);
      succeededIds.add(row.id);
    } catch (e) {
      failed.push({ hostname: row.value, reason: (e as Error).message });
    }
  }
  return { created, failed, succeededIds, firstSucceeded };
}

function useDomainBatchMutation(
  opts: UseEntityMutationsOptions,
  qc: ReturnType<typeof useQueryClient>,
  triggerSingleSave: () => void,
) {
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchResult, setBatchResult] = useState<DomainBatchResult | null>(null);

  const batchSave = async () => {
    if (batchBusy) return;
    setBatchBusy(true);
    try {
      setBatchResult(null);
      const submittedRows = opts.moreHosts.map((row) => ({ id: row.id, value: row.value.trim() }));
      const validRows = submittedRows.filter((row) => row.value !== "");
      const primary = String(opts.formRef.current.hostname ?? "").trim();
      if (!primary && validRows.length === 0) return;
      if (primary && validRows.length === 0) return triggerSingleSave();
      const batchSubmitted = JSON.stringify(opts.formRef.current);
      const payload = buildEntitySubmitBody(opts, qc);
      const { created, failed, succeededIds, firstSucceeded } = await runDomainBatchHosts({
        name: opts.name,
        payload,
        primary,
        validRows,
      });
      void refreshEntityCache(qc, opts.name);
      opts.setMoreHosts((current) =>
        current.filter((row) => {
          const submitted = submittedRows.find((candidate) => candidate.id === row.id);
          const stillSame = submitted !== undefined && submitted.value === row.value.trim();
          return !(stillSame && succeededIds.has(row.id));
        }),
      );
      setBatchResult({ created, failed });
      if (failed.length === 0 && JSON.stringify(opts.formRef.current) === batchSubmitted) {
        const cleared = { ...(JSON.parse(batchSubmitted) as Record<string, string | number>), hostname: "" };
        opts.setForm(cleared);
        opts.markCleanSnapshot(JSON.stringify(cleared));
      } else if (firstSucceeded && String(opts.formRef.current.hostname ?? "").trim() === primary) {
        opts.setForm((s) => ({ ...s, hostname: "" }));
      }
    } finally {
      setBatchBusy(false);
    }
  };

  return { batchBusy, batchResult, batchSave };
}

/**
 * Provides `save`, `remove`, `tracking`, `batchSave`, `createFlow`, `saveDisabled`, `requestSave`, and `submit`.
 */
function navigateAfterCreate(
  opts: UseEntityMutationsOptions,
  created: unknown,
  pendingFlow: "create" | "attach" | null,
) {
  const createdId = (created as { id?: string | number } | undefined)?.id;
  const normalizedId = createdId != null ? String(createdId).trim() : "";
  if (opts.name === "campaigns" && pendingFlow && normalizedId) {
    opts.navigate(`/campaigns/${encodeURIComponent(normalizedId)}?openFlow=${pendingFlow}`);
    return;
  }
  if ((opts.name === "campaigns" || opts.name === "networks") && normalizedId) {
    opts.navigate(`/${opts.name}/${encodeURIComponent(normalizedId)}`);
    return;
  }
  opts.navigate(opts.leaveTo);
}

function buildInlineFlowPayload(opts: UseEntityMutationsOptions) {
  return {
    campaign_id: opts.id,
    name: opts.flowForm.name,
    state: opts.flowForm.state,
    is_default: opts.flowForm.is_default,
    position: opts.flowForm.position,
    collect_clicks: opts.flowForm.collect_clicks,
    schema_type: opts.flowForm.schema_type,
    filters: opts.flowForm.filters || null,
    monitoring: opts.flowForm.monitoring,
    notes: opts.flowForm.notes || null,
    ...flowSchemaPayload(
      { ...opts.flowForm, campaign_id: String(opts.id) },
      flowRowsToJson(opts.newFlowRows),
      opts.newFlowMode,
      { landingPool: opts.newLandingPool, offerPool: opts.newOfferPool },
    ),
    monitoring_tasks: opts.monitoringDrafts.map((draft) => monitoringTaskPayload(draft.form)),
  };
}

function useEntityCrudMutations(
  opts: UseEntityMutationsOptions,
  qc: ReturnType<typeof useQueryClient>,
  onSaveSettled: () => void,
  pendingFlowActionRef: MutableRefObject<"create" | "attach" | null>,
) {
  const tracking = useMutation({ mutationFn: () => createTrackingLink(opts.id!) });
  const assertOffersWritable = () => {
    if (opts.offersBlocked || (opts.name === "offers" && opts.offersIdentity !== sessionIdentity())) {
      throw new Error("offers write permission required");
    }
  };
  const save = useMutation({
    mutationFn: () => {
      assertOffersWritable();
      opts.markSubmitted(opts.formRef.current);
      if (!opts.isNew && (!opts.qIsSuccess || opts.seenQData === null))
        throw new Error("Load the object before saving");
      const payload = buildEntitySubmitBody(opts, qc);
      if (
        opts.name === "campaigns" &&
        opts.isNew &&
        pendingFlowActionRef.current &&
        !String(payload.name ?? "").trim()
      ) {
        const autoName = `Campaign ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
        payload.name = autoName;
        opts.setForm((s) => (String(s.name ?? "").trim() ? s : { ...s, name: autoName }));
      }
      return opts.isNew ? createEntity(opts.name, payload) : updateEntity(opts.name, opts.id!, payload);
    },
    onSuccess: (created) => {
      if (opts.name === "offers" && opts.offersIdentity !== sessionIdentity()) return;
      opts.markCleanSnapshot(opts.submittedFormSnapshot.current);
      if (opts.name === "flows") opts.markPayloadClean();
      void refreshEntityCache(qc, opts.name, opts.isNew ? [] : [opts.id!]);
      if (opts.name === "campaigns" && !opts.isNew && opts.id) {
        if (opts.form.default_source_id) void refreshEntityCache(qc, "sources", [String(opts.form.default_source_id)]);
        if (tracking.data) tracking.mutate();
      }
      if (opts.name === "landings" && !opts.isNew) opts.setLandingMetaCollapsed(true);
      opts.feedback.saved(opts.isNew);
      const pendingFlow = pendingFlowActionRef.current;
      pendingFlowActionRef.current = null;
      if (opts.isNew) navigateAfterCreate(opts, created, pendingFlow);
    },
    onError: (e) => {
      pendingFlowActionRef.current = null;
      opts.feedback.fail(e, `Failed to save ${opts.config.singular}`);
    },
    onSettled: () => {
      onSaveSettled();
    },
  });
  const remove = useMutation({
    mutationFn: () => {
      assertOffersWritable();
      opts.markSubmitted(opts.formRef.current);
      return deleteEntity(opts.name, opts.id!);
    },
    onSuccess: () => {
      if (opts.name === "offers" && opts.offersIdentity !== sessionIdentity()) return;
      opts.markCleanSnapshot(opts.submittedFormSnapshot.current);
      void refreshEntityCache(qc, opts.name, [opts.id!]);
      opts.feedback.archived();
      opts.navigate(opts.leaveTo);
    },
  });
  return { tracking, save, remove };
}

export function useEntityMutations(opts: UseEntityMutationsOptions) {
  const qc = useQueryClient();
  const saveGateRef = useRef(false);
  const pendingFlowActionRef = useRef<"create" | "attach" | null>(null);
  const clearGate = () => {
    saveGateRef.current = false;
  };
  const { tracking, save, remove } = useEntityCrudMutations(opts, qc, clearGate, pendingFlowActionRef);
  const triggerSave = () => {
    saveGateRef.current = true;
    save.mutate();
  };
  const { batchBusy, batchResult, batchSave } = useDomainBatchMutation(opts, qc, triggerSave);
  const createFlow = () => {
    if (opts.newFlowRulesError || !opts.validateTaskDrafts()) return;
    void opts.creation.submit(() => buildInlineFlowPayload(opts));
  };
  const saveDisabled = editorSubmitBlocked({
    savePending: save.isPending,
    batchBusy,
    domainsBatchEmpty: opts.domainsBatchEmpty,
    creationPending: opts.name === "flows" && opts.isNew && opts.creation.isPending,
    creationLocked: opts.name === "flows" && opts.isNew && opts.creation.locked,
    validationError: opts.editorValidationError,
    detailBlocked: !opts.isNew && (!opts.qIsSuccess || opts.seenQData === null),
    selectorCatalogBlocked: opts.selectorCatalogBlocked,
    offersBlocked: opts.offersBlocked,
    listsInvalid: opts.listsInvalid,
    missingRequiredName:
      (opts.name === "campaigns" || opts.name === "landings") && !String(opts.form.name ?? "").trim(),
  });
  const requestSave = () => {
    if (saveDisabled || saveGateRef.current) return;
    triggerSave();
  };
  const requestSaveAndOpenFlow = (mode: "create" | "attach") => {
    if (saveGateRef.current || save.isPending) return;
    pendingFlowActionRef.current = mode;
    triggerSave();
  };
  const submit = () => {
    if (saveDisabled) return;
    if (opts.name === "flows" && opts.isNew) {
      if (!opts.creation.locked && opts.validateTaskDrafts()) {
        opts.markSubmitted(opts.formRef.current);
        void opts.creation.submit(() => ({
          ...buildEntitySubmitBody(opts, qc),
          monitoring_tasks: opts.monitoringDrafts.map((draft) => monitoringTaskPayload(draft.form)),
        }));
      }
      return;
    }
    if (opts.name === "domains" && opts.isNew) {
      if (!opts.domainsBatchEmpty) void batchSave();
      return;
    }
    if (opts.name === "flows") {
      const prompt = flowImpactPrompt(opts.qData?.campaign_count);
      if (prompt === null) requestSave();
      else
        opts.setEditorConfirm({
          title: "Update shared Flow",
          message: prompt,
          confirmLabel: "Save",
          onConfirm: requestSave,
        });
      return;
    }
    requestSave();
  };
  return { batchResult, tracking, save, remove, createFlow, saveDisabled, requestSave, requestSaveAndOpenFlow, submit };
}
