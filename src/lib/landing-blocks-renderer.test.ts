import { describe, expect, it } from "vitest";
import { modularContentSchema } from "../../shared/landing-modular";
import { BUILTIN_LANDING_PRESETS } from "../../shared/landing-presets";
import {
  isSafeDisplayUrl,
  renderFloatingParts,
  renderModularBlocksHtml,
  renderTrackingPixelsHtml,
  resolveTrackingUrl,
} from "./landing-blocks-renderer";
import { assembleBuiltInModularLandingHtml } from "./landing-template-assembler";
import { MODULAR_BASE_CSS } from "./landing-themes-css";

describe("landing-blocks-renderer & inline tracking", () => {
  it("resolves {target}, {click_id}, and {block} macros in CTA URLs", () => {
    const out = resolveTrackingUrl(
      "{target}",
      "https://offer.example.com/deal?click_id=clk_9988",
      { subid: "{click_id}", sub1: "{block}" },
      "offer_1",
    );
    expect(out).toBe("https://offer.example.com/deal?click_id=clk_9988&subid=clk_9988&sub1=offer_1");
  });

  it("preserves {{offer:...}} dynamic placeholders safely without URL encoding", () => {
    expect(isSafeDisplayUrl("{{offer:42:url}}")).toBe(true);
    const out = resolveTrackingUrl(
      "{{offer:42:url}}",
      "https://offer.example.com/deal?click_id=clk_9988",
      { subid: "{click_id}" },
      "hero",
    );
    expect(out).toBe("{{offer:42:url}}");
  });

  it("renders per-block deviceVisibility classes, sanitized anchorId, and dynamic offerBinding", () => {
    const parsed = modularContentSchema.parse({
      blocks: [
        {
          id: "hero-mobile",
          type: "hero",
          enabled: true,
          deviceVisibility: "mobile",
          anchorId: "mobile-top",
          props: {
            title: "Mobile Deal",
            ctaText: "Go",
            ctaUrl: "{target}",
            offerBinding: { offerId: "77", mode: "dynamic" },
          },
        },
        {
          id: "offer-desktop",
          type: "offer_box",
          enabled: true,
          deviceVisibility: "desktop",
          anchorId: 'bad"xss',
          props: {
            title: "Desktop Offer",
            ctaText: "Claim",
            ctaUrl: "{target}",
            offerBinding: { offerId: "88", mode: "snapshot" },
          },
        },
      ],
    });

    const html = renderModularBlocksHtml(parsed.blocks, "https://trk.example.com/?click_id=c9", {
      subid: "{click_id}",
    });
    expect(html).toContain('<div id="mobile-top" class="mod-vis-mobile">');
    expect(html).toContain('href="{{offer:77:url}}"');
    expect(html).toContain('<div class="mod-vis-desktop">');
    expect(html).not.toContain("bad&quot;xss");
    expect(html).toContain("https://trk.example.com/?click_id=c9&amp;subid=c9");
    expect(MODULAR_BASE_CSS).toContain(".mod-vis-mobile{display:none!important}");
    expect(MODULAR_BASE_CSS).toContain(".mod-vis-desktop{display:none!important}");
  });

  it("renders all 10 composable blocks from presets safely", () => {
    const rehub = BUILTIN_LANDING_PRESETS.find((p) => p.id === "preset-rehub-topn");
    const push = BUILTIN_LANDING_PRESETS.find((p) => p.id === "preset-push-quiz");
    const versus = BUILTIN_LANDING_PRESETS.find((p) => p.id === "preset-versus-pk");
    expect(rehub && push && versus).toBeTruthy();

    const html1 = renderModularBlocksHtml(
      modularContentSchema.parse(rehub!.content).blocks,
      "https://trk.example.com/?click_id=c1",
      {
        subid: "{click_id}",
      },
    );
    expect(html1).toContain("mod-trust");
    expect(html1).toContain("mod-hero");
    expect(html1).toContain("mod-table");
    expect(html1).toContain("mod-list-card");
    expect(html1).toContain("mod-footer");
    expect(html1).toContain("subid=c1");

    const html2 = renderModularBlocksHtml(
      modularContentSchema.parse(push!.content).blocks,
      "https://trk.example.com/?click_id=c2",
      {},
    );
    expect(html2).toContain('data-quiz="1"');
    expect(html2).toContain("mod-reviews");

    const html3 = renderModularBlocksHtml(
      modularContentSchema.parse(versus!.content).blocks,
      "https://trk.example.com/?click_id=c3",
      {},
    );
    expect(html3).toContain("mod-vs-badge");
    expect(html3).toContain("mod-offer");
  });

  it("renders floating sticky bar and countdown", () => {
    const { topHtml, bottomHtml } = renderFloatingParts(
      {
        stickyBarEnabled: true,
        stickyBarText: "Save 50%",
        stickyBarPrice: "$49",
        stickyBarCtaText: "Claim",
        stickyBarCtaUrl: "{target}",
        showAfterScroll: true,
        countdownEnabled: true,
        countdownText: "Ends In",
        countdownMinutes: 10,
        stickyTocEnabled: true,
      },
      "https://trk.example.com/go",
      { sub1: "{block}" },
    );
    expect(topHtml).toContain("mod-countdown");
    expect(topHtml).toContain("mod-sticky-toc");
    expect(bottomHtml).toContain("mod-sticky-bar");
    expect(bottomHtml).toContain("sub1=sticky_bar");
  });

  it("injects only valid Pixel IDs and rejects XSS payloads", () => {
    const safe = renderTrackingPixelsHtml({
      subIdParams: {},
      metaPixelId: "1234567890123",
      googleAdsId: "AW-987654321",
      taboolaPixelId: "<script>alert(1)</script>",
      tiktokPixelId: "C123456789",
      customHeadHtml: "",
      trackCtaClicks: true,
    });
    expect(safe).toContain("fbq('init','1234567890123')");
    expect(safe).toContain("gtag('config','AW-987654321')");
    expect(safe).toContain("ttq.load");
    expect(safe).not.toContain("alert(1)");
  });

  it("assembles built-in theme skeleton without external template_url", async () => {
    const preset = BUILTIN_LANDING_PRESETS.find((p) => p.id === "preset-dark-fintech")!;
    const html = await assembleBuiltInModularLandingHtml(preset.content, "https://trk.example.com/?click_id=abc");
    expect(html).toContain('data-theme="dark-fintech"');
    expect(html).toContain("mod-sticky-bar");
    expect(html).toContain("subid=abc");
  });

  it("renders multi-step quiz funnel with progress, per-result offerBinding, XSS escaping, and legacy compat", () => {
    const parsed = modularContentSchema.parse({
      blocks: [
        {
          id: "q-multi",
          type: "quiz",
          enabled: true,
          props: {
            heading: "Find <script>x</script> Plan",
            showProgress: true,
            matchingDelayMs: 500,
            matchingText: "Matching...",
            trackParam: "sub_id_4",
            steps: [
              {
                id: "s1",
                question: "Priority?",
                subtitle: "Pick one",
                options: [
                  { id: "o1", label: "Speed", value: "speed", resultKey: "pro", weight: 2 },
                  { id: "o2", label: "Budget", value: "budget", resultKey: "starter", weight: 1 },
                ],
              },
              {
                id: "s2",
                question: "Seats?",
                subtitle: "",
                options: [{ id: "o3", label: "Team", value: "team", resultKey: "pro", weight: 2 }],
              },
            ],
            results: [
              {
                key: "pro",
                badge: "BEST",
                title: "Pro Tier",
                subtitle: "Fast",
                ctaText: "Go Pro",
                ctaUrl: "{target}",
                offerId: "77",
                offerMode: "dynamic",
              },
              {
                key: "starter",
                badge: "",
                title: "Starter Tier",
                subtitle: "Cheap",
                ctaText: "Go Starter",
                ctaUrl: "javascript:alert(1)",
                offerId: "",
                offerMode: "dynamic",
              },
            ],
          },
        },
        {
          id: "q-legacy",
          type: "quiz",
          enabled: true,
          props: {
            heading: "Legacy Quiz",
            question: "Single Q?",
            options: ["Opt A", "Opt B"],
            resultTitle: "Legacy Winner",
            resultSubtitle: "Sub",
            ctaText: "Continue",
            ctaUrl: "{target}",
          },
        },
      ],
    });

    const html = renderModularBlocksHtml(parsed.blocks, "https://trk.example.com/?click_id=c9", {});
    expect(html).toContain('data-quiz="1"');
    expect(html).toContain('data-quiz-track-param="sub_id_4"');
    expect(html).toContain('data-quiz-delay="500"');
    expect(html).toContain("data-quiz-progress");
    expect(html).toContain('data-quiz-step="0"');
    expect(html).toContain('data-quiz-step="1" hidden');
    expect(html).toContain("data-quiz-back");
    expect(html).toContain('data-quiz-result-key="pro"');
    expect(html).toContain('href="{{offer:77:url}}"');
    expect(html).toContain('data-lp-cta="quiz"');
    expect(html).not.toContain("<script>x</script>");
    expect(html).not.toContain("javascript:alert(1)");
    expect(html).toContain("Legacy Winner");
    expect(html).toContain("Opt A");

    const { bottomHtml } = renderFloatingParts(undefined, "https://trk.example.com/go", {});
    expect(bottomHtml).toContain("data-quiz-step");
    expect(bottomHtml).toContain("data-quiz-back");
    expect(bottomHtml).toContain("data-quiz-retake");
    expect(bottomHtml).toContain("data-quiz-track-param");
    // weight=0 must not be coerced to 1 via `|| 1`
    expect(bottomHtml).not.toContain("parseInt(b.getAttribute('data-quiz-weight')||'1',10)||1");
  });
});
