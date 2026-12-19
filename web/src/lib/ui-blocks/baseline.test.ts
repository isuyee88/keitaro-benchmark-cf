import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { UI_1641_BASELINE_CONTRACT, UI_1641_REQUIRED_THEME_TOKENS } from "../../components/ui-blocks/index";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("Issue #1641 Step 1 UI baseline contract", () => {
  it("pins the shared toolbar, column-picker and create-button style baseline", () => {
    expect(UI_1641_BASELINE_CONTRACT).toEqual({
      toolbarAlign: "end",
      columnPickerIcon: "columns",
      createButtonSize: "sm",
    });
  });

  it("declares every ui-block design token in styles.css and overrides core semantics for dark", () => {
    const css = read("../../styles.css");
    for (const token of UI_1641_REQUIRED_THEME_TOKENS) {
      expect(css, `${token} must be declared in styles.css`).toContain(`${token}:`);
    }
    const dark = /\[data-theme="dark"\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    for (const token of [
      "--tc-surface",
      "--tc-text",
      "--tc-text-muted",
      "--tc-border",
      "--tc-danger-bg",
      "--tc-danger-border",
      "--tc-pos",
      "--tc-neg",
    ]) {
      expect(dark, `${token} must have a dark-theme override`).toContain(`${token}:`);
    }
  });

  it("maps Mantine semantic variables onto the shared --tc-* tokens (single source)", () => {
    const provider = read("../../components/TcMantineProvider.tsx");
    expect(provider).toContain('"--mantine-color-body": "var(--tc-surface)"');
    expect(provider).toContain('"--mantine-color-text": "var(--tc-text)"');
    expect(provider).toContain('"--mantine-color-default-border": "var(--tc-border-strong)"');
  });
});
