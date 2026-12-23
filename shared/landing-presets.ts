/**
 * @module shared/landing-presets
 * Theme catalog, block catalog, compliance auditor, and re-exported preset helpers for modular landings.
 */
import type { LandingThemeId, ModularBlockType, TrafficChannelId } from "./landing-modular";

/** Display metadata and palette preview for a modular landing theme. */
export interface ThemeMeta {
  id: LandingThemeId;
  name: string;
  channel: TrafficChannelId;
  description: string;
  accentColor: string;
}

/** Available modular landing themes for the editor UI. */
export const THEME_CATALOG: readonly ThemeMeta[] = [
  {
    id: "rehub-green",
    name: "REHub 经典评测绿",
    channel: "cps",
    description: "白底深灰字 + 翡翠绿高转化 CTA + 评分徽章 + E-E-A-T 方法论，适合 Top N 榜单",
    accentColor: "#009755",
  },
  {
    id: "repick-corner",
    name: "Repick 角标好物风",
    channel: "cps",
    description: "紧凑卡片 + 右上角透明折扣角标 + 核验日期，适合电商与 SaaS 导购",
    accentColor: "#e11d48",
  },
  {
    id: "versus-battle",
    name: "Versus 双雄对决",
    channel: "search",
    description: "居中 VS 徽章 + 左右参数/续费 PK 对比条 + 非官网声明，适合竞品对比搜索词",
    accentColor: "#2563eb",
  },
  {
    id: "coupon-hub",
    name: "Coupon 优惠券聚合",
    channel: "cps",
    description: "虚线优惠码一键复制框 + 人工核验日期与透明续费说明（零虚假倒计时），适合大促折扣",
    accentColor: "#ea580c",
  },
  {
    id: "editorial-presell",
    name: "杂志软文预热页",
    channel: "native",
    description: "衬线杂志排版 + 顶部 Advertorial 广告披露头 + 故事化评测，适合 Taboola/Outbrain/MGID",
    accentColor: "#0f766e",
  },
  {
    id: "dark-fintech",
    name: "暗黑科技 / 金融风",
    channel: "native",
    description: "深炭黑背景 + 霓虹青渐变 CTA + 金融风险与非投资建议披露，适合金融/AI/SaaS",
    accentColor: "#06b6d4",
  },
  {
    id: "minimal-bridge",
    name: "极简合规评测直达页",
    channel: "search",
    description: "极简留白 + E-E-A-T 方法论与核心对比矩阵 + 完整 FTC/隐私抽屉，适合 Google/Meta 过审",
    accentColor: "#1d4ed8",
  },
  {
    id: "mobile-app",
    name: "移动端微漏斗 / App 风",
    channel: "push",
    description: "手机单栏优先 + 诚实问答匹配 + 滚动后浮条（零虚假倒计时），适合 Push/CPI/Social",
    accentColor: "#7c3aed",
  },
];

/** Palette entry metadata for a modular landing block type. */
export interface BlockCatalogMeta {
  type: ModularBlockType;
  label: string;
  description: string;
}

/** Available modular block types shown in the block picker. */
export const BLOCK_CATALOG: readonly BlockCatalogMeta[] = [
  { type: "trust_header", label: "Trust Header 信任头部", description: "品牌名、时效标签与顶部广告披露条" },
  { type: "hero", label: "Hero 首屏模块", description: "主副标题、角标、首图与主 CTA" },
  {
    type: "methodology_author",
    label: "评测方法论与作者 E-E-A-T",
    description: "主测编辑资历、独立声明与量化评分权重（反薄联盟过审核心）",
  },
  { type: "offer_box", label: "Offer Box 单品卡", description: "REHub 风评分/折扣码/优缺点高转化卡片" },
  { type: "top_list", label: "Top N 排名榜单", description: "带 #1/#2 排名、徽章、价格优惠码与优缺点的多产品榜单" },
  { type: "comparison_table", label: "横向对比表", description: "多款产品参数、评分、价格与 CTA 横向矩阵" },
  { type: "versus_box", label: "Versus 双品 PK", description: "左右双品对比 + 居中 VS 徽章与双 CTA" },
  { type: "rich_media", label: "富媒体图文块", description: "WYSIWYG 富文本 + R2 图片 + 内联追踪链接" },
  {
    type: "smart_form",
    label: "智能多步表单 Smart Form",
    description: "多步骤向导、条件分支显隐、实时计算字段与 GDPR 隐私勾选",
  },
  { type: "quiz", label: "互动微漏斗 Quiz", description: "Push/Native 常用 2-3 步问答并匹配推荐 Offer" },
  { type: "social_proof", label: "Social Proof 证言", description: "用户评价星级、媒体背书与真实体验反馈" },
  {
    type: "faq_accordion",
    label: "FAQ 手风琴 (+JSON-LD)",
    description: "零依赖可折叠常见问题与 FAQPage 结构化数据，解答续费与退款顾虑",
  },
  {
    type: "compliance_footer",
    label: "合规页脚 Footer",
    description: "FTC 披露、风险免责与可展开 Privacy/Terms/Contact 合规说明",
  },
];

export { createDefaultBlock } from "./landing-block-defaults";
export {
  auditModularLandingCompliance,
  type ComplianceFinding,
  type ComplianceSeverity,
  type LandingComplianceReport,
} from "./landing-compliance-audit";
export { BUILTIN_LANDING_PRESETS, type BuiltinPreset } from "./landing-presets-data";
