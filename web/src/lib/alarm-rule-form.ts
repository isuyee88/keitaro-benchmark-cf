// alarm-rule-form.ts —— #1547/#1185：告警规则客户端校验与后端 /api/admin/alarm-rules 同源。
// 后端约束：id ^[A-Za-z0-9:_-]{1,64}$；roi -1000..10000；conversionDrop 0.05..1；capHit 0.1..1；
// cooldownMs 60000..604800000（1..10080 分钟整数）；scopeType=account|campaign|offer；
// campaign/offer 需目标 id 或 '*'；capHit 不支持 campaign 作用域。ROI 阈值是比例（0.5 = 50%，UI 列表按 % 展示）。

export interface AlarmRuleFormResolver {
  (key: string, defaultValue: string, values?: Record<string, unknown>): string;
}

export type AlarmMetric = "roi" | "conversionDrop" | "capHit";
export type AlarmChannel = "feishu" | "console";
export type AlarmScopeType = "account" | "campaign" | "offer";

export const ALARM_RULE_ID_PATTERN = /^[A-Za-z0-9:_-]{1,64}$/;
export const ALARM_COOLDOWN_MIN_MINUTES = 1;
export const ALARM_COOLDOWN_MAX_MINUTES = 7 * 24 * 60;
/** 目标通配：campaign/offer 作用域下表示全部活跃目标。 */
export const ALARM_SCOPE_ALL = "*";
export const ALARM_SCOPE_TARGET_PATTERN = /^(?:\*|[A-Za-z0-9:_-]{1,64})$/;
export const ALARM_SCOPE_TYPES: readonly AlarmScopeType[] = ["account", "campaign", "offer"];

export interface AlarmRuleDraft {
  id: string;
  metric: AlarmMetric;
  channel: AlarmChannel;
  threshold: string;
  cooldownMin: string;
  /** 缺省 = account（兼容 #1185 之前的调用方/测试）。 */
  scopeType?: AlarmScopeType;
  /** campaign/offer 目标：具体 id 或 '*'（All）；account 忽略。 */
  scopeTarget?: string;
  /** 缺省 = true。 */
  enabled?: boolean;
}

export interface AlarmRuleFieldErrors {
  id: string | null;
  threshold: string | null;
  cooldown: string | null;
  scope: string | null;
}

export interface AlarmRuleValidation {
  ok: boolean;
  errors: AlarmRuleFieldErrors;
  payload: Record<string, unknown> | null;
}

/** 规则 DTO 的最小形状（列表展示/启用开关用，与 AlarmRulesSection 的 AlarmRuleDto 结构兼容）。 */
export interface AlarmRuleDtoLike {
  metric: AlarmMetric;
  channel: AlarmChannel;
  roiBelow?: number;
  conversionDropRate?: number;
  capRatio?: number;
  cooldownMs: number;
  scopeType?: string | null;
  campaignId?: string | null;
  offerId?: string | null;
}

