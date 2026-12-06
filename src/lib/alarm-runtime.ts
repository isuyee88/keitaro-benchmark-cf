// alarm-runtime.ts —— #953/#954：composite `AlarmRuntime`（AlarmRuntime.loadMetrics 等 5 口的真实实现）。
// 把 store(读规则) / metrics(转化骤降 + ROI) / KV 冷却 / 飞书发送 组装成 AlarmRuntime，供 runAlarmEvaluation 使用，
// 也即 `scheduled` cron handler 只需创建本 runtime 后调用 runAlarmEvaluation 即可。cap 规则（需目标 offer 作用域）暂时返回 null。
import type { AlarmMetricsView, AlarmRule } from "./alarm-rules";
import type { AlarmRuntime } from "./alarm-cron";
import { loadConversionDropMetric, loadRoiMetric } from "./alarm-metrics";
import { createKvAlarmCooldown } from "./alarm-cooldown";
import { sendFeishuAlarmCard } from "./feishu-alarm";
import type { DbLike } from "../infra/db";
import type { KvLike } from "../infra/cache";

export interface AlarmRuntimeDeps {
  db: DbLike;
  kv: KvLike | undefined | null;
  /** 读取待评估的启用规则（来自 alarm-rules-store）。 */
  listRules(): Promise<AlarmRule[]>;
  /** 飞书 webhook URL（空/null 则不发送，仅用于通知中心 admin_logs 落痕）。 */
  feishuWebhook: string | null | undefined;
  /** 近窗口点击成本（AE）；不可用返回 null。 */
  cost(): Promise<number | null>;
  /** 供测试注入 fetch。 */
  fetchImpl?: typeof fetch;
}

export function createAlarmRuntime(deps: AlarmRuntimeDeps): AlarmRuntime {
  const cooldown = createKvAlarmCooldown(deps.kv);
  return {
    listRules: deps.listRules,
    async loadMetrics(rule): Promise<AlarmMetricsView | null> {
      if (rule.metric === "conversionDrop") {
        const m = await loadConversionDropMetric(deps.db);
        return m ? { roi: null, conversions: m, capUsed: null, capLimit: null } : null;
      }
      if (rule.metric === "roi") {
        const m = await loadRoiMetric(deps.db, await deps.cost());
        return m.roi == null ? null : { roi: m.roi, conversions: null, capUsed: null, capLimit: null };
      }
      // capHit：需目标 offer 作用域（规则暂无 offer 维度，留待后续）
      return null;
    },
    readCooldown: cooldown.read,
    saveCooldown: cooldown.save,
    async send(card) {
      if (deps.feishuWebhook) await sendFeishuAlarmCard(deps.feishuWebhook, card, deps.fetchImpl);
    },
  };
}
