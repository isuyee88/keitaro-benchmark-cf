/**
 * placement-stop-loss-notify.ts —— 媒体位三层漏斗止损飞书互动审批/审计卡片构建与分桶派发。
 */
import { sendFeishuAlarmCard } from "./feishu-alarm";
import type { PlacementEvaluationMatch } from "./placement-stop-loss";
import type { RuleMode } from "./placement-stop-loss-store";

export interface FeishuPlacementCard {
  msg_type: "interactive";
  card: {
    config: { wide_screen_mode: boolean };
    header: { title: { tag: "plain_text"; content: string }; template: "red" | "orange" | "blue" };
    elements: Array<{ tag: "div"; text: { tag: "lark_md"; content: string } }>;
  };
}

/** 构建媒体位三层漏斗止损飞书互动审批/审计卡片。 */
export function buildFeishuPlacementCard(
  matches: readonly PlacementEvaluationMatch[],
  mode: RuleMode,
  nowMs = Date.now(),
): FeishuPlacementCard | null {
  if (matches.length === 0) return null;
  const bj = new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
  const hasL1 = matches.some((m) => m.tier === "L1");
  const modeLabel = mode === "auto" ? "已自动执行" : mode === "semi_auto" ? "待人工审批" : "Dry-Run 演练";
  return {
    msg_type: "interactive",
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: "plain_text", content: `媒体位止损 [${modeLabel}] ${matches.length} 项（${bj} 北京时间）` },
        template: hasL1 ? "red" : mode === "auto" ? "orange" : "blue",
      },
      elements: matches.slice(0, 20).map((m) => ({
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**[${m.tier} · ${m.action === "blacklist" ? "封禁" : "降价"}]** Campaign #${m.campaignId} · \`${m.siteId}\`\n` +
            `消耗 $${m.metrics.spend.toFixed(2)} | 点击 ${m.metrics.clicks} | 均停 ${(m.metrics.avgDwellMs / 1000).toFixed(1)}s | ` +
            `交互 ${(m.metrics.interactiveRate * 100).toFixed(1)}% | 到达#1 ${(m.metrics.scrollOffer1Rate * 100).toFixed(1)}% | LP CTR ${(m.metrics.lpCtr * 100).toFixed(1)}%\n` +
            `${m.reason}`,
        },
      })),
    },
  };
}

export async function notifyPlacementBuckets(
  webhookUrl: string | undefined,
  buckets: Map<RuleMode, PlacementEvaluationMatch[]>,
  nowMs: number,
  fetchImpl: typeof fetch,
): Promise<void> {
  if (!webhookUrl) return;
  for (const [mode, list] of buckets.entries()) {
    const card = buildFeishuPlacementCard(list, mode, nowMs);
    if (card) await sendFeishuAlarmCard(webhookUrl, card as never, fetchImpl);
  }
}
