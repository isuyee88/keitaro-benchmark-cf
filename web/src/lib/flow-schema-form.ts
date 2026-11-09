import {
  FLOW_ACTION_TYPES,
  inspectFlowSchema,
  validFlowDirectUrl,
  type FlowSchemaMode,
} from "../../../shared/flow-schema";

type SchemaForm = Record<string, unknown>;

export function flowSchemaFormMode(form: SchemaForm, rows: readonly unknown[]): FlowSchemaMode | null {
  const schema = inspectFlowSchema({
    directUrl: String(form.direct_url ?? ""),
    actionType: String(form.action_type ?? ""),
    rows,
  });
  return schema.conflicts ? null : schema.mode;
}

export function flowSchemaFormError(mode: FlowSchemaMode | null, form: SchemaForm, requestUrl?: string): string {
  if (mode === null) return "Choose a Schema mode to resolve the conflicting targets before saving.";
  if (mode === "direct" && !validFlowDirectUrl(String(form.direct_url ?? ""), requestUrl))
    return "Enter a valid HTTPS Direct URL on another host, without credentials.";
  if (mode === "action" && !FLOW_ACTION_TYPES.some((type) => type === form.action_type))
    return "Choose an Action before saving.";
  return "";
}

/** Switching tabs/modes preserves the draft. An explicit mode choice controls the saved targets. */
export function flowSchemaPayload(form: SchemaForm, rows: readonly unknown[], mode: FlowSchemaMode | null) {
  const error = flowSchemaFormError(mode, form);
  if (error) throw new Error(error);
  const landings = mode === "landings";
  const action = mode === "action";
  return {
    direct_url: mode === "direct" ? String(form.direct_url).trim() : null,
    action_type: action ? String(form.action_type) : null,
    action_payload:
      action && ["show_text", "show_html"].includes(String(form.action_type))
        ? String(form.action_payload ?? "")
        : null,
    offer_id: landings ? form.offer_id || null : null,
    landing_id: landings ? form.landing_id || null : null,
    offer_selection: form.offer_selection === "after_click" ? "after_click" : "before_click",
    rows: landings ? rows : [],
  };
}
