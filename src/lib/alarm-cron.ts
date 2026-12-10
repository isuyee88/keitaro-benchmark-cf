// alarm-cron.ts —— #953/#954：定时告警评估的「编排核心」（cron 调度器调用的纯逻辑）。
// 它把 #1004 评估引擎 / #1005 规则库 / #1007 飞书卡片 串起来；真实数据/发送由调用方以 AlarmRuntime 注入，
// 本模块不触 D1/AE/网络 → 可完整单测。scheduled handler 只需组合真实 runtime 后调用 runAlarmEvaluation。
import { evaluateAlarmRule, type AlarmFire, type AlarmMetricsView, type AlarmRule } from "./alarm-rules";
import { buildFeishuAlarmCard } from "./feishu-alarm";

export interface AlarmRuntime {
  /** 读取待评估的（启用）规则（来自 alarm-rules-store）。 */
  listRules(): Promise<AlarmRule[]>;
  /** 为该规则加载指标快照；指标不可用返回 null（跳过该规则）。 */
  loadMetrics(rule: AlarmRule): Promise<AlarmMetricsView | null>;
  /** 读取该规则上次触发时刻（ms，0=从未）。 */
  readCooldown(ruleId: string): Promise<number>;
  /** 记录该规则本次触发时刻（ms）。 */
  saveCooldown(ruleId: string, firedAtMs: number): Promise<void>;
  /** 推送一张飞书卡片（由 buildFeishuAlarmCard 生成；仅在有告警时调用）。返回是否投递成功。 */
  send(card: NonNullable<ReturnType<typeof buildFeishuAlarmCard>>): Promise<boolean>;
  /** 投递失败时记录告警投递失败日志（可选）。 */
  onDeliveryFailed?(fires: AlarmFire[], nowMs: number): Promise<void>;
}

/**
 * 执行一轮告警评估：对每条规则加载指标 → 评估（含冷却）→ 汇总一条飞书卡片并发送。
 * 只有投递成功（或非 webhook 通道/无需推送）才写入 cooldown；投递失败时不写 cooldown 并调用 onDeliveryFailed。
 * 返回命中的告警列表（便于调用方记日志）。任何单条失败不阻断其它规则。
 */
export async function runAlarmEvaluation(runtime: AlarmRuntime, nowMs = Date.now()): Promise<AlarmFire[]> {
  const rules = await runtime.listRules();
  const fired: AlarmFire[] = [];
  for (const rule of rules) {
    try {
      const lastFiredAt = await runtime.readCooldown(rule.id);
      const view = await runtime.loadMetrics(rule);
      if (view == null) continue;
      const hit = evaluateAlarmRule(rule, view, { lastFiredAt }, nowMs);
      if (hit) fired.push(hit);
    } catch {
      /* 单条评估/取数失败不阻断其它规则 */
    }
  }
  const card = buildFeishuAlarmCard(fired, nowMs);
  if (card) {
    let delivered: boolean;
    try {
      delivered = await runtime.send(card);
    } catch {
      delivered = false;
    }
    if (delivered) {
      for (const hit of fired) {
        try {
          await runtime.saveCooldown(hit.ruleId, nowMs);
        } catch {
          /* 冷却写入失败不阻断 */
        }
      }
    } else {
      try {
        await runtime.onDeliveryFailed?.(fired, nowMs);
      } catch {
        /* 失败日志落痕出错不阻断 */
      }
      return [];
    }
  }
  return fired;
}
