/**
 * @module shared/landing-block-defaults
 * Factory defaults for modular landing page blocks.
 */
import type { ModularBlock, ModularBlockType } from "./landing-modular";
import { DEFAULT_SMART_FORM_CONFIG } from "./smart-form-schema";

const BLOCK_DEFAULTS: Record<ModularBlockType, Record<string, unknown>> = {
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
        cons: ["Introductory pricing requires annual billing"],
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
        cons: ["Higher renewal rate after year 1"],
        ctaText: "Check Price",
        ctaUrl: "{target}",
      },
    ],
  },
  comparison_table: {
    heading: "Side-by-Side Comparison",
    columns: ["Product", "Rating", "Key Benefit", "Price", "Action"],
    rows: [
      {
        name: "Alpha Pro",
        rating: "9.8/10",
        highlight: "Fastest & Best Value",
        price: "$49/mo",
        ctaText: "Get Deal",
        ctaUrl: "{target}",
      },
      {
        name: "Beta Suite",
        rating: "9.3/10",
        highlight: "Team Workflows",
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
      { author: "Alex M.", rating: "5.0", quote: "Switched last month and cut our costs by nearly 40%." },
      { author: "Sarah K.", rating: "4.9", quote: "Clear comparison and the discount code worked immediately." },
    ],
  },
  faq_accordion: {
    heading: "Frequently Asked Questions",
    includeSchema: true,
    items: [
      {
        question: "Does clicking an affiliate link change the price I pay?",
        answer:
          "No. You pay the exact same price—or receive an exclusive partner discount—at zero extra cost to you.",
      },
      {
        question: "What happens when the introductory promotional period ends?",
        answer:
          "All plans renew at standard retail pricing unless you cancel or switch tiers before your billing date. We list both intro and renewal rates clearly.",
      },
    ],
  },
  compliance_footer: {
    presetRegion: "us_ftc",
    disclaimer:
      "Affiliate Disclosure: This page contains affiliate links. If you purchase through these links, we may earn a commission at no extra cost to you.",
    copyright: "© 2026 Independent Review Hub. All rights reserved.",
    links: [
      { label: "Privacy Policy", url: "#policy-privacy" },
      { label: "Terms of Service", url: "#policy-terms" },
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
