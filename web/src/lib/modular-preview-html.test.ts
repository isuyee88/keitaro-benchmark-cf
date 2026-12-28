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

  it("renders dark-fintech theme tokens when switched", () => {
    const content = modularContentSchema.parse({
      theme: "dark-fintech",
      blocks: [{ id: "b1", type: "hero", enabled: true, props: { title: "Dark Hero" } }],
    });
    const html = buildModularPreviewHtml(content);

    expect(html).toContain('data-theme="dark-fintech"');
    expect(html).toContain("Dark Hero");
    expect(html).toContain("--bg:#070b14");
    expect(html).not.toContain("undefined<script>");
  });
});
