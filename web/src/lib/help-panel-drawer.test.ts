/**
 * @module web/src/lib/help-panel-drawer.test
 * Regression checks for #1644 P1 HelpPanel migration from Modal to right-side TcDetailDrawer.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("HelpPanel right-drawer migration (#1644 P1)", () => {
  it("renders HelpPanel inside TcDetailDrawer instead of Modal while keeping help-panel-body testid", () => {
    const src = readFileSync(resolve(__dirname, "../components/HelpPanel.tsx"), "utf8");
    expect(src).toContain('import TcDetailDrawer from "./TcDetailDrawer"');
    expect(src).not.toContain('import Modal from "./Modal"');
    expect(src).toContain("<TcDetailDrawer");
    expect(src).toContain('data-testid="help-panel-body"');
  });
});
