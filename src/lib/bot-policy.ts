// bot-policy.ts —— Task 9：Campaign 级 bot 策略判定纯函数。
// 输入 campaign 快照的 bot_policy / bot_min_verdict 与 Task 5 的影子 verdict，
// 输出统一决策（action/matched/reason）。策略执行与审计动作留在 click.ts，
// 本模块只做判定、不读写任何存储、不抛错。
//
// 语义（用户批准的优先级偏离：confirmed/suspected 动作先于 uniqueness/flow）：
//  - forwarded（Click API 断言访客 IP）永不命中——转发服务器的 TLS/UA 不代表访客，直接 off；
//  - policy off/tag 不做行为改变（tag 仍走原路径，只靠 AE 影子观察）；
//  - verdict 低于 minVerdict（confirmed > suspected > unknown）→ off；
//  - 其余返回 policy 原样，matched=true。
import type { BotVerdict } from "./bot-evidence";

export type BotAction = "off" | "tag" | "block" | "redirect" | "404";

export interface BotPolicyDecision {
  action: BotAction;
  matched: boolean;
  reason: "forwarded" | "below_threshold" | "no_policy" | "matched";
}

const VERDICT_RANK: Record<BotVerdict, number> = {
  confirmed: 2,
  suspected: 1,
  unknown: 0,
};

export function decideBotAction(input: {
  policy: BotAction;
  minVerdict: "confirmed" | "suspected";
  verdict: BotVerdict;
  forwarded: boolean;
}): BotPolicyDecision {
  if (input.forwarded) return { action: "off", matched: false, reason: "forwarded" };
  if (input.policy === "off" || input.policy === "tag") return { action: "off", matched: false, reason: "no_policy" };
  if (VERDICT_RANK[input.verdict] < VERDICT_RANK[input.minVerdict]) {
    return { action: "off", matched: false, reason: "below_threshold" };
  }
  return { action: input.policy, matched: true, reason: "matched" };
}
