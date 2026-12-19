/**
 * WCAG 2.1 SC 1.4.11 regression guard (#1644 P1):
 * Ensures dark & dark-hc `--tc-border` interactive control borders achieve >= 3.0:1
 * contrast against both `--tc-surface` and `--tc-bg`.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function linearize(channel: number): number {
  const s = channel / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex: string): number {
  const normalized = hex.trim().replace(/^#/, "");
  const value = Number.parseInt(normalized, 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function readThemeVar(css: string, theme: string, varName: string): string {
  const blockMatch = css.match(new RegExp(`\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`));
  if (!blockMatch) throw new Error(`Theme block not found: ${theme}`);
  const varMatch = blockMatch[1].match(new RegExp(`${varName}\\s*:\\s*(#[0-9a-fA-F]{6})`));
  if (!varMatch) throw new Error(`Variable ${varName} not found in theme ${theme}`);
  return varMatch[1];
}

describe("dark mode --tc-border WCAG 1.4.11 contrast", () => {
  const css = readFileSync(resolve(__dirname, "../styles.css"), "utf8");

  it("dark theme --tc-border achieves >= 3.0:1 against surface and bg", () => {
    const border = readThemeVar(css, "dark", "--tc-border");
    const surface = readThemeVar(css, "dark", "--tc-surface");
    const bg = readThemeVar(css, "dark", "--tc-bg");
    expect(contrastRatio(border, surface)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(border, bg)).toBeGreaterThanOrEqual(3);
  });

  it("dark-hc theme --tc-border achieves >= 3.0:1 against surface and bg", () => {
    const border = readThemeVar(css, "dark-hc", "--tc-border");
    const surface = readThemeVar(css, "dark-hc", "--tc-surface");
    const bg = readThemeVar(css, "dark-hc", "--tc-bg");
    expect(contrastRatio(border, surface)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(border, bg)).toBeGreaterThanOrEqual(3);
  });
});
