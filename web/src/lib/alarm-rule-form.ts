// alarm-rule-form.ts —— #1547：告警规则客户端校验与后端 /api/admin/alarm-rules 同源。
// 后端约束：id ^[A-Za-z0-9:_-]{1,64}$；roi -1000..10000；conversionDrop 0.05..1；capHit 0.1..1；
// cooldownMs 60000..604800000（1..10080 分钟整数）。

export interface AlarmRuleFormResolver {
  (key: string, defaultValue: string, values?: Record<string, unknown>): string;
}

export type AlarmMetric = "roi" | "conversionDrop" | "capHit";
export type AlarmChannel = "feishu" | "console";

export const ALARM_RULE_ID_PATTERN = /^[A-Za-z0-9:_-]{1,64}$/;
export const ALARM_COOLDOWN_MIN_MINUTES = 1;
export const ALARM_COOLDOWN_MAX_MINUTES = 7 * 24 * 60;

export interface AlarmRuleDraft {
  id: string;
  metric: AlarmMetric;
  channel: AlarmChannel;
  threshold: string;
  cooldownMin: string;
}

export interface AlarmRuleFieldErrors {
  id: string | null;
  threshold: string | null;
  cooldown: string | null;
}

export interface AlarmRuleValidation {
  ok: boolean;
  errors: AlarmRuleFieldErrors;
  payload: Record<string, unknown> | null;
}

const THRESHOLD_RANGE: Record<AlarmMetric, { min: number; max: number; label: string; metric: AlarmMetric }> = {
  roi: { min: -1000, max: 10000, label: "ROI threshold", metric: "roi" },
  conversionDrop: { min: 0.05, max: 1, label: "Conversion drop rate", metric: "conversionDrop" },
  capHit: { min: 0.1, max: 1, label: "Offer cap ratio", metric: "capHit" },
};

function message(
  t: AlarmRuleFormResolver | undefined,
  key: string,
  fallback: string,
  values?: Record<string, unknown>,
): string {
  return t ? t(`alarmRuleForm.${key}`, fallback, values) : fallback;
}

function idErrorFor(raw: string, t?: AlarmRuleFormResolver): string | null {
  const id = raw.trim();
  if (!id) return message(t, "idRequired", "Rule ID is required.");
  if (!ALARM_RULE_ID_PATTERN.test(id))
    return message(t, "idPattern", "Rule ID may only use letters, digits, :, _, - (max 64 characters).");
  return null;
}

function thresholdErrorFor(metric: AlarmMetric, raw: string, t?: AlarmRuleFormResolver): string | null {
  const range = THRESHOLD_RANGE[metric];
  const label = message(t, `metric.${range.metric}`, range.label);
  const values = { label, min: range.min, max: range.max };
  const text = raw.trim();
  const value = text === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(value))
    return message(
      t,
      "thresholdNumber",
      `${range.label} must be a number between ${range.min} and ${range.max}.`,
      values,
    );
  if (value < range.min || value > range.max)
    return message(t, "thresholdRange", `${range.label} must be between ${range.min} and ${range.max}.`, values);
  return null;
}

function cooldownErrorFor(raw: string, t?: AlarmRuleFormResolver): string | null {
  const text = raw.trim();
  const value = text === "" ? Number.NaN : Number(text);
  const inRange =
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= ALARM_COOLDOWN_MIN_MINUTES &&
    value <= ALARM_COOLDOWN_MAX_MINUTES;
  if (inRange) return null;
  return message(
    t,
    "cooldownRange",
    `Cooldown must be a whole number of minutes between ${ALARM_COOLDOWN_MIN_MINUTES} and ${ALARM_COOLDOWN_MAX_MINUTES} (7 days).`,
    { min: ALARM_COOLDOWN_MIN_MINUTES, max: ALARM_COOLDOWN_MAX_MINUTES },
  );
}

function buildAlarmPayload(draft: AlarmRuleDraft): Record<string, unknown> {
  const threshold = Number(draft.threshold.trim());
  const base = {
    metric: draft.metric,
    channel: draft.channel,
    cooldownMs: Number(draft.cooldownMin.trim()) * 60_000,
  };
  if (draft.metric === "roi") return { ...base, roiBelow: threshold };
  if (draft.metric === "conversionDrop") return { ...base, conversionDropRate: threshold };
  return { ...base, capRatio: threshold };
}

export function validateAlarmRuleDraft(draft: AlarmRuleDraft, t?: AlarmRuleFormResolver): AlarmRuleValidation {
  const errors: AlarmRuleFieldErrors = {
    id: idErrorFor(draft.id, t),
    threshold: thresholdErrorFor(draft.metric, draft.threshold, t),
    cooldown: cooldownErrorFor(draft.cooldownMin, t),
  };
  const ok = errors.id === null && errors.threshold === null && errors.cooldown === null;
  return { ok, errors, payload: ok ? buildAlarmPayload(draft) : null };
}
