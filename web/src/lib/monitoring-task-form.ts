export const EMPTY_TASK_FORM = {
  target_type: "url",
  target_value: "",
  condition_type: "not_respond",
  condition_value: "",
  action_type: "disable_flow",
  action_value: "",
  alternative_urls: "",
  scan_page: false,
  interval_minutes: "15",
  state: "active",
};

export type MonitoringTaskForm = typeof EMPTY_TASK_FORM;

const TARGET_TYPES = ["url", "offer"];
const CONDITION_TYPES = ["url_is_down", "not_respond", "contains", "not_contains", "always", "av_detected"];
const ACTION_TYPES = ["disable_flow", "do_nothing", "replace_direct_url", "webhook", "grab_from_page"];
const TASK_STATES = ["active", "paused"];

export function taskToForm(task: {
  target_type: string;
  target_value: string;
  condition_type: string;
  condition_value: string | null;
  action_type: string;
  action_value: string | null;
  alternative_urls?: string;
  scan_page?: number;
  interval_minutes: number;
  state: string;
}): MonitoringTaskForm {
  return {
    target_type: task.target_type,
    target_value: task.target_value,
    condition_type: task.condition_type,
    condition_value: task.condition_value ?? "",
    action_type: task.action_type,
    action_value: task.action_value ?? "",
    alternative_urls: task.alternative_urls ?? "",
    scan_page: task.scan_page === 1,
    interval_minutes: String(task.interval_minutes),
    state: task.state,
  };
}

export function monitoringTaskPayload(form: MonitoringTaskForm) {
  const needsConditionValue = ["contains", "not_contains"].includes(form.condition_type);
  return {
    target_type: form.target_type,
    target_value: form.target_value.trim(),
    condition_type: form.condition_type,
    condition_value: needsConditionValue ? form.condition_value.trim() || null : null,
    action_type: form.action_type,
    action_value: ["disable_flow", "do_nothing"].includes(form.action_type) ? null : form.action_value.trim() || null,
    alternative_urls: form.alternative_urls
      .split(/\r?\n/)
      .map((url) => url.trim())
      .filter(Boolean)
      .join("\n"),
    scan_page: form.scan_page ? 1 : 0,
    interval_minutes: Number(form.interval_minutes),
    state: form.state,
  };
}

function validUrl(value: string, httpsOnly = false): boolean {
  try {
    const url = new URL(value);
    return (
      (httpsOnly ? url.protocol === "https:" : ["http:", "https:"].includes(url.protocol)) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

/** Immediate form feedback only; the API remains authoritative for public-network and runtime safety. */
export function monitoringTaskFormError(form: MonitoringTaskForm): string {
  if (!TARGET_TYPES.includes(form.target_type)) return "Choose a supported target type.";
  if (!CONDITION_TYPES.includes(form.condition_type)) return "Choose a supported condition.";
  if (!ACTION_TYPES.includes(form.action_type)) return "Choose a supported action.";
  if (!TASK_STATES.includes(form.state)) return "Choose a supported task state.";
  const task = monitoringTaskPayload(form);
  if (task.target_type === "url" && !validUrl(task.target_value))
    return "Enter an HTTP or HTTPS target URL without credentials.";
  if (task.target_type === "offer" && !/^[1-9]\d{0,14}$/.test(task.target_value)) return "Enter a positive Offer ID.";
  if (task.target_value.length > 2048) return "Target must be at most 2048 characters.";
  if (["contains", "not_contains"].includes(task.condition_type) && !task.condition_value)
    return "Enter the condition text.";
  if ((task.condition_value?.length ?? 0) > 1024) return "Condition text must be at most 1024 characters.";
  if (!Number.isInteger(task.interval_minutes) || task.interval_minutes < 1 || task.interval_minutes > 1440)
    return "Interval must be a whole number from 1 to 1440 minutes.";
  const alternatives = task.alternative_urls ? task.alternative_urls.split("\n") : [];
  if (!["disable_flow", "do_nothing"].includes(task.action_type)) {
    if (!task.action_value && !(task.action_type === "replace_direct_url" && alternatives.length))
      return "Enter the action URL or replacement alternatives.";
    if (task.action_value && !validUrl(task.action_value, task.action_type === "replace_direct_url"))
      return "Enter a valid action URL; replacement URLs must use HTTPS.";
    if ((task.action_value?.length ?? 0) > 2048) return "Action URL must be at most 2048 characters.";
  }
  if (
    task.alternative_urls.length > 32768 ||
    alternatives.length + (task.action_type === "replace_direct_url" && task.action_value ? 1 : 0) > 16 ||
    alternatives.some((url) => !validUrl(url, true))
  )
    return "Use at most 16 HTTPS replacement URLs, including the primary replacement.";
  return "";
}
