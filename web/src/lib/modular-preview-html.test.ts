import { describe, expect, it } from "vitest";
import { modularContentSchema } from "../../../shared/landing-modular";
import { BUILTIN_LANDING_PRESETS } from "../../../shared/landing-presets";
import { buildModularPreviewHtml } from "./modular-preview-html";

describe("web/src/lib/modular-preview-html", () => {
  it("renders a full self-contained HTML preview matching the selected theme and blocks", () => {
    const preset = BUILTIN_LANDING_PRESETS[0];
    const content = modularContentSchema.parse(preset.content);
    const html = buildModularPreviewHtml(content, "Demo Preview");

    expect(html).toContain("<!doctype html>");
    expect(html).toContain(`data-theme="${content.theme}"`);
    expect(html).toContain("<title>Demo Preview</title>");
    expect(html).toContain("mod-hero");
    expect(html).not.toContain('data-slot="blocks"');
  });

  it("renders dark-fintech theme tokens and preserves dollar replacement patterns without corruption", () => {
    const content = modularContentSchema.parse({
      theme: "dark-fintech",
      floating: { stickyTocEnabled: true },
      blocks: [
        {
          id: "b1",
          type: "hero",
          enabled: true,
          anchorId: "overview",
          label: "Overview",
          props: { title: "Save $$99 & $& Today" },
        },
        {
          id: "b2",
          type: "faq_accordion",
          enabled: true,
          anchorId: "faq",
          label: "FAQ",
          props: { title: "FAQ", items: [{ question: "Q1", answer: "A1" }] },
        },
      ],
    });
    const html = buildModularPreviewHtml(content);

    expect(html).toContain('data-theme="dark-fintech"');
    expect(html).toContain("Save $$99 &amp; $&amp; Today");
    expect(html).toContain("--bg:#070b14");
    expect(html).toContain('href="#overview"');
    expect(html).not.toContain("undefined<script>");
  });
});
