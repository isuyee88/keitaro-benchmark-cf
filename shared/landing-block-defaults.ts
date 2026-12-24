/**
 * @module shared/landing-block-defaults
 * Ad-policy-compliant factory defaults for modular landing page blocks.
 */
import type { ModularBlock, ModularBlockType } from "./landing-modular";
import { DEFAULT_SMART_FORM_CONFIG } from "./smart-form-schema";

export const DEFAULT_COMPLIANCE_POLICIES = [
  {
    id: "policy-privacy",
    title: "Privacy & Cookie Policy",
    body: "We minimize data collection and do not sell personally identifiable information. Clicking an outbound partner link may attach an anonymous session identifier strictly for affiliate referral attribution in compliance with GDPR and CCPA.",
  },
  {
    id: "policy-terms",
    title: "Terms of Use & Editorial Policy",
    body: "All product benchmarks, pricing, and promotional terms are verified periodically for informational purposes only. Always confirm final checkout totals, applicable taxes, and renewal rates directly on the provider's official website.",
  },
  {
    id: "policy-contact",
    title: "About Us & Editorial Contact",
    body: "This site is operated by an independent editorial review team and is not an official brand website. To request a correction or report an outdated price or coupon, contact our editorial desk via the publisher contact address listed below.",
  },
] as const;

