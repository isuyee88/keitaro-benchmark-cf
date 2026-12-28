import { describe, expect, it } from "vitest";
import { createDefaultBlock } from "./landing-block-defaults";
import { auditModularLandingCompliance } from "./landing-compliance-audit";
import { BUILTIN_LANDING_PRESETS } from "./landing-presets-data";

describe("landing-compliance-audit: built-in presets & ad-platform guardrails", () => {
  it("passes 100% of built-in landing presets with zero blockers and zero warnings", () => {
    expect(BUILTIN_LANDING_PRESETS.length).toBeGreaterThanOrEqual(10);
    for (const preset of BUILTIN_LANDING_PRESETS) {
      const report = auditModularLandingCompliance(preset.content, preset.channel);
      expect(
        { id: preset.id, blockers: report.blockers, warnings: report.warnings },
        `Preset ${preset.id} (${preset.channel}) must have 0 compliance blockers and 0 warnings`,
      ).toEqual({
        id: preset.id,
        blockers: [],
        warnings: [],
      });
      expect(report.passed).toBe(true);
      expect(report.score).toBe(100);
    }
  });

  it("createDefaultBlock('compliance_footer') includes standalone domain-adaptive legal links", () => {
    const footer = createDefaultBlock("compliance_footer");
    const links = footer.props.links as Array<{ label: string; url: string }>;
    expect(links.map((l) => l.url)).toEqual(["/privacy", "/terms", "/disclaimer", "/contact"]);
    expect(String(footer.props.copyright)).toContain("{contact_email}");
  });

  it("blocks fake countdown dark patterns and immediate sticky bars", () => {
    const base = BUILTIN_LANDING_PRESETS.find((p) => p.id === "preset-coupon-hub")!;
    const bad = {
      ...base.content,
      floating: {
        ...base.content.floating!,
        countdownEnabled: true,
        countdownText: "Flash Coupon Expires In",
        countdownMinutes: 15,
        showAfterScroll: false,
      },
    };
    const report = auditModularLandingCompliance(bad, "cps");
    expect(report.passed).toBe(false);
    expect(report.blockers.map((b) => b.code)).toContain("FAKE_COUNTDOWN_DARK_PATTERN");
    expect(report.blockers.map((b) => b.code)).toContain("INTRUSIVE_IMMEDIATE_STICKY_BAR");
  });

  it("blocks dead #policy-* links when compliance_footer.policies is missing", () => {
    const badFooter = createDefaultBlock("compliance_footer", "blk_f");
    badFooter.props.links = [
      { label: "Privacy Policy", url: "#policy-privacy" },
      { label: "Terms of Use", url: "#policy-terms" },
      { label: "Contact", url: "#policy-contact" },
    ];
    delete badFooter.props.policies;
    const report = auditModularLandingCompliance(
      {
        theme: "rehub-green",
        blocks: [
          createDefaultBlock("trust_header", "b1"),
          createDefaultBlock("methodology_author", "b2"),
          createDefaultBlock("top_list", "b3"),
          badFooter,
        ],
      },
      "cps",
    );
    expect(report.passed).toBe(false);
    expect(report.blockers.map((b) => b.code)).toContain("DEAD_POLICY_ANCHORS");
  });

  it("blocks native pages without advertorial/sponsored label and fintech pages without risk disclaimer", () => {
    const header = createDefaultBlock("trust_header", "b1");
    header.props.brandName = "Daily News";
    header.props.updatedText = "Dec 2026";
    header.props.disclosureText = "We may earn a commission on links.";
    const report = auditModularLandingCompliance(
      {
        theme: "dark-fintech",
        blocks: [
          header,
          createDefaultBlock("comparison_table", "b2"),
          createDefaultBlock("offer_box", "b3"),
          createDefaultBlock("compliance_footer", "b4"),
        ],
      },
      "native",
    );
    expect(report.passed).toBe(false);
    expect(report.blockers.map((b) => b.code)).toContain("NATIVE_MISSING_ADVERTORIAL_LABEL");
    expect(report.blockers.map((b) => b.code)).toContain("FINTECH_MISSING_RISK_DISCLAIMER");
  });

  it("blocks thin bridge pages, fake scarcity claims, and smart forms collecting email without consent", () => {
    const sf = createDefaultBlock("smart_form", "b_sf");
    sf.props.stepsJson = JSON.stringify([
      {
        id: "s1",
        title: "Contact",
        fields: [{ id: "f1", name: "email", label: "Email", type: "email", required: true }],
      },
    ]);
    const report = auditModularLandingCompliance(
      {
        theme: "minimal-bridge",
        blocks: [createDefaultBlock("trust_header", "b1"), sf, createDefaultBlock("compliance_footer", "b3")],
        floating: {
          stickyBarEnabled: true,
          stickyBarText: "Your Spot Is Reserved — 100% Guaranteed Profit",
          stickyBarCtaText: "Claim",
          stickyBarCtaUrl: "{target}",
          showAfterScroll: true,
          countdownEnabled: false,
          countdownMinutes: 15,
          stickyTocEnabled: false,
        },
      },
      "search",
    );
    expect(report.passed).toBe(false);
    const codes = report.blockers.map((b) => b.code);
    expect(codes).toContain("THIN_BRIDGE_PAGE_RISK");
    expect(codes).toContain("MISSING_EEAT_METHODOLOGY");
    expect(codes).toContain("PROHIBITED_DECEPTIVE_CLAIMS");
    expect(codes).toContain("SMART_FORM_MISSING_CONSENT");
  });
});
