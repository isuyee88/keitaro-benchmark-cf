// 指标告警评估引擎（Q3 #953/#929：#指标告警）：给定指标快照 + 规则，判定是否应触发告警。
// 纯函数、无 I/O、无副作用，供后续 cron 按规则评估（规则表与通知通道为后续切片）。
// 语义：ROI<阈值(亏损) / 转化骤降(当前<前值·(1-rate)) / 容量触顶(capUsed/capLimit≥ratio)。

export type AlarmMetric = "roi" | "conversionDrop" | "capHit";

/** #1185 D4 F4：规则作用域。account=账户级聚合（历史行为）；campaign/offer=按目标过滤。 */
export type AlarmScopeType = "account" | "campaign" | "offer";

export const ALARM_SCOPE_TYPES: readonly AlarmScopeType[] = ["account", "campaign", "offer"];
/** 目标通配符：campaign/offer 作用域下展开为有界活跃目标。 */
export const ALARM_WILDCARD = "*";
/** 通配规则单轮最多展开的目标数（有界迭代，防目标爆炸拖垮 5 分钟 cron）。 */
export const ALARM_WILDCARD_LIMIT = 50;
/** account 作用域的规范 scopeId（冷却键 `ruleId:scopeType:scopeId` 的第三段）。 */
export const ALARM_ACCOUNT_SCOPE_ID = "account";

export interface AlarmRule {
  id: string;
  metric: AlarmMetric;
  channel: "feishu" | "console";
  /** roi 判定：view.roi < roiBelow 触发（如 0 = 亏损） */
  roiBelow?: number;
  /** 转化骤降判定：current < previous * (1 - conversionDropRate) 触发 */
  conversionDropRate?: number;
  /** 容量触顶判定：capUsed / capLimit >= capRatio 触发（默认 ratio 为 1 = 打满） */
  capRatio?: number;
  /** 触发冷却（ms）：冷却期内不重复告警 */
  cooldownMs: number;
  /** 作用域；缺省 = account（兼容 0094 之前写入/评估的规则）。 */
  scopeType?: AlarmScopeType;
  /** scopeType='campaign' 时的目标 campaign id 或 '*'（全部活跃 campaign）。 */
  campaignId?: string;
  /** scopeType='offer' 时的目标 offer id 或 '*'（全部活跃 offer）。 */
  offerId?: string;
  /** 是否启用（管理/存储面使用；评估引擎不读取）。缺省按启用处理。 */
  enabled?: boolean;
}

/** 作用域定位：account → scopeId='account'；campaign/offer → 目标 id 或 '*'。 */
export interface AlarmScope {
  scopeType: AlarmScopeType;
  scopeId: string;
}

/** 展开后的单个评估目标（通配规则会展开成多个目标）。 */
export interface AlarmTarget extends AlarmScope {
  /** 告警文案 / admin_logs / 飞书展示用的可读目标名（如 "Campaign 42"、"Offer 7"）。 */
  label: string;
}

export interface AlarmMetricsView {
  /** 目标 ROI（负数为亏损）；null=该指标不可用 */
  roi: number | null;
  conversions: { current: number; previous: number } | null;
  capUsed: number | null;
  capLimit: number | null;
}

export interface AlarmState {
  /** 上次触发时刻；0=从未触发 */
  lastFiredAt: number;
}

export interface AlarmFire {
  ruleId: string;
  metric: AlarmMetric;
  message: string;
  /** 触发目标的作用域与 id（由 runAlarmEvaluation 从评估目标附加）。 */
  scopeType?: AlarmScopeType;
  scopeId?: string;
  targetLabel?: string;
}

/** 归一化规则作用域：缺省/未知 → account；campaign/offer 缺目标时按通配 '*' 处理。 */
export function alarmScopeOf(rule: Pick<AlarmRule, "scopeType" | "campaignId" | "offerId">): AlarmScope {
  const scopeType = ALARM_SCOPE_TYPES.includes(rule.scopeType as AlarmScopeType)
    ? (rule.scopeType as AlarmScopeType)
    : "account";
  if (scopeType === "campaign") {
    return { scopeType, scopeId: (rule.campaignId ?? "").trim() || ALARM_WILDCARD };
  }
  if (scopeType === "offer") {
    return { scopeType, scopeId: (rule.offerId ?? "").trim() || ALARM_WILDCARD };
  }
  return { scopeType: "account", scopeId: ALARM_ACCOUNT_SCOPE_ID };
}

