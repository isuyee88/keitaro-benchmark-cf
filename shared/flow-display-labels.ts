/**
 * @module shared/flow-display-labels
 * Display labels and select options for flow actions and monitoring conditions/actions.
 */
/** Display labels do not alter the persisted Action or Monitoring enum values. */
export type FlowEnumResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

/** English fallback labels for flow schema action types. */
export const FLOW_ACTION_LABELS = Object.freeze({
  show_text: "Show as text",
  show_html: "Show as HTML",
  show_404: "404 NotFound",
  do_nothing: "Do nothing",
  send_to_campaign: "Send to campaign",
});

/** English fallback labels for flow monitoring trigger conditions. */
export const MONITORING_CONDITION_LABELS = Object.freeze({
  not_respond: "Does not respond",
  url_is_down: "URL is down (legacy)",
  contains: "Contains",
  not_contains: "Not contains",
  av_detected: "Antivirus detected",
  always: "Always",
});

/** English fallback labels for flow monitoring remediation actions. */
export const MONITORING_ACTION_LABELS = Object.freeze({
  disable_flow: "Disable flow",
  do_nothing: "Do nothing",
  replace_direct_url: "Replace to",
  grab_from_page: "Grab from page",
  webhook: "Webhook",
});

function enumLabel(
  labels: Readonly<Record<string, string>>,
  value: string,
  t: FlowEnumResolver | undefined,
  keyPrefix: string,
): string {
  if (!value) return t ? t("flowEnum.notSelected", "Not selected") : "Not selected";
  if (Object.prototype.hasOwnProperty.call(labels, value)) {
    const fallback = labels[value];
    return t ? t(`${keyPrefix}.${value}`, fallback) : fallback;
  }
  const unknown = `${value} (unknown)`;
  return t ? t("flowEnum.unknown", unknown, { value }) : unknown;
}

/** Resolves a localized display label for a flow schema action. */
export const schemaActionLabel = (value: string, t?: FlowEnumResolver): string =>
  enumLabel(FLOW_ACTION_LABELS, value, t, "flowAction");
/** Resolves a localized display label for a monitoring condition. */
export const monitoringConditionLabel = (value: string, t?: FlowEnumResolver): string =>
  enumLabel(MONITORING_CONDITION_LABELS, value, t, "monitoringCondition");
/** Resolves a localized display label for a monitoring action. */
export const monitoringActionLabel = (value: string, t?: FlowEnumResolver): string =>
  enumLabel(MONITORING_ACTION_LABELS, value, t, "monitoringAction");

/** Select options keep the persisted enum values and localize only their labels. */
export function monitoringConditionOptions(t?: FlowEnumResolver): Array<{ value: string; label: string }> {
  return Object.keys(MONITORING_CONDITION_LABELS).map((value) => ({
    value,
    label: monitoringConditionLabel(value, t),
  }));
}

/**
 * Returns `{ value, label }` select options for flow monitoring actions.
 * @param t - Optional i18n label resolver.
 * @returns Array of monitoring action options.
 */
export function monitoringActionOptions(t?: FlowEnumResolver): Array<{ value: string; label: string }> {
  return Object.keys(MONITORING_ACTION_LABELS).map((value) => ({ value, label: monitoringActionLabel(value, t) }));
}
