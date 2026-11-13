import {
  FLOW_ACTION_TYPES,
  campaignTransferTargetError,
  campaignTransferTargetId,
  inspectFlowSchema,
  validFlowDirectUrl,
  type FlowSchemaMode,
  type LandingOfferMode,
} from "../../../shared/flow-schema";
import { flowPoolError, flowPoolPayload, type FlowPoolDraft } from "./flow-pools";

type SchemaForm = Record<string, unknown>;

/** One explicit Schema choice removes incompatible draft targets before they can be edited again. */
export function flowSchemaModeChange(form: SchemaForm, mode: FlowSchemaMode) {
  const independent = mode === "landings" && form.landing_offer_mode === "independent";
  const paired = mode === "landings" && !independent;
  return {
    fields: {
      direct_url: mode === "direct" ? String(form.direct_url ?? "") : "",
      action_type: mode === "action" ? String(form.action_type ?? "") : "",
      action_payload: mode === "action" ? String(form.action_payload ?? "") : "",
      offer_id: paired ? String(form.offer_id ?? "") : "",
      landing_id: paired ? String(form.landing_id ?? "") : "",
      landing_offer_mode: independent ? "independent" : "paired",
      offer_selection: independent && form.offer_selection === "after_click" ? "after_click" : "before_click",
    },
    clearRows: !paired,
    clearPools: !independent,
  };
}

/** Allocation changes start an inactive draft because neither target model can inherit the other's targets. */
export function flowAllocationChange(mode: LandingOfferMode) {
  return {
    landing_offer_mode: mode,
    state: "inactive",
    offer_id: "",
    landing_id: "",
    direct_url: "",
    action_type: "",
    action_payload: "",
    offer_selection: "before_click",
  };
}

export function flowSchemaFormMode(form: SchemaForm, rows: readonly unknown[]): FlowSchemaMode | null {
  if (form.landing_offer_mode != null && !["paired", "independent"].includes(String(form.landing_offer_mode)))
    return null;
  const schema = inspectFlowSchema({
    directUrl: String(form.direct_url ?? ""),
    actionType: String(form.action_type ?? ""),
    offerId: String(form.offer_id ?? ""),
    landingId: String(form.landing_id ?? ""),
    landingOfferMode: String(form.landing_offer_mode ?? "paired"),
    landingPool: Array.isArray(form.landing_pool) ? form.landing_pool : [],
    offerPool: Array.isArray(form.offer_pool) ? form.offer_pool : [],
    rows,
  });
  const hiddenDefaults = schema.mode !== "landings" && Boolean(form.offer_id || form.landing_id);
  return schema.conflicts || hiddenDefaults ? null : schema.mode;
}

export function flowSchemaFormError(
  mode: FlowSchemaMode | null,
  form: SchemaForm,
  requestUrl?: string,
  pools?: FlowPoolDraft,
): string {
  if (mode === null) return "Choose a Schema mode to resolve the conflicting targets before saving.";
  if (mode === "direct" && !validFlowDirectUrl(String(form.direct_url ?? ""), requestUrl))
    return "Enter a valid HTTPS Direct URL on another host, without credentials.";
  if (mode === "action" && !FLOW_ACTION_TYPES.some((type) => type === form.action_type))
    return "Choose an Action before saving.";
  if (mode === "action" && form.action_type === "send_to_campaign") {
    const error = campaignTransferTargetError(form.action_payload, String(form.campaign_id ?? ""));
    if (error) return error;
  }
  if (mode === "landings" && form.landing_offer_mode === "independent") {
    if (!pools) return "Complete Landing and Offer pools are required. Reload the Flow.";
    const error = flowPoolError(pools.landingPool, "Landing") || flowPoolError(pools.offerPool, "Offer");
    if (error) return error;
    if (form.state === "active") {
      if (!pools.offerPool.some((row) => row.weight > 0))
        return "Active independent Flows require a positive-weight Offer.";
      if (pools.landingPool.length && !pools.landingPool.some((row) => row.weight > 0))
        return "Use a positive-weight Landing or leave the Landing pool empty.";
    }
    return "";
  }
  return "";
}

/** Tabs preserve the current draft; explicit mode changes remove incompatible targets before submission. */
export function flowSchemaPayload(
  form: SchemaForm,
  rows: readonly unknown[],
  mode: FlowSchemaMode | null,
  pools?: FlowPoolDraft,
) {
  const error = flowSchemaFormError(mode, form, undefined, pools);
  if (error) throw new Error(error);
  const independent = mode === "landings" && form.landing_offer_mode === "independent";
  const landings = mode === "landings" && !independent;
  const action = mode === "action";
  return {
    direct_url: mode === "direct" ? String(form.direct_url).trim() : null,
    action_type: action ? String(form.action_type) : null,
    action_payload:
      action && form.action_type === "send_to_campaign"
        ? campaignTransferTargetId(form.action_payload)
        : action && ["show_text", "show_html"].includes(String(form.action_type))
          ? String(form.action_payload ?? "")
          : null,
    offer_id: landings ? form.offer_id || null : null,
    landing_id: landings ? form.landing_id || null : null,
    offer_selection: form.offer_selection === "after_click" ? "after_click" : "before_click",
    rows: landings ? rows : [],
    landing_offer_mode: independent ? "independent" : "paired",
    landing_pool: independent ? flowPoolPayload(pools!.landingPool, "landing_id") : [],
    offer_pool: independent ? flowPoolPayload(pools!.offerPool, "offer_id") : [],
    ...(pools?.revision ? { schema_revision: pools.revision } : {}),
    ...(pools?.runtimeRevision ? { runtime_revision: pools.runtimeRevision } : {}),
  };
}
