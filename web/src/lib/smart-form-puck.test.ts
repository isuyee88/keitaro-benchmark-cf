import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultBlock } from "../../../shared/landing-block-defaults";
import { renderModularBlocksHtml } from "../../../src/lib/landing-blocks-renderer";
import { buildSmartFormBlock } from "../components/puck-block-smart-form";
import { modularContentToPuckData, puckDataToModularContent } from "./puck-landing-adapter";

beforeEach(() => {
  vi.stubGlobal("React", { createElement, Fragment });
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Issue #1686 Smart Form Puck block & Worker renderer", () => {
  it("renders SmartFormPreview inside Puck with stepper, theme tokens, and conditional field", () => {
    const cfg = buildSmartFormBlock("var(--tc-primary)");
    const html = renderToStaticMarkup(
      createElement(
        MantineProvider,
        { env: "test" as const },
        cfg.render(cfg.defaultProps as never) as ReturnType<typeof createElement>,
      ),
    );
    expect(html).toContain('data-testid="puck-block-smart_form"');
    expect(html).toContain('data-testid="smart-form-wizard"');
    expect(html).toContain("Step 1 / 2");
    expect(html).toContain("Monthly Ad Spend (USD)");
    expect(html).toContain("Preferred Native Network");
    expect(html).toContain("var(--tc-surface)");
  });

  it("round-trips smart_form through Puck adapter and renders semantic Worker HTML", () => {
    const block = createDefaultBlock("smart_form", "blk_sf_1");
    const content = {
      theme: "rehub-green" as const,
      title: "",
      subtitle: "",
      badge: "",
      heroImage: "",
      ctaText: "Continue",
      ctaUrl: "{target}",
      disclaimer: "",
      richBodyHtml: "",
      items: [],
      blocks: [block],
    };
    const puck = modularContentToPuckData(content);
    const back = puckDataToModularContent(puck, content);
    expect(back.blocks?.[0]?.type).toBe("smart_form");

    const html = renderModularBlocksHtml([block], "https://offer.example/go");
    expect(html).toContain("mod-smart-form");
    expect(html).toContain("Interactive Budget &amp; ROI Estimator");
    expect(html).toContain("data-smart-form=");
  });
});
