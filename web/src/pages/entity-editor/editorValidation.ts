/**
 * @module web/src/pages/entity-editor/editorValidation
 * Pure helpers for Flow detail hydration and cross-entity validation state computation.
 */
import type { Dispatch, SetStateAction } from "react";
import type { FlowSchemaMode } from "../../../../shared/flow-schema";
import { readSourcePostbackScope } from "../../../../shared/postback-statuses";
import { rowToForm, type EntityConfig, type EntityName } from "../../lib/entities";
import { flowFiltersFormError, inboundAliasesFormError } from "../../lib/flow-filter-form";
import { parseFlowPool, type FlowPoolEntry } from "../../lib/flow-pools";
import { flowSchemaFormError, flowSchemaFormMode } from "../../lib/flow-schema-form";
import { flowRoutingFormError } from "../../lib/flow-type-form";
import { landingFormError } from "../../lib/landing-delivery-form";
import { campaignListsInvalid, parseRulesResult } from "../../lib/lists";
import { parseFlowRows } from "./constants";
import type { FlowRowEntry } from "./types";

function safeFlowPool(raw: unknown, key: "landing_id" | "offer_id"): FlowPoolEntry[] {
  try {
    return parseFlowPool(raw, key);
  } catch {
    return [];
  }
}

function resolveFlowSchemaLoadError(rd: Record<string, unknown>): string {
  const mode = rd.landing_offer_mode;
  if (mode != null && !["paired", "independent"].includes(String(mode))) {
    return "Unknown Landing and Offer allocation. Reload the Flow before saving.";
  }
  if (mode === "independent" && (typeof rd.schema_revision !== "string" || !rd.schema_revision)) {
    return "The Flow schema revision is unavailable. Reopen the latest Flow before saving.";
  }
  return "";
}

/**
 * Hydrates Flow-specific Schema, pool, and clean-snapshot state when a Flow detail query resolves.
 */
export function hydrateFlowDetailState(params: {
  config: EntityConfig;
  raw: Record<string, unknown>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  setPendingClean: (value: string) => void;
  flowState: {
    setFilterDraftCount: (next: undefined) => void;
    setMonitoringFlowChanged: (next: boolean) => void;
    setSchemaLoadError: (next: string) => void;
    setSchemaRevision: (next: string | undefined) => void;
    setRuntimeRevision: (next: string | undefined) => void;
    setLandingPool: (next: FlowPoolEntry[]) => void;
    setOfferPool: (next: FlowPoolEntry[]) => void;
    setSchemaRows: (next: FlowRowEntry[]) => void;
    setSchemaMode: (next: FlowSchemaMode | null) => void;
    setPendingPayloadClean: (next: string) => void;
  };
}) {
  const { config, raw: rd, setForm, setPendingClean, flowState } = params;
  flowState.setFilterDraftCount(undefined);
  flowState.setMonitoringFlowChanged(false);
  const nextForm = { ...rowToForm(config, rd), landing_offer_mode: String(rd.landing_offer_mode ?? "paired") };
  setForm(nextForm);
  setPendingClean(JSON.stringify(nextForm));
  let loadError = resolveFlowSchemaLoadError(rd);
  flowState.setSchemaRevision(typeof rd.schema_revision === "string" ? rd.schema_revision : undefined);
  flowState.setRuntimeRevision(typeof rd.runtime_revision === "string" ? rd.runtime_revision : undefined);
  const isIndependent = rd.landing_offer_mode === "independent";
  try {
    flowState.setLandingPool(parseFlowPool(rd.landing_pool ?? (isIndependent ? undefined : []), "landing_id"));
    flowState.setOfferPool(parseFlowPool(rd.offer_pool ?? (isIndependent ? undefined : []), "offer_id"));
  } catch (error) {
    loadError = (error as Error).message;
  }
  flowState.setSchemaLoadError(loadError);
  const rows = Array.isArray(rd.schema_rows) ? parseFlowRows(rd.schema_rows) : [];
  const mode = flowSchemaFormMode(rd, rows);
  flowState.setSchemaRows(rows);
  flowState.setSchemaMode(mode);
  flowState.setPendingPayloadClean(
    JSON.stringify({
      schemaRows: rows,
      schemaMode: mode,
      landingPool: isIndependent ? safeFlowPool(rd.landing_pool, "landing_id") : [],
      offerPool: isIndependent ? safeFlowPool(rd.offer_pool, "offer_id") : [],
      monitoringDrafts: [],
    }),
  );
}

