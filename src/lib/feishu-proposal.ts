/**
 * feishu-proposal.ts —— #985 提案飞书交互审批卡片生成器（纯函数 + webhook 发送）。
 * 把 optimization_proposals 的待审批提案格式化为飞书互动卡片，供人工审批止损/扩量动作。
 */
import type { ProposalDraft } from "./optimizer-engine";

export interface FeishuProposalCard {
  msg_type: "interactive";
  card: {
    config: { wide_screen_mode: boolean };
    header: { title: { tag: "plain_text"; content: string }; template: "blue" | "orange" };
    elements: Array<{ tag: "div"; text: { tag: "lark_md"; content: string } }>;
  };
}

function actionLabel(action: ProposalDraft["action"]): string {
  switch (action) {
    case "blacklist":
      return "拉黑止损";
    case "pause":
      return "暂停止损";
    case "scale_up":
      return "扩量加注";
    case "lower_bid":
      return "降价控制";
  }
}

export function buildFeishuProposalCard(
  proposals: ReadonlyArray<ProposalDraft & { id?: string }>,
  nowMs = Date.now(),
): FeishuProposalCard | null {
  if (proposals.length === 0) return null;
  const bj = new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
  const hasStopLoss = proposals.some((p) => p.action === "blacklist" || p.action === "pause");
  return {
    msg_type: "interactive",
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: "plain_text", content: `优化引擎待审批提案 ${proposals.length} 条（${bj} 北京时间）` },
        template: hasStopLoss ? "orange" : "blue",
      },
      elements: proposals.slice(0, 20).map((p) => ({
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**[${actionLabel(p.action)}]** Campaign #${p.campaignId} · ${p.targetType} \`${p.targetId}\`\n` +
            `${p.reason}（Clicks ${p.metrics.clicks} / Conv ${p.metrics.conversions} / ROI ${p.metrics.roi}%）`,
        },
      })),
    },
  };
}