/** 可读目标名（与 locale 无关，供告警消息/日志/飞书使用）。 */
export function alarmTargetLabel(scopeType: AlarmScopeType, scopeId: string): string {
  if (scopeType === "campaign") return `Campaign ${scopeId}`;
  if (scopeType === "offer") return `Offer ${scopeId}`;
  return "Account";
}

export function alarmTargetFor(scopeType: AlarmScopeType, scopeId: string): AlarmTarget {
  return { scopeType, scopeId, label: alarmTargetLabel(scopeType, scopeId) };
}

/**
 * 冷却键（不含 `alarm:cooldown:` 前缀）：`ruleId:scopeType:scopeId`。
 * 每个目标独立冷却——通配规则下 Campaign A 触发不抑制 Campaign B。
 */
export function alarmCooldownKey(ruleId: string, target: Pick<AlarmTarget, "scopeType" | "scopeId">): string {
  return `${ruleId}:${target.scopeType}:${target.scopeId}`;
}

/**
 * 非通配规则的静态目标：account/具体 campaign/具体 offer → 单目标数组；
 * 通配 `'*'` → null（需运行时按 DB 展开有界活跃目标）。
 */
export function staticAlarmTargets(rule: AlarmRule): AlarmTarget[] | null {
  const scope = alarmScopeOf(rule);
  if (scope.scopeType === "account") return [alarmTargetFor("account", ALARM_ACCOUNT_SCOPE_ID)];
  if (scope.scopeId === ALARM_WILDCARD) return null;
  return [alarmTargetFor(scope.scopeType, scope.scopeId)];
}

function evalFire(rule: AlarmRule, view: AlarmMetricsView): string | null {
  if (rule.metric === "roi") {
    if (rule.roiBelow == null || view.roi == null) return null;
    if (view.roi < rule.roiBelow) return `ROI ${view.roi} 低于阈值 ${rule.roiBelow}（亏损/不达标）`;
    return null;
  }
  if (rule.metric === "conversionDrop") {
    if (rule.conversionDropRate == null || !view.conversions) return null;
    const { current, previous } = view.conversions;
    if (current < previous * (1 - rule.conversionDropRate)) {
      const pct = Math.round((1 - current / previous) * 100);
      return `转化从 ${previous} 骤降至 ${current}（回落约 ${pct}%）`;
    }
    return null;
  }
  if (rule.metric === "capHit") {
    if (rule.capRatio == null || view.capUsed == null || view.capLimit == null || view.capLimit <= 0) return null;
    const used = view.capUsed / view.capLimit;
    if (used >= rule.capRatio) return `容量触顶 ${view.capUsed}/${view.capLimit}（已达 ${Math.round(used * 100)}%）`;
    return null;
  }
  return null;
}

/** 评估单条规则：满足触发条件且非冷却期 → 返回 AlarmFire，否则 null。 */
export function evaluateAlarmRule(
  rule: AlarmRule,
  view: AlarmMetricsView,
  state: AlarmState,
  nowMs = Date.now(),
): AlarmFire | null {
  if (state.lastFiredAt > 0 && nowMs - state.lastFiredAt < rule.cooldownMs) return null;
  const message = evalFire(rule, view);
  return message ? { ruleId: rule.id, metric: rule.metric, message } : null;
}

/** 批量评估（含 cooldown 推进的空 state 组装由调用方决定）。逐条不抛错；异常指标按不触发处理。 */
export function evaluateAlarmRules(
  rules: AlarmRule[],
  view: AlarmMetricsView,
  states: Record<string, AlarmState>,
  nowMs = Date.now(),
): AlarmFire[] {
  const fired: AlarmFire[] = [];
  for (const rule of rules) {
    try {
      const state = states[rule.id] ?? { lastFiredAt: 0 };
      const hit = evaluateAlarmRule(rule, view, state, nowMs);
      if (hit) fired.push(hit);
    } catch {
      /* 单条评估失败不阻断其它规则 */
    }
  }
  return fired;
}