function computeCampaignListState(name: EntityName, form: Record<string, string | number>) {
  const blacklistSource = String(form.blacklist ?? "");
  const whitelistSource = String(form.whitelist ?? "");
  const blackListRepair = name === "campaigns" ? parseRulesResult(blacklistSource) : null;
  const whiteListRepair = name === "campaigns" ? parseRulesResult(whitelistSource) : null;
  const listsMalformed = Boolean(blackListRepair && whiteListRepair && (!blackListRepair.ok || !whiteListRepair.ok));
  const listsInvalid =
    name === "campaigns" &&
    (listsMalformed || campaignListsInvalid(blacklistSource, whitelistSource, form.block_redirect ?? ""));
  return { blacklistSource, whitelistSource, blackListRepair, whiteListRepair, listsMalformed, listsInvalid };
}

/**
 * Computes validation flags and error messages for the active entity editor form.
 */
function computeFlowValidation(
  isFlows: boolean,
  isNew: boolean,
  form: Record<string, string | number>,
  qData: Record<string, unknown> | undefined,
  flowState: {
    landingPool: FlowPoolEntry[];
    offerPool: FlowPoolEntry[];
    schemaRevision?: string;
    runtimeRevision?: string;
    schemaLoadError: string;
    schemaMode: FlowSchemaMode | null;
  },
) {
  const poolDraft = {
    landingPool: flowState.landingPool,
    offerPool: flowState.offerPool,
    revision: isNew ? undefined : flowState.schemaRevision,
    runtimeRevision: isNew ? undefined : flowState.runtimeRevision,
    allowLegacyAfter: qData?.offer_selection === "after_click",
  };
  if (!isFlows) return { poolDraft, schemaError: "", flowRulesError: "" };
  const schemaError =
    flowState.schemaLoadError || flowSchemaFormError(flowState.schemaMode, form, window.location.href, poolDraft);
  const flowRulesError =
    flowFiltersFormError(String(form.filters ?? ""), form.is_default) || flowRoutingFormError(form);
  return { poolDraft, schemaError, flowRulesError };
}

function computeOfferValidation(name: EntityName, form: Record<string, string | number>): string {
  if (name !== "offers") return "";
  if (!String(form.network_id ?? "").trim()) return "Affiliate network is required";
  if (!String(form.country ?? "").trim()) return "Countries is required";
  return "";
}

export function computeEditorValidation(params: {
  name: EntityName;
  isNew: boolean;
  form: Record<string, string | number>;
  qData: Record<string, unknown> | undefined;
  flowState: {
    landingPool: FlowPoolEntry[];
    offerPool: FlowPoolEntry[];
    schemaRevision?: string;
    runtimeRevision?: string;
    schemaLoadError: string;
    schemaMode: FlowSchemaMode | null;
  };
}) {
  const { name, isNew, form, qData, flowState } = params;
  const listState = computeCampaignListState(name, form);
  const { poolDraft, schemaError, flowRulesError } = computeFlowValidation(
    name === "flows",
    isNew,
    form,
    qData,
    flowState,
  );
  const inboundError =
    name === "campaigns" || name === "sources" ? inboundAliasesFormError(String(form.inbound_parameters ?? "")) : "";
  const sourceScopeError =
    name === "sources" && !readSourcePostbackScope(form.s2s_statuses ?? "").ok ? "Invalid saved status scope" : "";
  const landingError = name === "landings" ? landingFormError(form, window.location.origin) : "";
  const offerError = computeOfferValidation(name, form);
  const editorValidationError =
    schemaError || flowRulesError || inboundError || sourceScopeError || landingError || offerError;
  return {
    ...listState,
    poolDraft,
    schemaError,
    flowRulesError,
    inboundError,
    sourceScopeError,
    landingError,
    offerError,
    editorValidationError,
  };
}
