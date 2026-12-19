// alarm-cooldown.ts —— #953/#954 + #1185 D4 F4：告警冷却（上次触发时刻）的 KV 持久化。
// 冷却必须读取「新鲜」，故用 infra/cache 的裸 KV 读穿 readKvJson/writeKvJson（不走 TTL 分层缓存）。
// #1185：冷却键按「规则 + 目标」隔离：`alarm:cooldown:<ruleId>:<scopeType>:<scopeId>`，
// 通配规则下 Campaign A 触发不会抑制 Campaign B（迁移前的 `alarm:cooldown:<ruleId>` 旧键不再读取，
// 升级后每规则至多多触发一次通知）。
import { readKvJson, writeKvJson, type KvLike } from "../infra/cache";
import { alarmCooldownKey, type AlarmTarget } from "./alarm-rules";

const kvKey = (ruleId: string, target: AlarmTarget): string => `alarm:cooldown:${alarmCooldownKey(ruleId, target)}`;

export interface AlarmCooldownStore {
  /** 该规则+目标上次触发时刻（ms）；0 / 缺失 / 非法 = 从未触发。 */
  read(ruleId: string, target: AlarmTarget): Promise<number>;
  /** 记录该规则+目标本次触发时刻（ms）。 */
  save(ruleId: string, target: AlarmTarget, atMs: number): Promise<void>;
}

/**
 * 基于 KVNamespace 的冷却存取。kv 为空（离线单测 / 未绑定）时 read 返 0、save 为空操作。
 */
export function createKvAlarmCooldown(kv: KvLike | undefined | null): AlarmCooldownStore {
  return {
    async read(ruleId, target) {
      if (!kv) return 0;
      const value = await readKvJson<number>(kv, kvKey(ruleId, target));
      return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
    },
    async save(ruleId, target, atMs) {
      if (!kv) return;
      await writeKvJson(kv, kvKey(ruleId, target), atMs);
    },
  };
}
