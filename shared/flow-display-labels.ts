/** Display labels do not alter the persisted Action or Monitoring enum values. */
export const FLOW_ACTION_LABELS = Object.freeze({
  show_text: "Show as text",
  show_html: "Show as HTML",
  show_404: "404 NotFound",
  do_nothing: "Do nothing",
  send_to_campaign: "Send to campaign",
});

export const MONITORING_CONDITION_LABELS = Object.freeze({
  not_respond: "Does not respond",
  url_is_down: "URL is down (legacy)",
  contains: "Contains",
  not_contains: "Not contains",
  av_detected: "Antivirus detected",
  always: "Always",
});

export const MONITORING_ACTION_LABELS = Object.freeze({
  disable_flow: "Disable flow",
  do_nothing: "Do nothing",
  replace_direct_url: "Replace to",
  grab_from_page: "Grab from page",
  webhook: "Webhook",
});

function enumLabel(labels: Readonly<Record<string, string>>, value: string): string {
  if (!value) return "Not selected";
  return Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : `${value} (unknown)`;
}

export const schemaActionLabel = (value: string): string => enumLabel(FLOW_ACTION_LABELS, value);
export const monitoringConditionLabel = (value: string): string => enumLabel(MONITORING_CONDITION_LABELS, value);
export const monitoringActionLabel = (value: string): string => enumLabel(MONITORING_ACTION_LABELS, value);