const BLOCK_DEFAULTS: Record<ModularBlockType, Record<string, unknown>> = {
  trust_header: {
    brandName: "Independent Review Hub",
    updatedText: "Verified Dec 2026 · Independent Editorial Site",
    disclosureText:
      "Advertiser Disclosure: Independent review publication, not an official brand website. We may earn a commission when you purchase through partner links at no extra cost to you.",
  },
  hero: {
    badge: "Editor's Choice 2026",
    title: "Top Rated Solutions Compared",
    subtitle: "Verified benchmarks, transparent intro vs. renewal pricing, and exclusive reader discounts.",
    image: "",
    ctaText: "See #1 Top Pick",
    ctaUrl: "{target}",
  },
  methodology_author: {
    heading: "How We Test & Verify Every Provider",
    authorName: "Daniel Chen, Senior Infrastructure Reviewer",
    authorCredentials: "8+ years benchmarking cloud networks, privacy audits, and SaaS TCO.",
    reviewedDate: "Last independently re-tested: December 2026 (30-day review cadence)",
    independenceNote:
      "We purchase retail subscriptions under anonymous test accounts. Affiliate commissions never influence test scores or rankings.",
    metrics: [
      {
        label: "Measured Performance & Uptime",
        weight: "30%",
        detail: "14-day multi-region latency and throughput telemetry",
      },
      {
        label: "Independent Security & Privacy Audit",
        weight: "25%",
        detail: "Third-party penetration tests, encryption, and logging policy",
      },
      {
        label: "Total 2-Year Cost & Renewal Clarity",
        weight: "25%",
        detail: "Introductory rate vs. standard renewal pricing transparency",
      },
      {
        label: "Refund Policy & Support SLA",
        weight: "20%",
        detail: "Verified live-chat response time and money-back execution",
      },
    ],
  },
  offer_box: {
    badge: "BEST DEAL",
    title: "Featured Top Pick",
    rating: "9.8",
    oldPrice: "$99/mo standard",
    price: "$49/mo (intro)",
    discountTag: "VERIFIED OFFER · SAVE 50%",
    couponCode: "VIP50",
    image: "",
    summary:
      "Fast setup, verified reliability, and 30-day money-back guarantee. Standard retail renewal applies after the introductory billing cycle.",
    pros: ["Instant activation", "24/7 priority support", "Transparent 30-day refund policy"],
    cons: ["Introductory promo valid for new subscribers only", "Renews at standard $99/mo rate unless canceled"],
    ctaText: "View Verified Offer",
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
        price: "$49/mo (annual intro)",
        couponCode: "ALPHA50",
        summary: "Best overall performance and transparent 2-year cost structure.",
        pros: ["Fastest benchmark speed", "30-day money-back guarantee"],
        cons: ["Introductory pricing requires annual billing", "Renews at standard retail rate after year 1"],
        ctaText: "Visit Official Site",
        ctaUrl: "{target}",
      },
      {
        rank: 2,
        title: "Beta Cloud Suite",
        badge: "Runner Up",
        rating: "9.3",
        price: "$59/mo (annual intro)",
        summary: "Strong fit for growing teams needing built-in workflow automation.",
        pros: ["Guided onboarding", "Flexible team tiers"],
        cons: ["Higher renewal rate after year 1"],
        ctaText: "Check Pricing",
        ctaUrl: "{target}",
      },
    ],
  },
  comparison_table: {
    heading: "Side-by-Side Comparison",
    columns: ["Product", "Rating", "Key Benefit", "Intro Price", "Action"],
    rows: [
      {
        name: "Alpha Pro",
        rating: "9.8/10",
        highlight: "Fastest & Best Value · 30-day refund",
        price: "$49/mo",
        ctaText: "Get Deal",
        ctaUrl: "{target}",
      },
      {
        name: "Beta Suite",
        rating: "9.3/10",
        highlight: "Team Workflows · 14-day refund",
        price: "$59/mo",
        ctaText: "Visit",
        ctaUrl: "{target}",
      },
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
      { label: "Introductory Rate", leftValue: "$49/mo (annual)", rightValue: "$59/mo (annual)" },
      { label: "Standard Renewal", leftValue: "$89/mo", rightValue: "$79/mo" },
      { label: "Money-Back Window", leftValue: "30 Days", rightValue: "14 Days" },
    ],
  },
  rich_media: {
    html: "<h2>How to Evaluate Real-World Value</h2><p>Our testing methodology evaluates sustained speed, transparent intro vs. renewal pricing, and verified support response times before ranking any provider.</p>",
  },
  quiz: {
    heading: "Find Your Best Match in 15 Seconds",
    question: "What is your #1 priority right now?",
    options: ["Lowest Introductory Price", "Fastest Performance", "Best Beginner Setup"],
    resultTitle: "Recommended Match: #1 Top Pick",
    resultSubtitle: "Based on your priority, here is our highest-rated match with verified pricing and refund terms.",
    ctaText: "View Matched Plan",
    ctaUrl: "{target}",
  },
  smart_form: {
    title: DEFAULT_SMART_FORM_CONFIG.title,
    subtitle: DEFAULT_SMART_FORM_CONFIG.subtitle,
    submitLabel: DEFAULT_SMART_FORM_CONFIG.submitLabel,
    submitActionUrl: DEFAULT_SMART_FORM_CONFIG.submitActionUrl,
    showProgressBar: DEFAULT_SMART_FORM_CONFIG.showProgressBar,
    stepsJson: JSON.stringify(DEFAULT_SMART_FORM_CONFIG.steps, null, 2),
    rulesJson: JSON.stringify(DEFAULT_SMART_FORM_CONFIG.rules, null, 2),
  },
  social_proof: {
    heading: "Verified Reader Feedback",
    reviews: [
      {
        author: "Alex M.",
        rating: "4.9",
        quote: "Appreciated the side-by-side renewal pricing breakdown before signing up.",
      },
      { author: "Sarah K.", rating: "4.8", quote: "Clear comparison and the verified promo code worked at checkout." },
    ],
  },
  faq_accordion: {
    heading: "Frequently Asked Questions",
    includeSchema: true,
    items: [
      {
        question: "Are you an official brand website, and does clicking an affiliate link change my price?",
        answer:
          "No. We are an independent review publication. Clicking a partner link never increases your price and often unlocks verified promotional rates, while helping fund our independent testing.",
      },
      {
        question: "What happens when the introductory promotional period ends?",
        answer:
          "Plans renew at standard retail pricing unless you cancel or switch tiers before your renewal date. We disclose both introductory and standard renewal rates clearly.",
      },
    ],
  },
  compliance_footer: {
    presetRegion: "us_ftc",
    disclaimer:
      "FTC & GDPR Material Connection Disclosure: Independent Review Hub is an independent comparison publication and is not an official website of any brand listed above. Trademarks belong to their respective owners. We may earn a commission when you purchase through partner links at no extra cost to you.",
    copyright: "© 2026 Independent Review Hub. All rights reserved. Contact: editorial@reviewhub.example",
    policies: DEFAULT_COMPLIANCE_POLICIES.map((p) => ({ ...p })),
    links: [
      { label: "Privacy Policy", url: "#policy-privacy" },
      { label: "Terms of Use", url: "#policy-terms" },
      { label: "Contact", url: "#policy-contact" },
    ],
  },
};

/**
 * Creates a default `ModularBlock` configuration for the given block type.
 * @param type - Modular block type identifier.
 * @param id - Optional block ID override.
 * @returns Default block instance.
 */
export function createDefaultBlock(type: ModularBlockType, id = `blk_${type}_1`): ModularBlock {
  return {
    id,
    type,
    enabled: true,
    label: "",
    deviceVisibility: "all",
    anchorId: "",
    props: structuredClone(BLOCK_DEFAULTS[type]),
  };
}
