// 指标告警评估引擎（Q3 #953/#929：#指标告警）：给定指标快照 + 规则，判定是否应触发告警。
// 纯函数、无 I/O、无副作用，供后续 cron 按规则评估（规则表与通知通道为后续切片）。
// 语义：ROI<阈值(亏损) / 转化骤降(当前<前值·(1-rate)) / 容量触顶(capUsed/capLimit≥ratio)。

export type AlarmMetric = "roi" | "conversionDrop" | "capHit";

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
