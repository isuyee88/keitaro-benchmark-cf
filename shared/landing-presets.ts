import type { LandingThemeId, ModularBlock, ModularBlockType, TrafficChannelId } from "./landing-modular";
export { BUILTIN_LANDING_PRESETS, type BuiltinPreset } from "./landing-presets-data";

export interface ThemeMeta {
  id: LandingThemeId;
  name: string;
  channel: TrafficChannelId;
  description: string;
  accentColor: string;
}

export const THEME_CATALOG: readonly ThemeMeta[] = [
  {
    id: "rehub-green",
    name: "REHub 经典评测绿",
    channel: "cps",
    description: "白底深灰字 + 翡翠绿高转化 CTA + 红色评分徽章，适合 Top N 榜单",
    accentColor: "#009755",
  },
  {
    id: "repick-corner",
    name: "Repick 角标好物风",
    channel: "cps",
    description: "紧凑卡片 + 右上角悬浮价格折扣角标，适合电商与海淘导购",
    accentColor: "#e11d48",
  },
  {
    id: "versus-battle",
    name: "Versus 双雄对决",
    channel: "search",
    description: "居中 VS 徽章 + 左右参数 PK 对比条，适合竞品词拦截",
    accentColor: "#2563eb",
  },
  {
    id: "coupon-hub",
    name: "Coupon 优惠券聚合",
    channel: "cps",
    description: "虚线优惠码揭示框 + 顶部倒计时紧迫感，适合大促/SaaS折扣",
    accentColor: "#ea580c",
  },
  {
    id: "editorial-presell",
    name: "杂志软文预热页",
    channel: "native",
    description: "衬线杂志排版 + 舒适阅读行宽 + 广告披露头，适合 Native 原生流量",
    accentColor: "#0f766e",
  },
  {
    id: "dark-fintech",
    name: "暗黑科技 / 金融风",
    channel: "native",
    description: "深炭黑背景 + 霓虹青渐变 CTA + 磨砂浮条，适合金融/AI/交易所",
    accentColor: "#06b6d4",
  },
  {
    id: "minimal-bridge",
    name: "极简合规桥接页",
    channel: "search",
    description: "极简留白 + 首屏直达 + 完整 FTC/隐私页脚，适合 Google/Meta 过审",
    accentColor: "#1d4ed8",
  },
  {
    id: "mobile-app",
    name: "移动端 App 下载风",
    channel: "push",
    description: "手机单栏优先 + 应用评分卡 + 底部安装浮条，适合 Push/CPI",
    accentColor: "#7c3aed",
  },
];

export interface BlockCatalogMeta {
  type: ModularBlockType;
  label: string;
  description: string;
}

export const BLOCK_CATALOG: readonly BlockCatalogMeta[] = [
  { type: "trust_header", label: "Trust Header 信任头部", description: "品牌名、时效标签与顶部广告披露条" },
  { type: "hero", label: "Hero 首屏模块", description: "主副标题、角标、首图与主 CTA" },
  { type: "offer_box", label: "Offer Box 单品卡", description: "REHub 风评分/折扣码/优缺点高转化卡片" },
  { type: "top_list", label: "Top N 排名榜单", description: "带 #1/#2 排名、徽章与 Pros 的多产品榜单" },
  { type: "comparison_table", label: "横向对比表", description: "多款产品参数、评分、价格与 CTA 横向矩阵" },
  { type: "versus_box", label: "Versus 双品 PK", description: "左右双品对比 + 居中 VS 徽章与双 CTA" },
  { type: "rich_media", label: "富媒体图文块", description: "WYSIWYG 富文本 + R2 图片 + 内联追踪链接" },
  { type: "quiz", label: "互动微漏斗 Quiz", description: "Push/Native 常用 2-3 步问答并匹配推荐 Offer" },
  { type: "social_proof", label: "Social Proof 证言", description: "用户评价星级、媒体背书与真实体验反馈" },
  { type: "compliance_footer", label: "合规页脚 Footer", description: "FTC 披露、风险免责与 Privacy/Terms 链接" },
];

