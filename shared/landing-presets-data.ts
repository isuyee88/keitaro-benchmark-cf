/**
 * @module shared/landing-presets-data
 * Built-in modular landing page starter presets.
 */
import type { LandingThemeId, ModularContentInput, TrafficChannelId } from "./landing-modular";
import { createDefaultBlock } from "./landing-block-defaults";
import { SMART_OFFER_SHOWCASE_PRESET } from "./landing-preset-smart-showcase";

/** Metadata and initial content for a built-in landing page preset. */
export interface BuiltinPreset {
  id: string;
  name: string;
  channel: TrafficChannelId;
  theme: LandingThemeId;
  description: string;
  content: ModularContentInput;
}

/** Catalog of built-in starter presets for modular landing pages. */
export const BUILTIN_LANDING_PRESETS: readonly BuiltinPreset[] = [
  {
    id: "preset-rehub-topn",
    name: "CPS · REHub 经典评测绿（Top N 榜单）",
    channel: "cps",
    theme: "rehub-green",
    description: "信任头 + 首屏 + 对比表 + Top N 榜单 + 底部悬浮 CTA + 合规页脚",
    content: {
      theme: "rehub-green",
      blocks: [
        createDefaultBlock("trust_header", "blk_1"),
        createDefaultBlock("hero", "blk_2"),
        createDefaultBlock("comparison_table", "blk_3"),
        createDefaultBlock("top_list", "blk_4"),
        createDefaultBlock("compliance_footer", "blk_5"),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "#1 Top Pick — 50% Off Today",
        stickyBarPrice: "$49/mo",
        stickyBarCtaText: "Claim Offer",
        stickyBarCtaUrl: "{target}",
        showAfterScroll: true,
        countdownEnabled: false,
        countdownText: "Special Offer Ends In",
        countdownMinutes: 15,
        stickyTocEnabled: true,
      },
      tracking: { subIdParams: { subid: "{click_id}", sub1: "{block}" }, trackCtaClicks: true },
    },
  },
  SMART_OFFER_SHOWCASE_PRESET,
  {
    id: "preset-repick-corner",
    name: "CPS · Repick 角标好物风",
    channel: "cps",
    theme: "repick-corner",
    description: "导语 + 角标折扣 Offer Box + 评价证言 + 手机端买单浮条",
    content: {
      theme: "repick-corner",
      blocks: [
        createDefaultBlock("trust_header", "blk_1"),
        createDefaultBlock("offer_box", "blk_2"),
        createDefaultBlock("rich_media", "blk_3"),
        createDefaultBlock("social_proof", "blk_4"),
        createDefaultBlock("compliance_footer", "blk_5"),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Exclusive Deal — Code: VIP50",
        stickyBarPrice: "$49",
        stickyBarCtaText: "Get Deal Now",
        stickyBarCtaUrl: "{target}",
        showAfterScroll: true,
        countdownEnabled: false,
        countdownText: "Offer Ends In",
        countdownMinutes: 15,
        stickyTocEnabled: false,
      },
      tracking: { subIdParams: { subid: "{click_id}", sub1: "{block}" }, trackCtaClicks: true },
    },
  },
  {
    id: "preset-versus-pk",
    name: "Search/CPS · Versus 双雄对决页",
    channel: "search",
    theme: "versus-battle",
    description: "对决 Hero + VS 参数对比块 + 胜出者 Offer Box + 合规页脚",
    content: {
      theme: "versus-battle",
      blocks: [
        createDefaultBlock("trust_header", "blk_1"),
        createDefaultBlock("hero", "blk_2"),
        createDefaultBlock("versus_box", "blk_3"),
        createDefaultBlock("offer_box", "blk_4"),
        createDefaultBlock("compliance_footer", "blk_5"),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Winner: Alpha Pro (9.8/10)",
        stickyBarPrice: "$49/mo",
        stickyBarCtaText: "Try Winner",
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
    id: "preset-coupon-hub",
    name: "CPS · Coupon 优惠券大促页",
    channel: "cps",
    theme: "coupon-hub",
    description: "顶部倒计时浮条 + 优惠码 Offer Box + 富媒体说明 + 合规页脚",
    content: {
      theme: "coupon-hub",
      blocks: [
        createDefaultBlock("trust_header", "blk_1"),
        createDefaultBlock("offer_box", "blk_2"),
        createDefaultBlock("top_list", "blk_3"),
        createDefaultBlock("compliance_footer", "blk_4"),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Coupon VIP50 Applied",
        stickyBarPrice: "-50%",
        stickyBarCtaText: "Redeem Now",
        stickyBarCtaUrl: "{target}",
        showAfterScroll: false,
        countdownEnabled: true,
        countdownText: "Flash Coupon Expires In",
        countdownMinutes: 20,
        stickyTocEnabled: false,
      },
      tracking: { subIdParams: { subid: "{click_id}", sub1: "{block}" }, trackCtaClicks: true },
    },
  },
  {
    id: "preset-native-advertorial",
    name: "Native · 杂志软文预热页 (Advertorial)",
    channel: "native",
    theme: "editorial-presell",
    description: "广告披露头 + 杂志长文故事 + 用户证言 + 文末 Offer Box",
    content: {
      theme: "editorial-presell",
      blocks: [
        createDefaultBlock("trust_header", "blk_1"),
        createDefaultBlock("hero", "blk_2"),
        createDefaultBlock("rich_media", "blk_3"),
        createDefaultBlock("social_proof", "blk_4"),
        createDefaultBlock("offer_box", "blk_5"),
        createDefaultBlock("compliance_footer", "blk_6"),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Check Availability & Reader Discount",
        stickyBarPrice: "",
        stickyBarCtaText: "Check Offer",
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
    id: "preset-dark-fintech",
    name: "Native/CPS · 暗黑科技/金融风",
    channel: "native",
    theme: "dark-fintech",
    description: "深炭黑高对比 + 对比表 + Offer Box + 磨砂底部悬浮条",
    content: {
      theme: "dark-fintech",
      blocks: [
        createDefaultBlock("trust_header", "blk_1"),
        createDefaultBlock("hero", "blk_2"),
        createDefaultBlock("comparison_table", "blk_3"),
        createDefaultBlock("offer_box", "blk_4"),
        createDefaultBlock("compliance_footer", "blk_5"),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Start With Zero Platform Fees",
        stickyBarPrice: "Verified",
        stickyBarCtaText: "Open Account",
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
    id: "preset-search-bridge",
    name: "Search · 极简合规桥接页 (Google/Meta)",
    channel: "search",
    theme: "minimal-bridge",
    description: "关键词匹配首屏 + 简明对比 + 完整 FTC/隐私页脚（高过审率）",
    content: {
      theme: "minimal-bridge",
      blocks: [
        createDefaultBlock("trust_header", "blk_1"),
        createDefaultBlock("hero", "blk_2"),
        createDefaultBlock("rich_media", "blk_3"),
        createDefaultBlock("compliance_footer", "blk_4"),
      ],
      floating: {
        stickyBarEnabled: false,
        stickyBarText: "",
        stickyBarPrice: "",
        stickyBarCtaText: "Continue",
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
    id: "preset-push-quiz",
    name: "Push · 互动微漏斗 / 移动端抢先页",
    channel: "push",
    theme: "mobile-app",
    description: "2-3 步 Quiz 问答 + 匹配推荐 Offer + 倒计时 + 底部悬浮条",
    content: {
      theme: "mobile-app",
      blocks: [
        createDefaultBlock("hero", "blk_1"),
        createDefaultBlock("quiz", "blk_2"),
        createDefaultBlock("social_proof", "blk_3"),
        createDefaultBlock("compliance_footer", "blk_4"),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Your Spot Is Reserved",
        stickyBarPrice: "Free Trial",
        stickyBarCtaText: "Claim Now",
        stickyBarCtaUrl: "{target}",
        showAfterScroll: false,
        countdownEnabled: true,
        countdownText: "Reservation Expires In",
        countdownMinutes: 5,
        stickyTocEnabled: false,
      },
      tracking: { subIdParams: { subid: "{click_id}", sub1: "{block}" }, trackCtaClicks: true },
    },
  },
];
