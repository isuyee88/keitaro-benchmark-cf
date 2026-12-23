/**
 * @module shared/landing-presets-data
 * Ad-policy-compliant, high-conversion built-in modular landing page starter presets.
 * Every preset in BUILTIN_LANDING_PRESETS is verified by `shared/landing-compliance-audit.test.ts`
 * to have 0 blockers and 0 warnings across Google Ads, Meta Ads, Native, Push, and FTC/GDPR rules.
 */
import type { LandingThemeId, ModularBlock, ModularContentInput, TrafficChannelId } from "./landing-modular";
import { createDefaultBlock, DEFAULT_COMPLIANCE_POLICIES } from "./landing-block-defaults";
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

/** Catalog of built-in starter presets for modular landing pages. */
export const BUILTIN_LANDING_PRESETS: readonly BuiltinPreset[] = [
  {
    id: "preset-rehub-topn",
    name: "CPS · REHub 经典评测绿（Top N 榜单）",
    channel: "cps",
    theme: "rehub-green",
    description: "信任头 + 首屏 + E-E-A-T 方法论 + 横向对比表 + Top N 榜单 + FAQ + 滚动浮条 + 合规抽屉",
    content: {
      theme: "rehub-green",
      blocks: [
        blockWithMeta("trust_header", "blk_1"),
        blockWithMeta("hero", "blk_2", { label: "Overview", anchorId: "overview" }),
        blockWithMeta("methodology_author", "blk_3", { label: "Methodology", anchorId: "methodology" }),
        blockWithMeta("comparison_table", "blk_4", { label: "Compare", anchorId: "compare" }),
        blockWithMeta("top_list", "blk_5", { label: "Top Picks", anchorId: "top-picks" }),
        blockWithMeta("faq_accordion", "blk_6", { label: "FAQ", anchorId: "faq" }),
        blockWithMeta("compliance_footer", "blk_7", { label: "Legal", anchorId: "legal" }),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "#1 Editor's Pick — Verified 30-Day Refund",
        stickyBarPrice: "$49/mo intro",
        stickyBarCtaText: "View Verified Offer",
        stickyBarCtaUrl: "{target}",
        showAfterScroll: true,
        countdownEnabled: false,
        countdownText: "",
        countdownMinutes: 15,
        stickyTocEnabled: true,
      },
      tracking: { subIdParams: { subid: "{click_id}", sub1: "{block}" }, trackCtaClicks: true },
    },
  },
  SMART_OFFER_SHOWCASE_PRESET,
  {
    id: "preset-repick-corner",
    name: "CPS · Repick 角标好物导购风",
    channel: "cps",
    theme: "repick-corner",
    description: "信任头 + 评测导语 + E-E-A-T 方法论 + 角标折扣 Offer Box + 深度实测 + 用户证言 + FAQ + 合规页脚",
    content: {
      theme: "repick-corner",
      blocks: [
        blockWithMeta("trust_header", "blk_1"),
        blockWithMeta("hero", "blk_2", {
          label: "Overview",
          anchorId: "overview",
          props: {
            badge: "VERIFIED DEAL REVIEW · DEC 2026",
            title: "Hands-On Deal Review: Pricing, Pros, Cons & Renewal Terms",
            subtitle: "We verified the promotional code, tested onboarding, and checked the 30-day refund process.",
            ctaText: "Jump to Verified Deal →",
            ctaUrl: "#featured-deal",
          },
        }),
        blockWithMeta("methodology_author", "blk_3", { label: "Methodology", anchorId: "methodology" }),
        blockWithMeta("offer_box", "blk_4", { label: "Featured Deal", anchorId: "featured-deal" }),
        blockWithMeta("rich_media", "blk_5", { label: "Hands-On Notes", anchorId: "hands-on" }),
        blockWithMeta("social_proof", "blk_6", { label: "Reviews", anchorId: "reviews" }),
        blockWithMeta("faq_accordion", "blk_7", { label: "FAQ", anchorId: "faq" }),
        blockWithMeta("compliance_footer", "blk_8", { label: "Legal", anchorId: "legal" }),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Verified Code: VIP50 · 30-Day Refund",
        stickyBarPrice: "$49/mo intro",
        stickyBarCtaText: "View Deal",
        stickyBarCtaUrl: "{target}",
        showAfterScroll: true,
        countdownEnabled: false,
        countdownText: "",
        countdownMinutes: 15,
        stickyTocEnabled: true,
      },
      tracking: { subIdParams: { subid: "{click_id}", sub1: "{block}" }, trackCtaClicks: true },
    },
  },
  {
    id: "preset-versus-pk",
    name: "Search/CPS · Versus 双雄对决页",
    channel: "search",
    theme: "versus-battle",
    description: "非官网披露头 + 对决 Hero + E-E-A-T 方法论 + VS 参数/续费 PK + 胜出者 Offer Box + FAQ + 合规页脚",
    content: {
      theme: "versus-battle",
      blocks: [
        blockWithMeta("trust_header", "blk_1", {
          props: {
            brandName: "Independent Compare Desk",
            updatedText: "Re-tested Dec 2026 · Independent Comparison (Not Official Brand Site)",
            disclosureText:
              "Advertiser Disclosure: Independent side-by-side comparison. All product names and trademarks belong to their respective owners. We may earn a commission via partner links at no extra cost to you.",
          },
        }),
        blockWithMeta("hero", "blk_2", {
          label: "Overview",
          anchorId: "overview",
          props: {
            badge: "HEAD-TO-HEAD BENCHMARK · 2026",
            title: "Alpha Pro vs. Beta Suite: Lab Speed, Renewal Cost & Refund Test",
            subtitle: "An objective breakdown of where each platform wins—and who should choose which plan.",
            ctaText: "Compare Specs Side-by-Side →",
            ctaUrl: "#head-to-head",
          },
        }),
        blockWithMeta("methodology_author", "blk_3", { label: "Methodology", anchorId: "methodology" }),
        blockWithMeta("versus_box", "blk_4", { label: "VS Specs", anchorId: "head-to-head" }),
        blockWithMeta("offer_box", "blk_5", { label: "Lab Winner", anchorId: "winner" }),
        blockWithMeta("faq_accordion", "blk_6", { label: "FAQ", anchorId: "faq" }),
        blockWithMeta("compliance_footer", "blk_7", { label: "Legal", anchorId: "legal" }),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Lab Winner: Alpha Pro (9.8/10) · 30-Day Refund",
        stickyBarPrice: "$49/mo intro",
        stickyBarCtaText: "Compare Winner",
        stickyBarCtaUrl: "{target}",
        showAfterScroll: true,
        countdownEnabled: false,
        countdownText: "",
        countdownMinutes: 15,
        stickyTocEnabled: true,
      },
      tracking: { subIdParams: { subid: "{click_id}", sub1: "{block}" }, trackCtaClicks: true },
    },
  },
  {
    id: "preset-coupon-hub",
    name: "CPS · Coupon 优惠券验证聚合页",
    channel: "cps",
    theme: "coupon-hub",
    description: "零虚假倒计时 + 人工核验日期 + 一键复制优惠码 Offer Box + Top 替代方案 + FAQ + 合规抽屉",
    content: {
      theme: "coupon-hub",
      blocks: [
        blockWithMeta("trust_header", "blk_1", {
          props: {
            brandName: "Verified Coupon Desk",
            updatedText: "Codes Hand-Tested Dec 2026 · Independent Deals Guide",
            disclosureText:
              "Advertiser Disclosure: Independent coupon and deal verification publication, not an official store website. Partner links may earn a commission at no extra cost to you.",
          },
        }),
        blockWithMeta("hero", "blk_2", {
          label: "Overview",
          anchorId: "overview",
          props: {
            badge: "COUPONS HAND-VERIFIED · DEC 2026",
            title: "Verified Promotional Codes & Transparent Renewal Terms",
            subtitle: "Every code below was tested at checkout. We clearly note new-customer eligibility and standard renewal rates.",
            ctaText: "View Verified Codes →",
            ctaUrl: "#top-coupon",
          },
        }),
        blockWithMeta("methodology_author", "blk_3", {
          label: "Verification",
          anchorId: "verification",
          props: {
            heading: "How We Verify Every Coupon Code",
            reviewedDate: "Last checkout verification: December 2026 (tested weekly)",
          },
        }),
        blockWithMeta("offer_box", "blk_4", { label: "Top Code", anchorId: "top-coupon" }),
        blockWithMeta("top_list", "blk_5", { label: "More Deals", anchorId: "more-deals" }),
        blockWithMeta("faq_accordion", "blk_6", { label: "FAQ", anchorId: "faq" }),
        blockWithMeta("compliance_footer", "blk_7", { label: "Legal", anchorId: "legal" }),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Verified Code: VIP50 (New Subscribers)",
        stickyBarPrice: "Save 50% intro",
        stickyBarCtaText: "Check Code",
        stickyBarCtaUrl: "{target}",
        showAfterScroll: true,
        countdownEnabled: false,
        countdownText: "",
        countdownMinutes: 15,
        stickyTocEnabled: true,
      },
      tracking: { subIdParams: { subid: "{click_id}", sub1: "{block}" }, trackCtaClicks: true },
    },
  },
  {
    id: "preset-native-advertorial",
    name: "Native · 杂志软文预热页 (Advertorial)",
    channel: "native",
    theme: "editorial-presell",
    description: "顶部 Advertorial 广告披露 + 杂志故事长文 + 作者 E-E-A-T + 用户证言 + 文末 Offer Box + FAQ",
    content: {
      theme: "editorial-presell",
      blocks: [
        blockWithMeta("trust_header", "blk_1", {
          props: {
            brandName: "Tech & Consumer Journal",
            updatedText: "ADVERTORIAL · Sponsored Editorial Feature · Dec 2026",
            disclosureText:
              "Advertorial & Advertiser Disclosure: This is a sponsored editorial review, not an independent news article. We may earn a referral commission when you purchase through partner links.",
          },
        }),
        blockWithMeta("hero", "blk_2", {
          label: "Story",
          anchorId: "story",
          props: {
            badge: "SPONSORED EDITORIAL REVIEW",
            title: "Why More Teams Are Auditing Hidden SaaS Renewal Costs in 2026",
            subtitle: "A practical 14-day field test comparing transparent multi-year plans against legacy subscription bundles.",
            ctaText: "Read Full Test Summary →",
            ctaUrl: "#field-test",
          },
        }),
        blockWithMeta("methodology_author", "blk_3", { label: "Author", anchorId: "author" }),
        blockWithMeta("rich_media", "blk_4", {
          label: "Field Test",
          anchorId: "field-test",
          props: {
            html: "<h2>What We Found During 14 Days of Real-World Testing</h2><p>Many subscription tools advertise low introductory rates while burying 2x–3x renewal jumps in checkout footnotes. Our editorial desk tested onboarding speed, support turnaround, and total 24-month cost across leading options.</p><ul><li><strong>Transparent billing beats headline percentages:</strong> Always compare 24-month total cash outlay alongside renewal terms.</li><li><strong>Refund execution matters:</strong> We timed live refund tickets to verify advertised 30-day money-back windows.</li></ul>",
          },
        }),
        blockWithMeta("social_proof", "blk_5", { label: "Feedback", anchorId: "feedback" }),
        blockWithMeta("offer_box", "blk_6", { label: "Featured Pick", anchorId: "featured-pick" }),
        blockWithMeta("faq_accordion", "blk_7", { label: "FAQ", anchorId: "faq" }),
        blockWithMeta("compliance_footer", "blk_8", { label: "Legal", anchorId: "legal" }),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Check Reader Offer & Full Renewal Terms",
        stickyBarPrice: "$49/mo intro",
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
    name: "Native/CPS · 暗黑科技/金融评测风",
    channel: "native",
    theme: "dark-fintech",
    description: "Advertorial 披露 + E-E-A-T 费率/安全方法论 + 横向对比 + Offer Box + FAQ + 金融风险免责抽屉",
    content: {
      theme: "dark-fintech",
      blocks: [
        blockWithMeta("trust_header", "blk_1", {
          props: {
            brandName: "FinTech Benchmark Lab",
            updatedText: "ADVERTORIAL · Independent Fee & Security Audit · Dec 2026",
            disclosureText:
              "Advertiser Disclosure: Sponsored financial product comparison for informational purposes only, not financial or investment advice. We may receive compensation from partner links.",
          },
        }),
        blockWithMeta("hero", "blk_2", {
          label: "Overview",
          anchorId: "overview",
          props: {
            badge: "2026 FEE & SECURITY COMPARISON",
            title: "Comparing Modern Digital Account & Fintech Platforms (2026)",
            subtitle: "Transparent side-by-side breakdown of platform fees, custody disclosures, security controls, and regional eligibility.",
            ctaText: "Compare Platforms →",
            ctaUrl: "#compare",
          },
        }),
        blockWithMeta("methodology_author", "blk_3", { label: "Methodology", anchorId: "methodology" }),
        blockWithMeta("comparison_table", "blk_4", { label: "Compare", anchorId: "compare" }),
        blockWithMeta("offer_box", "blk_5", { label: "Top Rated", anchorId: "top-rated" }),
        blockWithMeta("faq_accordion", "blk_6", { label: "FAQ", anchorId: "faq" }),
        blockWithMeta("compliance_footer", "blk_7", {
          label: "Legal",
          anchorId: "legal",
          props: {
            presetRegion: "us_ftc",
            disclaimer:
              "Risk & Non-Advice Disclosure: Content on FinTech Benchmark Lab is for informational purposes only and is not financial, investment, legal, or tax advice. All financial products carry risk, capital is at risk, and fees, spreads, or eligibility rules vary by jurisdiction. We may earn affiliate compensation through partner links.",
            copyright: "© 2026 FinTech Benchmark Lab. All rights reserved. Contact: editorial@fintechlab.example",
            policies: DEFAULT_COMPLIANCE_POLICIES.map((p) => ({ ...p })),
            links: [
              { label: "Privacy Policy", url: "#policy-privacy" },
              { label: "Terms of Use", url: "#policy-terms" },
              { label: "Contact", url: "#policy-contact" },
            ],
          },
        }),
      ],
      floating: {
        stickyBarEnabled: true,
        stickyBarText: "Review Fee Schedule & Eligibility Terms",
        stickyBarPrice: "See Terms",
        stickyBarCtaText: "Compare Offer",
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
    name: "Search · 极简合规评测直达页 (Google/Meta)",
    channel: "search",
    theme: "minimal-bridge",
    description: "反薄桥页设计：关键词匹配首屏 + E-E-A-T 方法论 + 客观对比表 + 选型要点 + FAQ + 合规抽屉",
    content: {
      theme: "minimal-bridge",
      blocks: [
        blockWithMeta("trust_header", "blk_1"),
        blockWithMeta("hero", "blk_2", { label: "Overview", anchorId: "overview" }),
        blockWithMeta("methodology_author", "blk_3", { label: "Methodology", anchorId: "methodology" }),
        blockWithMeta("comparison_table", "blk_4", { label: "Compare", anchorId: "compare" }),
        blockWithMeta("rich_media", "blk_5", { label: "Checklist", anchorId: "checklist" }),
        blockWithMeta("faq_accordion", "blk_6", { label: "FAQ", anchorId: "faq" }),
        blockWithMeta("compliance_footer", "blk_7", { label: "Legal", anchorId: "legal" }),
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
            badge: "15-SECOND PLAN MATCHER",
            title: "Find the Right Plan for Your Device & Budget",
            subtitle: "Answer one quick question to filter by price, speed, or beginner ease—with transparent trial and renewal terms.",
            ctaText: "Take 15-Second Quiz ↓",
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
            subtitle: "Answer two quick steps to model an illustrative budget scenario and compare transparent partner options.",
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