export function createDefaultBlock(type: ModularBlockType, id = `blk_${type}_1`): ModularBlock {
  const defaults: Record<ModularBlockType, Record<string, unknown>> = {
    trust_header: {
      brandName: "Independent Review Hub",
      updatedText: "Updated Dec 2026",
      disclosureText: "Advertiser Disclosure: We may earn a commission when you buy through our links.",
    },
    hero: {
      badge: "Editor's Choice 2026",
      title: "Top Rated Solutions Compared",
      subtitle: "Verified benchmarks, real pricing, and exclusive reader discounts.",
      image: "",
      ctaText: "See #1 Top Pick",
      ctaUrl: "{target}",
    },
    offer_box: {
      badge: "BEST DEAL",
      title: "Featured Top Pick",
      rating: "9.8",
      oldPrice: "$99/mo",
      price: "$49/mo",
      discountTag: "SAVE 50%",
      couponCode: "VIP50",
      image: "",
      summary: "Fast setup, verified reliability, and 30-day money-back guarantee.",
      pros: ["Instant activation", "24/7 priority support", "Best value in class"],
      cons: ["Promo valid for new users"],
      ctaText: "Claim 50% Discount",
      ctaUrl: "{target}",
    },
    top_list: {
      heading: "Top 3 Picks This Month",
      items: [
        {
          rank: 1,
          title: "Alpha Pro Plan",
          badge: "Editor's Choice",
          rating: "9.8",
          price: "$49/mo",
          couponCode: "ALPHA50",
          summary: "Best overall performance and lowest cost per conversion.",
          pros: ["Fastest speed", "30-day guarantee"],
          ctaText: "Visit Site",
          ctaUrl: "{target}",
        },
        {
          rank: 2,
          title: "Beta Cloud Suite",
          badge: "Runner Up",
          rating: "9.3",
          price: "$59/mo",
          summary: "Great for growing teams with built-in automation.",
          pros: ["Easy onboarding", "Flexible tiers"],
          ctaText: "Check Price",
          ctaUrl: "{target}",
        },
      ],
    },
    comparison_table: {
      heading: "Side-by-Side Comparison",
      columns: ["Product", "Rating", "Key Benefit", "Price", "Action"],
      rows: [
        { name: "Alpha Pro", rating: "9.8/10", highlight: "Fastest & Best Value", price: "$49/mo", ctaText: "Get Deal", ctaUrl: "{target}" },
        { name: "Beta Suite", rating: "9.3/10", highlight: "Team Workflows", price: "$59/mo", ctaText: "Visit", ctaUrl: "{target}" },
      ],
    },
    versus_box: {
      heading: "Head-to-Head Showdown",
      leftName: "Alpha Pro",
      leftScore: "9.8",
      leftCtaText: "Choose Alpha",
      leftCtaUrl: "{target}",
      rightName: "Beta Suite",
      rightScore: "9.1",
      rightCtaText: "Choose Beta",
      rightCtaUrl: "{target}",
      specs: [
        { label: "Speed & Uptime", leftValue: "99.99%", rightValue: "99.9%" },
        { label: "Starting Price", leftValue: "$49/mo", rightValue: "$59/mo" },
        { label: "Money-Back", leftValue: "30 Days", rightValue: "14 Days" },
      ],
    },
    rich_media: {
      html: "<h2>Why This Matters</h2><p>Our testing methodology evaluates speed, real-world pricing, and support responsiveness before ranking any offer.</p>",
    },
    quiz: {
      heading: "Find Your Best Match in 15 Seconds",
      question: "What is your #1 priority right now?",
      options: ["Lowest Monthly Price", "Fastest Performance", "Best Beginner Setup"],
      resultTitle: "Recommended Match: #1 Top Pick",
      resultSubtitle: "Based on your selection, you qualify for our exclusive reader discount.",
      ctaText: "Unlock Matched Offer",
      ctaUrl: "{target}",
    },
    social_proof: {
      heading: "Verified Reader Feedback",
      reviews: [
        { author: "Alex M.", rating: "5.0", quote: "Switched last month and cut our costs by nearly 40%." },
        { author: "Sarah K.", rating: "4.9", quote: "Clear comparison and the discount code worked immediately." },
      ],
    },
    compliance_footer: {
      presetRegion: "us_ftc",
      disclaimer:
        "Affiliate Disclosure: This page contains affiliate links. If you purchase through these links, we may earn a commission at no extra cost to you.",
      copyright: "© 2026 Independent Review Hub. All rights reserved.",
      links: [
        { label: "Privacy Policy", url: "#privacy" },
        { label: "Terms of Service", url: "#terms" },
        { label: "Contact", url: "#contact" },
      ],
    },
  };
  return { id, type, enabled: true, label: "", props: defaults[type] };
}
