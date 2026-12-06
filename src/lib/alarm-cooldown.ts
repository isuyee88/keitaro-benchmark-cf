// alarm-cooldown.ts —— #953/#954：告警冷却（上次触发时刻）的 KV 持久化（AlarmRuntime 的 read/save 冷却半段）。
// 冷却必须读取「新鲜」，故用 infra/cache 的裸 KV 读穿 readKvJson/writeKvJson（不走 TTL 分层缓存）。
import { readKvJson, writeKvJson, type KvLike } from "../infra/cache";

const kvKey = (ruleId: string): string => `alarm:cooldown:${ruleId}`;

export interface AlarmCooldownStore {
  /** 该规则上次触发时刻（ms）；0 / 缺失 / 非法 = 从未触发。 */
  read(ruleId: string): Promise<number>;
  /** 记录该规则本次触发时刻（ms）。 */
  save(ruleId: string, atMs: number): Promise<void>;
}

/**
 * 基于 KVNamespace 的冷却存取。kv 为空（离线单测 / 未绑定）时 read 返 0、save 为空操作。
 */
export function createKvAlarmCooldown(kv: KvLike | undefined | null): AlarmCooldownStore {
  return {
    async read(ruleId) {
      if (!kv) return 0;
      const value = await readKvJson<number>(kv, kvKey(ruleId));
      return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
    },
    async save(ruleId, atMs) {
      if (!kv) return;
      await writeKvJson(kv, kvKey(ruleId), atMs);
    },
  };
}