export interface AlarmScopeFields {
  scopeType: AlarmScopeType;
  scopeTarget: string;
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

function translate(
  t: AlarmRuleFormResolver | undefined,
  key: string,
  fallback: string,
  values?: Record<string, unknown>,
): string {
  return t ? t(key, fallback, values) : fallback;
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

function scopeErrorFor(
  metric: AlarmMetric,
  scopeType: AlarmScopeType,
  rawTarget: string,
  t?: AlarmRuleFormResolver,
): string | null {
  if (scopeType === "account") return null;
  if (metric === "capHit" && scopeType === "campaign")
    return message(t, "scopeCampaignCapHit", "capHit is only supported for account or offer scope.");
  const target = rawTarget.trim();
  if (!target) return message(t, "scopeTargetRequired", "Choose a target campaign/offer, or All (*).");
  if (!ALARM_SCOPE_TARGET_PATTERN.test(target))
    return message(
      t,
      "scopeTargetPattern",
      "Target must be an existing ID or * (letters, digits, :, _, -; max 64 characters).",
    );
  return null;
}

/** 把规则（DTO 或已存规则）归一化为作用域字段；缺省/未知 → account（与后端/存储一致）。 */
export function alarmScopeFields(rule: {
  scopeType?: string | null;
  campaignId?: string | null;
  offerId?: string | null;
}): AlarmScopeFields {
  const scopeType: AlarmScopeType =
    rule.scopeType === "campaign" || rule.scopeType === "offer" ? rule.scopeType : "account";
  if (scopeType === "campaign") return { scopeType, scopeTarget: rule.campaignId ?? ALARM_SCOPE_ALL };
  if (scopeType === "offer") return { scopeType, scopeTarget: rule.offerId ?? ALARM_SCOPE_ALL };
  return { scopeType, scopeTarget: "" };
}

/** 列表展示的作用域文案：Account / Campaign: *. 全部活跃 / Offer: 7。 */
export function alarmScopeLabel(
  t: AlarmRuleFormResolver | undefined,
  rule: { scopeType?: string | null; campaignId?: string | null; offerId?: string | null },
): string {
  const { scopeType, scopeTarget } = alarmScopeFields(rule);
  const fallback = { account: "Account", campaign: "Campaign", offer: "Offer" }[scopeType];
  const base = translate(t, `settings.alarms.scope.${scopeType}`, fallback);
  if (scopeType === "account") return base;
  if (scopeTarget === ALARM_SCOPE_ALL) return `${base}: ${translate(t, "settings.alarms.scopeAllShort", "All")}`;
  return `${base}: ${scopeTarget}`;
}

/** ROI 阈值是比例（roiBelow）；列表/提示按 % 展示：-0.35 → -35。 */
export function formatRoiThresholdPercent(roiBelow: number): number {
  const pct = Math.round(roiBelow * 100);
  return Object.is(pct, -0) ? 0 : pct;
}

const METRIC_FALLBACK: Record<AlarmMetric, string> = {
  roi: "ROI below threshold (ratio; shown as %)",
  conversionDrop: "Conversion drop rate (0.05–1.0)",
  capHit: "Offer cap ratio (0.1–1.0)",
};

/** 指标选择器/列表展示文案（ROI 注明比例口径，避免把 0.5 误读成 0.5%）。 */
export function alarmMetricLabel(t: AlarmRuleFormResolver | undefined, metric: AlarmMetric): string {
  return translate(t, `settings.alarms.metric.${metric}`, METRIC_FALLBACK[metric]);
}

/** 列表阈值文案：ROI 的 roiBelow 是比例，展示时换算为 %（-0.35 → `< -35%`）。 */
export function alarmThresholdText(
  t: AlarmRuleFormResolver | undefined,
  rule: Pick<AlarmRuleDtoLike, "metric" | "roiBelow" | "conversionDropRate" | "capRatio">,
): string {
  if (rule.metric === "roi") {
    const value = formatRoiThresholdPercent(rule.roiBelow ?? 0);
    return translate(t, "settings.alarms.thresholdRoi", `< ${value}%`, { value });
  }
  if (rule.metric === "conversionDrop") {
    const value = Math.round((rule.conversionDropRate ?? 0.5) * 100);
    return translate(t, "settings.alarms.thresholdDrop", `drop ≥ ${value}%`, { value });
  }
  const value = Math.round((rule.capRatio ?? 1) * 100);
  return translate(t, "settings.alarms.thresholdCap", `usage ≥ ${value}%`, { value });
}

/** 构造 PUT payload（与 zod schema 同源；account 不带 campaignId/offerId）。 */
export function buildAlarmRulePayload(draft: AlarmRuleDraft): Record<string, unknown> {
  const scopeType = draft.scopeType ?? "account";
  const target = (draft.scopeTarget ?? "").trim();
  const threshold = Number(draft.threshold.trim());
  const base: Record<string, unknown> = {
    metric: draft.metric,
    channel: draft.channel,
    cooldownMs: Number(draft.cooldownMin.trim()) * 60_000,
    scopeType,
    enabled: draft.enabled ?? true,
  };
  if (scopeType === "campaign") base.campaignId = target;
  if (scopeType === "offer") base.offerId = target;
  if (draft.metric === "roi") return { ...base, roiBelow: threshold };
  if (draft.metric === "conversionDrop") return { ...base, conversionDropRate: threshold };
  return { ...base, capRatio: threshold };
}

/** 启用/停用开关的完整 PUT payload：保留阈值与作用域，只翻 enabled（后端 PUT 为整条替换）。 */
export function alarmRuleTogglePayload(rule: AlarmRuleDtoLike, enabled: boolean): Record<string, unknown> {
  const scope = alarmScopeFields(rule);
  const base: Record<string, unknown> = {
    metric: rule.metric,
    channel: rule.channel,
    cooldownMs: rule.cooldownMs,
    scopeType: scope.scopeType,
    enabled,
  };
  if (scope.scopeType === "campaign") base.campaignId = scope.scopeTarget;
  if (scope.scopeType === "offer") base.offerId = scope.scopeTarget;
  if (rule.metric === "roi") base.roiBelow = rule.roiBelow;
  else if (rule.metric === "conversionDrop") base.conversionDropRate = rule.conversionDropRate;
  else base.capRatio = rule.capRatio;
  return base;
}

export function validateAlarmRuleDraft(draft: AlarmRuleDraft, t?: AlarmRuleFormResolver): AlarmRuleValidation {
  const scopeType = draft.scopeType ?? "account";
  const errors: AlarmRuleFieldErrors = {
    id: idErrorFor(draft.id, t),
    threshold: thresholdErrorFor(draft.metric, draft.threshold, t),
    cooldown: cooldownErrorFor(draft.cooldownMin, t),
    scope: scopeErrorFor(draft.metric, scopeType, draft.scopeTarget ?? "", t),
  };
  const ok = errors.id === null && errors.threshold === null && errors.cooldown === null && errors.scope === null;
  return { ok, errors, payload: ok ? buildAlarmRulePayload(draft) : null };
}
