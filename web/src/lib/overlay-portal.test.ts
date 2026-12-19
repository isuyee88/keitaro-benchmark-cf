/**
 * @module web/src/lib/overlay-portal.test
 * #1644 P2 regression guards:
 * 1) EntityListToolbar / EntityColumnsPopover / EntityRowActions tooltips mount via `withinPortal`
 *    so table/toolbar overflow containers never clip hover hints.
 * 2) HeaderMenu registers with `useEscapeLayer` so nested overlays consume Esc in LIFO order.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const COMPONENTS_DIR = resolve(__dirname, "..", "components");

function readComponent(relPath: string): string {
  return readFileSync(resolve(COMPONENTS_DIR, relPath), "utf8");
}

describe("#1644 P2 overlay portal & escape layer contracts", () => {
  it("mounts every Tooltip in EntityListToolbar, EntityColumnsPopover, and EntityRowActions withinPortal", () => {
    for (const file of [
      "entity-list/EntityListToolbar.tsx",
      "entity-list/EntityColumnsPopover.tsx",
      "entity-list/EntityRowActions.tsx",
    ]) {
      const src = readComponent(file);
      const tooltips = src.match(/<Tooltip\b[^>]*>/g) ?? [];
      expect(tooltips.length, `${file} should contain Tooltip tags`).toBeGreaterThan(0);
      for (const tag of tooltips) {
        expect(tag, `${file} Tooltip must set withinPortal: ${tag}`).toContain("withinPortal");
      }
    }
  });

  it("registers HeaderMenu with useEscapeLayer when open", () => {
    const src = readComponent("HeaderMenu.tsx");
    expect(src).toContain('from "../lib/dialog-layer"');
    expect(src).toMatch(/useEscapeLayer\(\s*closeReturnFocus\s*,\s*open\s*\)/);
  });
});
