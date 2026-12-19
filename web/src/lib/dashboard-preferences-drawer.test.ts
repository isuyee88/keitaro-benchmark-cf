/**
 * @module web/src/lib/dashboard-preferences-drawer.test
 * #1644 P1 regression guard: DashboardPreferences renders via right-side TcDetailDrawer with sticky footer.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const COMPONENTS_DIR = resolve(__dirname, "..", "components");

describe("#1644 P1 DashboardPreferences right-drawer migration", () => {
  it("uses TcDetailDrawer instead of centered Modal", () => {
    const src = readFileSync(resolve(COMPONENTS_DIR, "DashboardPreferences.tsx"), "utf8");
    expect(src).toContain('import TcDetailDrawer from "./TcDetailDrawer"');
    expect(src).toContain("<TcDetailDrawer");
    expect(src).not.toContain('import Modal from "./Modal"');
  });

  it("supports sticky footer slot in TcDetailDrawer", () => {
    const src = readFileSync(resolve(COMPONENTS_DIR, "TcDetailDrawer.tsx"), "utf8");
    expect(src).toContain('data-testid="detail-drawer-footer"');
    expect(src).toContain("footer?: ReactNode");
  });
});
