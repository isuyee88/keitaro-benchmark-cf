/**
 * @module shared/landing-presets-interactive
 * Interactive funnel starter presets (Push Quiz & Leadgen Smart Form) split from
 * `landing-presets-data.ts` to keep each module within the 400-line ceiling.
 */
import type { ModularBlock } from "./landing-modular";
import { createDefaultBlock } from "./landing-block-defaults";
import type { BuiltinPreset } from "./landing-presets-data";

function blockWithMeta(
  type: ModularBlock["type"],
  id: string,
  meta: { label?: string; anchorId?: string; props?: Record<string, unknown> } = {},
): ModularBlock {
  const base = createDefaultBlock(type, id);
  return {
    ...base,
    label: meta.label ?? base.label,
    anchorId: meta.anchorId ?? base.anchorId,
    props: meta.props ? { ...base.props, ...meta.props } : base.props,
  };
}

/** Interactive quiz and multi-step leadgen presets included in BUILTIN_LANDING_PRESETS. */
export const INTERACTIVE_LANDING_PRESETS: readonly BuiltinPreset[] = [
  {
    id: "preset-push-quiz",
    name: "Push · 移动端互动微漏斗 Quiz 页",
    channel: "push",
    theme: "mobile-app",
    description: "零虚假倒计时/占位暗模式：信任披露头 + 15 秒问答匹配 + 真实反馈 + FAQ + 滚动后浮条",
    content: {
      theme: "mobile-app",
      blocks: [
        blockWithMeta("trust_header", "blk_1", {
          props: {
            brandName: "Mobile App Picker",
            updatedText: "Updated Dec 2026 · Independent Recommendation Guide",
            disclosureText:
              "Advertiser Disclosure: Independent recommendation quiz, not an official app store or brand page. We may earn a commission from partner links.",
          },
        }),
        blockWithMeta("hero", "blk_2", {
          label: "Start",
          anchorId: "start",
          props: {
            badge: "30-SECOND PLAN MATCHER",
            title: "Find the Right Plan for Your Device & Budget",
            subtitle:
              "Answer 3 quick questions to match the right tier by speed, devices, and budget—with transparent trial and renewal terms.",
            ctaText: "Start 3-Step Quiz ↓",
            ctaUrl: "#plan-quiz",
          },
        }),
        blockWithMeta("quiz", "blk_3", { label: "Quiz", anchorId: "plan-quiz" }),
        blockWithMeta("social_proof", "blk_4", { label: "Reviews", anchorId: "reviews" }),
        blockWithMeta("faq_accordion", "blk_5", { label: "FAQ", anchorId: "faq" }),
        blockWithMeta("compliance_footer", "blk_6", { label: "Legal", anchorId: "legal" }),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Top Matched Plan · Transparent Trial Terms",
        stickyBarPrice: "See Pricing",
        stickyBarCtaText: "View Match",
        stickyBarCtaUrl: "{target}",
        showAfterScroll: true,
        countdownEnabled: false,
        countdownText: "",
        countdownMinutes: 15,
        stickyTocEnabled: false,
      },
      tracking: { subIdParams: { subid: "{click_id}", sub1: "{block}" }, trackCtaClicks: true },
    },
  },
  {
    id: "preset-leadgen-smart-form",
    name: "Search/Leadgen · 智能多步报价表单页 (GDPR/FTC 合规)",
    channel: "search",
    theme: "minimal-bridge",
    description: "信任头 + 价值主张 + 方法论 + 多步计算器表单（含 GDPR 隐私勾选）+ 证言 + FAQ + 合规抽屉",
    content: {
      theme: "minimal-bridge",
      blocks: [
        blockWithMeta("trust_header", "blk_1", {
          props: {
            brandName: "Advisor Quote Hub",
            updatedText: "Updated Dec 2026 · Independent Quote & Comparison Tool",
            disclosureText:
              "Advertiser Disclosure: Independent quote estimation and partner matching service. Submitting a request connects you with verified providers; we may receive a referral fee.",
          },
        }),
        blockWithMeta("hero", "blk_2", {
          label: "Overview",
          anchorId: "overview",
          props: {
            badge: "2-STEP INTERACTIVE ESTIMATOR",
            title: "Estimate Your Custom Plan & Compare Verified Quotes",
            subtitle:
              "Answer two quick steps to model an illustrative budget scenario and compare transparent partner options.",
            ctaText: "Start 2-Step Estimator ↓",
            ctaUrl: "#smart-estimator",
          },
        }),
        blockWithMeta("methodology_author", "blk_3", { label: "Methodology", anchorId: "methodology" }),
        blockWithMeta("smart_form", "blk_4", { label: "Estimator", anchorId: "smart-estimator" }),
        blockWithMeta("social_proof", "blk_5", { label: "Reviews", anchorId: "reviews" }),
        blockWithMeta("faq_accordion", "blk_6", { label: "FAQ", anchorId: "faq" }),
        blockWithMeta("compliance_footer", "blk_7", { label: "Legal", anchorId: "legal" }),
      ],
      floating: {
        stickyBarEnabled: false,
        stickyBarText: "",
        stickyBarPrice: "",
        stickyBarCtaText: "Start Estimator",
        stickyBarCtaUrl: "#smart-estimator",
        showAfterScroll: true,
        countdownEnabled: false,
        countdownText: "",
        countdownMinutes: 15,
        stickyTocEnabled: false,
      },
      tracking: { subIdParams: { subid: "{click_id}", sub1: "{block}" }, trackCtaClicks: true },
    },
  },
];
