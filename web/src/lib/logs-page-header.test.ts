/**
 * @module web/src/lib/logs-page-header.test
 * #1644 P2 regression guard: ClickLog & ConversionLog use shared PageHeader instead of raw <header>/<h1>.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const PAGES_DIR = resolve(__dirname, "..", "pages");

describe("#1644 P2 ClickLog & ConversionLog PageHeader migration", () => {
  for (const file of ["ClickLog.tsx", "ConversionLog.tsx"]) {
    it(`${file} renders its toolbar header via shared PageHeader`, () => {
      const src = readFileSync(resolve(PAGES_DIR, file), "utf8");
      expect(src).toContain('import PageHeader from "../components/PageHeader"');
      expect(src).toContain("<PageHeader");
      expect(src).not.toContain('<h1 className="page-title');
    });
  }
});
