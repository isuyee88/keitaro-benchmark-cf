// cron.ts —— Workers Cron 入口：每小时把 AE 点击汇总进 D1。
// 调度：wrangler.jsonc `triggers.crons`（UTC）。Cron 在整点后触发，汇总「最近 N 个完整小时」，
// 重算前几小时以吸收 AE 迟到数据（UPSERT 幂等，不会重复计数）。见 docs/m5-rollup-plan.md。
import type { Env } from "./types";
import { recentCompleteHours, runRollup } from "./lib/rollup";

/** 每次重算的完整小时数：当前小时不计；越大越能吸收迟到数据，但 AE 查询/ D1 写也越多。 */
export const ROLLUP_LOOKBACK_HOURS = 3;

export async function scheduled(controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
  const nowMs = controller.scheduledTime || Date.now();
  const hours = recentCompleteHours(nowMs, ROLLUP_LOOKBACK_HOURS);
  const results = await runRollup(env, hours);
  const failed = results.filter((r) => !r.ok);
  // 结构化日志：Cron Events / Workers Logs 可直接检索 event=rollup。
  console.log(
    JSON.stringify({
      event: "rollup",
      cron: controller.cron,
      at: new Date(nowMs).toISOString(),
      hours,
      rows: results.reduce((n, r) => n + r.rows, 0),
      failed: failed.length,
      results,
    }),
  );
}
