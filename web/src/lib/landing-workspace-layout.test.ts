import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  isRichMutexActive,
  transitionFocusRichMedia,
  transitionSelectContentTab,
  transitionTopPanel,
} from "./landing-workspace-layout";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("landing-workspace-layout mutual exclusion", () => {
  it("activates mutex only on local landing pages in the rich (Puck) tab", () => {
    expect(isRichMutexActive("rich", true)).toBe(true);
    expect(isRichMutexActive("html", true)).toBe(false);
    expect(isRichMutexActive("template", true)).toBe(false);
    expect(isRichMutexActive("rich", false)).toBe(false);
  });

  it("expanding top dual-panel auto-collapses Puck; collapsing top auto-expands Puck", () => {
    const expandedTop = transitionTopPanel({ topCollapsed: true, richCollapsed: false }, false, "rich", true);
    expect(expandedTop).toEqual({ topCollapsed: false, richCollapsed: true });

    const collapsedTop = transitionTopPanel(expandedTop, true, "rich", true);
    expect(collapsedTop).toEqual({ topCollapsed: true, richCollapsed: false });
  });

  it("clicking/focusing Puck auto-collapses top dual-panel and expands Puck", () => {
    expect(transitionFocusRichMedia()).toEqual({ topCollapsed: true, richCollapsed: false });
  });

  it("HTML and ZIP/template tabs remain unaffected and never collapse when top panel is open", () => {
    const onHtml = transitionSelectContentTab({ topCollapsed: false, richCollapsed: true }, "html", true);
    expect(onHtml).toEqual({ topCollapsed: false, richCollapsed: false });

    const toggledOnHtml = transitionTopPanel(onHtml, false, "html", true);
    expect(toggledOnHtml).toEqual({ topCollapsed: false, richCollapsed: false });

    const onTemplate = transitionSelectContentTab({ topCollapsed: false, richCollapsed: false }, "template", true);
    expect(onTemplate).toEqual({ topCollapsed: false, richCollapsed: false });

    const backToRich = transitionSelectContentTab(onTemplate, "rich", true);
    expect(backToRich).toEqual({ topCollapsed: true, richCollapsed: false });
  });
});

describe("Puck editor theme synchronization (light / soft / dark / dark-hc / auto)", () => {
  it("aliases Puck global surface, text, border, canvas and palette tokens in styles.css", () => {
    const css = read("../styles.css");
    expect(css).toContain('[data-testid="puck-editor-shell"]');
    expect(css).toContain("--puck-color-surface: var(--tc-surface);");
    expect(css).toContain("--puck-color-text: var(--tc-text);");
    expect(css).toContain("--puck-color-border: var(--tc-border);");
    expect(css).toContain("--puck-canvas-color-bg: var(--tc-bg);");
    expect(css).toContain('[data-theme="dark"] [data-testid="puck-editor-shell"]');
    expect(css).toContain('[data-theme="dark-hc"] [data-testid="puck-editor-shell"]');
    expect(css).toContain("--puck-color-white: var(--tc-surface);");
    expect(css).toContain("--puck-color-grey-12: var(--tc-bg);");
  });

  it("wires useResolvedTheme and colorScheme into PuckModularEditor", () => {
    const src = read("../components/PuckModularEditor.tsx");
    expect(src).toContain("useResolvedTheme");
    expect(src).toContain("colorScheme: resolvedTheme");
    expect(src).toContain("data-puck-theme={resolvedTheme}");
  });

  it("places LandingRoutingPanel back beside basic settings inside the collapsible top card", () => {
    const ws = read("../components/LandingEditorWorkspace.tsx");
    expect(ws).toContain('data-testid="landing-top-settings-card"');
    expect(ws).toContain('data-testid="landing-rules-panel"');
    expect(ws).toContain('data-testid="landing-rich-collapsed-bar"');
    expect(ws).toContain('data-testid="landing-top-done-btn"');
    expect(ws).not.toContain('data-testid="landing-tab-rules"');
  });
});
