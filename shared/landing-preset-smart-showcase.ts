/**
 * @module shared/landing-preset-smart-showcase
 * Ad-policy-compliant, full-featured affiliate review preset with multi-network Offer links
 * and automatic Offer-ID-anchored Sub ID injection.
 */
import type { BuiltinPreset } from "./landing-presets-data";

export const SMART_OFFER_SHOWCASE_PRESET: BuiltinPreset = {
  id: "preset-smart-offer-showcase",
  name: "CPS · 广告合规深度评测与智能 Sub ID 着陆页",
  channel: "cps",
  theme: "rehub-green",
  description:
    "符合 Google/Meta 政策：E-E-A-T 方法论 + Top 3 榜单 + 横向对比 + VS PK + 选型指南 + Quiz + FAQ + 合规抽屉 + 多联盟智能 Sub ID",
  content: {
    theme: "rehub-green",
    title: "2026 Independent Cloud Privacy & Security Suite Benchmarks",
    blocks: [
      {
        id: "blk_trust",
        type: "trust_header",
        enabled: true,
        props: {
          brandName: "CloudBench Independent Reviews",
          updatedText: "Re-tested December 2026 · Independent Editorial Site",
          disclosureText:
            "Advertiser Disclosure: CloudBench is an independent review publication, not an official brand website. We may earn a commission when you purchase through partner links at no extra cost to you.",
        },
      },
      {
        id: "blk_hero",
        type: "hero",
        enabled: true,
        label: "Overview",
        anchorId: "overview",
        props: {
          badge: "2026 HANDS-ON LAB BENCHMARK · 5 PROVIDERS TESTED",
          title: "Best Cloud Privacy & Security Suites of 2026: 14-Day Lab Results",
          subtitle:
            "We purchased retail plans across five leading providers, measured real-world edge latency across 12 regions, audited renewal pricing, and verified every 30-day refund policy.",
          ctaText: "Jump to #1 Lab Winner →",
          ctaUrl: "#top-picks",
        },
      },
      {
        id: "blk_methodology",
        type: "methodology_author",
        enabled: true,
        label: "Methodology",
        anchorId: "methodology",
        props: {
          heading: "Editorial Independence & Testing Methodology",
          authorName: "Daniel Chen, Lead Cloud Infrastructure Analyst",
          authorCredentials:
            "Former network reliability engineer with 9 years evaluating encrypted tunnels, zero-log audits, and SaaS pricing structures.",
          reviewedDate: "Last lab verification: December 18, 2026 · Re-audited every 30 days",
          independenceNote:
            "All subscriptions were bought anonymously using standard consumer accounts. Partner commissions never influence benchmark weights, lab measurements, or negative findings.",
          metrics: [
            {
              label: "Edge Throughput & Latency",
              weight: "30%",
              detail: "Automated 14-day ping & bandwidth probes across US, EU, and APAC nodes",
            },
            {
              label: "Third-Party Security Audits",
              weight: "25%",
              detail: "Verified external penetration tests, RAM-only servers, and encryption ciphers",
            },
            {
              label: "2-Year TCO & Renewal Clarity",
              weight: "25%",
              detail: "Compares intro promo rates against year-3 standard renewal fees",
            },
            {
              label: "Support SLA & Refund Execution",
              weight: "20%",
              detail: "Timed live-chat tickets and full refund turnaround verification",
            },
          ],
        },
      },
      {
        id: "blk_offer",
        type: "offer_box",
        enabled: true,
        label: "Editor's Pick",
        anchorId: "featured-deal",
        props: {
          title: "NordCloud Shield Pro — 2026 #1 Overall Winner",
          discountTag: "EDITOR'S PICK · 2-YR PLAN",
          rating: "9.6 / 10",
          oldPrice: "$11.99/mo standard",
          price: "$3.99/mo ($95.76 / 24 mos)",
          couponCode: "EDGE65",
          summary:
            "Led our 14-day latency test (median 18 ms overhead) with a published Q3 2026 no-logs audit and a verified 30-day refund policy. Standard renewal applies after 24 months unless canceled.",
          pros: [
            "Fastest sustained multi-region throughput (840 Mbps median)",
            "Published independent zero-log & RAM-only infrastructure audit",
            "Covers up to 10 devices with transparent 30-day refund SLA",
          ],
          cons: [
            "Lowest $3.99/mo rate requires 24-month upfront payment ($95.76)",
            "Renews at standard $11.99/mo rate after initial term if auto-renew stays on",
          ],
          ctaText: "View NordCloud Offer (Impact)",
          ctaUrl: "https://brand.sjv.io/c/284910/55210/1920?offer_id=55210&utm_medium=offer_box",
        },
      },
      {
        id: "blk_top_list",
        type: "top_list",
        enabled: true,
        label: "Top 3 Picks",
        anchorId: "top-picks",
        props: {
          heading: "Top 3 Lab-Tested Cloud Privacy Suites (2026)",
          items: [
            {
              rank: 1,
              title: "NordCloud Shield Pro",
              badge: "Best Overall Speed & Value",
              rating: "9.6 / 10",
              price: "$3.99/mo (2-yr)",
              couponCode: "EDGE65",
              summary:
                "Ideal for remote teams and streaming users who need minimal latency loss alongside audited privacy controls.",
              pros: ["840 Mbps median WireGuard throughput", "30-day verified refund", "10 simultaneous devices"],
              cons: ["Upfront 2-year billing required for $3.99/mo rate"],
              ctaText: "Check NordCloud Deal",
              ctaUrl: "https://brand.sjv.io/c/284910/55210/1920?offer_id=55210&src=toplist",
            },
            {
              rank: 2,
              title: "ProtonVault Enterprise",
              badge: "Best Open-Source Transparency",
              rating: "9.4 / 10",
              price: "$4.49/mo (2-yr)",
              couponCode: "VAULT40",
              summary:
                "Swiss-jurisdiction provider with fully open-source clients and strong compliance documentation for regulated workflows.",
              pros: [
                "100% open-source apps & reproducible builds",
                "Swiss privacy jurisdiction",
                "Strong multi-hop routing",
              ],
              cons: ["Slightly slower peak speeds on APAC relays", "Higher renewal price on annual tier"],
              ctaText: "Check ProtonVault Deal",
              ctaUrl: "https://track.hasoffers.com/aff_c?offer_id=88421&aff_id=4012&src=toplist",
            },
            {
              rank: 3,
              title: "FastEdge CDN Suite",
              badge: "Best for Developers & DevOps",
              rating: "9.1 / 10",
              price: "$9.00/mo (annual)",
              summary:
                "Built for engineering teams needing dedicated static egress IPs, CLI provisioning, and Terraform modules.",
              pros: ["Dedicated static IPs included", "Native Terraform & CLI support", "99.99% SLA credit guarantee"],
              cons: ["Overkill for casual home browsing", "No consumer streaming unlock profiles"],
              ctaText: "Check FastEdge Deal",
              ctaUrl: "https://trk.everflowclient.io/click?oid=33912&affid=778&src=toplist",
            },
          ],
        },
      },
      {
        id: "blk_compare",
        type: "comparison_table",
        enabled: true,
        label: "Compare All 5",
        anchorId: "compare-networks",
        props: {
          heading: "Full 5-Provider Lab Benchmark Matrix",
          columns: ["Provider", "Lab Score", "Best Use Case & Audit", "Intro Rate", "Official Partner Link"],
          rows: [
            {
              name: "NordCloud Shield Pro",
              rating: "9.6 / 10",
              highlight: "840 Mbps · Q3 2026 Audit · 30-day refund",
              price: "$3.99/mo",
              ctaText: "Visit NordCloud",
              ctaUrl: "https://brand.sjv.io/c/284910/55210/1920?offer_id=55210&src=table",
            },
            {
              name: "ProtonVault Enterprise",
              rating: "9.4 / 10",
              highlight: "Open-source · Swiss jurisdiction · 30-day refund",
              price: "$4.49/mo",
              ctaText: "Visit ProtonVault",
              ctaUrl: "https://track.hasoffers.com/aff_c?offer_id=88421&aff_id=4012&src=table",
            },
            {
              name: "FastEdge CDN Suite",
              rating: "9.1 / 10",
              highlight: "Static IPs + CLI · SOC2 Type II · 14-day refund",
              price: "$9.00/mo",
              ctaText: "Visit FastEdge",
              ctaUrl: "https://trk.everflowclient.io/click?oid=33912&affid=778&src=table",
            },
            {
              name: "CyberSafe Backup 365",
              rating: "8.9 / 10",
              highlight: "Encrypted cloud backup + tunnel · 30-day refund",
              price: "$2.99/mo",
              ctaText: "Visit CyberSafe",
              ctaUrl: "https://www.anrdoezrs.net/click-100293-14092?offer_id=10492&src=table",
            },
            {
              name: "EuroHost Managed NVMe",
              rating: "8.8 / 10",
              highlight: "EU GDPR isolated relays · ISO 27001 · 30-day refund",
              price: "$5.95/mo",
              ctaText: "Visit EuroHost",
              ctaUrl: "https://www.awin1.com/cread.php?awinmid=6610&awinaffid=99102&ued=https%3A%2F%2Feurohost.example",
            },
          ],
        },
      },
      {
        id: "blk_versus",
        type: "versus_box",
        enabled: true,
        label: "Head-to-Head",
        anchorId: "head-to-head",
        props: {
          heading: "Head-to-Head: NordCloud Shield Pro vs. ProtonVault Enterprise",
          leftName: "NordCloud Shield Pro",
          leftScore: "9.6 / 10",
          leftCtaText: "Choose NordCloud ($3.99/mo)",
          leftCtaUrl: "https://brand.sjv.io/c/284910/55210/1920?offer_id=55210&src=versus",
          rightName: "ProtonVault Enterprise",
          rightScore: "9.4 / 10",
          rightCtaText: "Choose ProtonVault ($4.49/mo)",
          rightCtaUrl: "https://track.hasoffers.com/aff_c?offer_id=88421&aff_id=4012&src=versus",
          specs: [
            { label: "Median Throughput (WireGuard)", leftValue: "840 Mbps", rightValue: "710 Mbps" },
            { label: "Client Source Code", leftValue: "Audited proprietary", rightValue: "100% Open Source" },
            { label: "Introductory 2-Year Rate", leftValue: "$3.99/mo ($95.76)", rightValue: "$4.49/mo ($107.76)" },
            { label: "Standard Renewal Rate", leftValue: "$11.99/mo", rightValue: "$9.99/mo" },
            {
              label: "Verified Refund Window",
              leftValue: "30 Days (tested: 48h)",
              rightValue: "30 Days (tested: 72h)",
            },
          ],
        },
      },
      {
        id: "blk_guide",
        type: "rich_media",
        enabled: true,
        label: "Buyer's Guide",
        anchorId: "buyers-guide",
        props: {
          html: "<h2>Buyer's Guide: How to Pick the Right Plan (and Avoid Renewal Traps)</h2><p>Headline monthly discounts rarely tell the whole story. Before committing to a multi-year cloud privacy subscription, evaluate three practical trade-offs we uncovered during testing:</p><ul><li><strong>Calculate 24-month total cash outlay, not just the monthly equivalent:</strong> A $3.99/mo promo typically bills $95.76 upfront. If you only need coverage for a 3-week business trip, a single-month plan costs less overall.</li><li><strong>Set a calendar reminder 14 days before renewal:</strong> Most consumer suites renew at 2x to 3x the introductory rate. ProtonVault offers a lower renewal jump than NordCloud if you plan to stay past year two without renegotiating.</li><li><strong>When you should skip all paid suites:</strong> If you only need basic DNS-over-HTTPS on a managed corporate laptop that already enforces a company zero-trust gateway, adding a consumer VPN can conflict with internal split-tunneling policies.</li></ul>",
        },
      },
      {
        id: "blk_quiz",
        type: "quiz",
        enabled: true,
        label: "Plan Finder",
        anchorId: "plan-finder",
        props: {
          heading: "15-Second Plan Finder: Which Suite Fits Your Workflow?",
          question: "Which factor matters most for your primary use case?",
          options: [
            "Fastest global throughput & lowest 2-year intro cost (NordCloud)",
            "Open-source transparency & Swiss privacy jurisdiction (ProtonVault)",
            "Dedicated static IPs & DevOps CLI automation (FastEdge)",
          ],
          resultTitle: "Recommended Match: NordCloud Shield Pro (9.6 / 10)",
          resultSubtitle:
            "Best balance of 840 Mbps measured speed, Q3 2026 no-logs audit, and 30-day money-back protection. Apply code EDGE65 at checkout.",
          ctaText: "View Matched Plan Details",
          ctaUrl: "https://brand.sjv.io/c/284910/55210/1920?offer_id=55210&src=quiz",
        },
      },
      {
        id: "blk_reviews",
        type: "social_proof",
        enabled: true,
        label: "Reader Notes",
        anchorId: "reader-feedback",
        props: {
          heading: "Verified Reader Experiences",
          reviews: [
            {
              author: "Marcus T. · Product Engineer (Austin, TX)",
              rating: "4.9",
              quote:
                "Appreciated seeing the actual renewal numbers side by side. Went with NordCloud for the 2-year term and confirmed ~790 Mbps on fiber.",
            },
            {
              author: "Hannah L. · Security Consultant (Berlin, DE)",
              rating: "4.8",
              quote:
                "The head-to-head table made the ProtonVault open-source trade-off clear. Easy choice for our EU compliance team.",
            },
          ],
        },
      },
      {
        id: "blk_faq",
        type: "faq_accordion",
        enabled: true,
        label: "FAQ",
        anchorId: "faq",
        props: {
          heading: "Frequently Asked Questions",
          includeSchema: true,
          items: [
            {
              question: "Are you affiliated with the brands reviewed on this page?",
              answer:
                "No. CloudBench is an independent editorial review site. We participate in affiliate programs (such as Impact, CJ, Awin, Everflow, and HasOffers/TUNE) and may earn a referral fee if you subscribe through our links, at zero extra cost to you.",
            },
            {
              question: "How often are prices and speed benchmarks updated?",
              answer:
                "Our team re-verifies pricing, coupon validity, and automated speed telemetry every 30 days. Every review page displays the most recent verification date in the header and methodology card.",
            },
            {
              question: "Can I get a full refund if a provider does not work on my network?",
              answer:
                "Yes. Four of the five providers above offer a 30-day money-back guarantee (FastEdge offers 14 days). During our December 2026 audit, both NordCloud and ProtonVault processed test refunds within 72 hours.",
            },
            {
              question: "Why does the renewal rate differ from the introductory monthly price?",
              answer:
                "Introductory discounts apply to your first multi-year billing cycle to attract new subscribers. Standard retail rates apply upon renewal unless you cancel or switch plans before your renewal date.",
            },
            {
              question: "How do anonymous click attribution parameters work?",
              answer:
                "When you click a partner link, an anonymous session ID is passed to the partner network solely to credit the referral. We do not collect, store, or sell personally identifiable information on this page.",
            },
          ],
        },
      },
      {
        id: "blk_footer",
        type: "compliance_footer",
        enabled: true,
        label: "Legal",
        anchorId: "legal",
        props: {
          presetRegion: "us_ftc",
          disclaimer:
            "FTC & GDPR Material Connection Disclosure: CloudBench Independent Reviews is an independent comparison publication and is not an official website of any vendor listed above. All trademarks belong to their respective owners. Clicking partner links may generate an affiliate commission at no extra cost to you.",
          copyright: "© 2026 CloudBench Independent Reviews. Editorial contact: editorial@cloudbench-reviews.example",
          policies: [
            {
              id: "policy-privacy",
              title: "Privacy & Cookie Policy",
              body: "This page uses zero third-party advertising trackers or invasive behavioral cookies. Clicking an outbound partner link attaches an anonymous random session identifier strictly for affiliate attribution in compliance with GDPR and CCPA.",
            },
            {
              id: "policy-terms",
              title: "Terms of Use & Editorial Policy",
              body: "All benchmark data, pricing, and refund timelines are verified periodically for informational purposes. Always confirm final checkout totals, taxes, and renewal terms directly on the provider's official checkout page.",
            },
            {
              id: "policy-contact",
              title: "About Us & Editorial Contact",
              body: "CloudBench Independent Reviews is operated by an independent cloud benchmarking editorial desk. To report a pricing change, request a correction, or contact our reviewers, email editorial@cloudbench-reviews.example.",
            },
          ],
          links: [
            { label: "Top Picks", url: "#top-picks" },
            { label: "Methodology", url: "#methodology" },
            { label: "Privacy Policy", url: "#policy-privacy" },
            { label: "Terms of Use", url: "#policy-terms" },
            { label: "Contact Us", url: "#policy-contact" },
          ],
        },
      },
    ],
    floating: {
      stickyBarEnabled: true,
      stickyBarText: "#1 Lab Winner: NordCloud Shield Pro · 30-Day Refund",
      stickyBarPrice: "$3.99/mo",
      stickyBarCtaText: "View Official Offer",
      stickyBarCtaUrl: "https://brand.sjv.io/c/284910/55210/1920?offer_id=55210&src=sticky",
      showAfterScroll: true,
      countdownEnabled: false,
      countdownText: "",
      countdownMinutes: 15,
      stickyTocEnabled: true,
    },
    tracking: {
      subIdParams: {},
      trackCtaClicks: true,
      autoSubIdEnabled: true,
      affiliateNetwork: "auto",
      customSubIdParam: "",
      subIdPlacement: "after_offer_id",
      clickIdSource: "auto",
      offerLinkSelector: "a[data-lp-cta], a[data-tc-direct], a[data-offer-link]",
      beaconEndpoint: "/cta/beacon",
    },
  },
};
