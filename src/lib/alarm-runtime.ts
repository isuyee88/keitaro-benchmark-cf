// alarm-runtime.ts —— #953/#954 + #1185 D4 F4：composite `AlarmRuntime` 的真实实现。
// 把 store(读规则) / metrics(转化骤降 + ROI + capHit，按作用域) / KV 冷却(按目标) / 飞书发送 组装成 AlarmRuntime，
// 供 runAlarmEvaluation 使用，也即 `scheduled` cron handler 只需创建本 runtime 后调用 runAlarmEvaluation 即可。
// 作用域：account=当前账户级口径；campaign/offer=按目标过滤 D1 + AE 成本；通配 '*'=按 DB 展开有界活跃目标。
// 归档/缺失目标跳过；capHit 仅 offer + legacy account（campaign 作用域防御性跳过）。
import {
  ALARM_ACCOUNT_SCOPE_ID,
  ALARM_WILDCARD,
  ALARM_WILDCARD_LIMIT,
  alarmScopeOf,
  alarmTargetFor,
  type AlarmMetricsView,
  type AlarmRule,
  type AlarmScopeType,
  type AlarmTarget,
} from "./alarm-rules";
import type { AlarmRuntime } from "./alarm-cron";
import { loadCapHitMetric, loadConversionDropMetric, loadRoiMetric, type ClickCostFilter } from "./alarm-metrics";
import { alarmScopeTargetExists, listActiveAlarmScopeTargets } from "./alarm-rules-store";
import { createKvAlarmCooldown } from "./alarm-cooldown";
import { sendFeishuAlarmCard } from "./feishu-alarm";
import { batchInsertAdminLogs } from "./admin-logs";
import type { DbLike } from "../infra/db";
import type { KvLike } from "../infra/cache";

export type AlarmCostScope = ClickCostFilter;

export interface AlarmRuntimeDeps {
  db: DbLike;
  kv: KvLike | undefined | null;
  /** 读取待评估的启用规则（来自 alarm-rules-store）。 */
  listRules(): Promise<AlarmRule[]>;
  /** 飞书 webhook URL（空/null 则不发送，仅用于通知中心 admin_logs 落痕）。 */
  feishuWebhook: string | null | undefined;
  /** 近窗口点击成本（AE），按目标过滤；不可用返回 null。account / 无过滤 = 全账户。 */
  cost(scope?: AlarmCostScope): Promise<number | null>;
  /** 当前时刻（ms；默认 Date.now）。测试可注入以固定 24h 窗口。 */
  now?: () => number;
  /** 供测试注入 fetch。 */
  fetchImpl?: typeof fetch;
}

function costScopeFor(target: AlarmTarget): AlarmCostScope | undefined {
  if (target.scopeType === "campaign") return { campaignId: target.scopeId };
  if (target.scopeType === "offer") return { offerId: target.scopeId };
  return undefined;
}

/** 通配展开触达硬上限的观测信号（仅前 N 个活跃目标会被评估；避免静默截断）。 */
function warnWildcardTruncated(ruleId: string, scopeType: AlarmScopeType, evaluated: number): void {
  console.warn(
    JSON.stringify({
      event: "alarm-wildcard-truncated",
      ruleId,
      scopeType,
      evaluated,
      limit: ALARM_WILDCARD_LIMIT,
    }),
  );
}

export function createAlarmRuntime(deps: AlarmRuntimeDeps): AlarmRuntime {
  const cooldown = createKvAlarmCooldown(deps.kv);
  const now = (): number => (deps.now ? deps.now() : Date.now());
  // 每目标 AE 成本缓存（同一轮 cron 内同一目标的 ROI 规则只查一次 AE；runtime 每次 cron 运行新建）。
  const costCache = new Map<string, Promise<number | null>>();
  const costFor = (target: AlarmTarget): Promise<number | null> => {
    const key = `${target.scopeType}:${target.scopeId}`;
    let pending = costCache.get(key);
    if (!pending) {
      pending = deps.cost(costScopeFor(target)).catch(() => null);
      costCache.set(key, pending);
    }
    return pending;
  };

  return {
    listRules: deps.listRules,
    async resolveTargets(rule): Promise<AlarmTarget[]> {
      const scope = alarmScopeOf(rule);
      if (scope.scopeType === "account") return [alarmTargetFor("account", ALARM_ACCOUNT_SCOPE_ID)];
      // capHit 不支持 campaign 作用域（API 已拒绝；运行时防御性跳过）。
      if (rule.metric === "capHit" && scope.scopeType === "campaign") return [];
      if (scope.scopeId !== ALARM_WILDCARD) {
        const exists = await alarmScopeTargetExists(deps.db, scope.scopeType, scope.scopeId);
        return exists ? [alarmTargetFor(scope.scopeType, scope.scopeId)] : [];
      }
      const ids = await listActiveAlarmScopeTargets(deps.db, scope.scopeType, ALARM_WILDCARD_LIMIT);
      if (ids.length >= ALARM_WILDCARD_LIMIT) warnWildcardTruncated(rule.id, scope.scopeType, ids.length);
      return ids.map((id) => alarmTargetFor(scope.scopeType, id));
    },
    async loadMetrics(rule, target): Promise<AlarmMetricsView | null> {
      const scope = { scopeType: target.scopeType, scopeId: target.scopeId };
      if (rule.metric === "conversionDrop") {
        const m = await loadConversionDropMetric(deps.db, now(), undefined, scope);
        return m ? { roi: null, conversions: m, capUsed: null, capLimit: null } : null;
      }
      if (rule.metric === "roi") {
        const m = await loadRoiMetric(deps.db, await costFor(target), now(), undefined, scope);
        return m.roi == null ? null : { roi: m.roi, conversions: null, capUsed: null, capLimit: null };
      }
      if (rule.metric === "capHit") {
        if (target.scopeType === "campaign") return null;
        const m =
          target.scopeType === "offer"
            ? await loadCapHitMetric(deps.db, target.scopeId)
            : await loadCapHitMetric(deps.db);
        return m ? { roi: null, conversions: null, capUsed: m.capUsed, capLimit: m.capLimit } : null;
      }
      return null;
    },
    readCooldown: cooldown.read,
    saveCooldown: cooldown.save,
    async send(card) {
      if (!deps.feishuWebhook) return true;
      return sendFeishuAlarmCard(deps.feishuWebhook, card, deps.fetchImpl);
    },
    async onDeliveryFailed(fires) {
      await batchInsertAdminLogs(
        deps.db as never,
        fires.map((f) => ({
          category: "alarm",
          entityType: "alarm_rule",
          entityId: f.ruleId,
          action: "delivery_failed",
          error: "feishu webhook delivery failed",
          metadata: JSON.stringify({
            metric: f.metric,
            message: f.message,
            scopeType: f.scopeType,
            scopeId: f.scopeId,
            targetLabel: f.targetLabel,
          }),
        })),
      );
    },
  };
}
