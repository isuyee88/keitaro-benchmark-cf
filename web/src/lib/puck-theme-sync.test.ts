import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const editorSrc = readFileSync(resolve(root, "web/src/components/PuckModularEditor.tsx"), "utf8");
const stylesSrc = readFileSync(resolve(root, "web/src/styles.css"), "utf8");

describe("#1676 Puck 富媒体编辑器主题同步契约", () => {
  it("PuckModularEditor 订阅 useResolvedTheme 并向容器写入 data-puck-theme 与 colorScheme", () => {
    expect(editorSrc).toContain('import { useResolvedTheme } from "../lib/theme";');
    expect(editorSrc).toContain("const resolvedTheme = useResolvedTheme();");
    expect(editorSrc).toContain('data-testid="puck-editor-shell"');
    expect(editorSrc).toContain("data-puck-theme={resolvedTheme}");
    expect(editorSrc).toContain("style={{ colorScheme: resolvedTheme }}");
    expect(editorSrc).toContain("text-[var(--tc-text)]");
  });

  it("styles.css 声明 [data-testid='puck-editor-shell'] 基础语义桥接（含画布与预览底色）", () => {
    expect(stylesSrc).toContain('[data-testid="puck-editor-shell"]');
    for (const token of [
      "--puck-color-surface: var(--tc-surface);",
      "--puck-color-surface-muted: var(--tc-surface-muted);",
      "--puck-color-border: var(--tc-border);",
      "--puck-color-text: var(--tc-text);",
      "--puck-canvas-color-bg: var(--tc-bg);",
      "--puck-canvas-preview-color-bg: var(--tc-surface);",
      "--puck-color-focus-ring: var(--tc-focus-ring);",
    ]) {
      expect(stylesSrc, `styles.css 应包含 ${token}`).toContain(token);
    }
  });

  it("styles.css 为 soft / dark / dark-hc 均提供 Puck 阶梯色覆盖", () => {
    expect(stylesSrc).toContain('[data-theme="soft"] [data-testid="puck-editor-shell"]');
    expect(stylesSrc).toContain('[data-theme="dark"] [data-testid="puck-editor-shell"]');
    expect(stylesSrc).toContain('[data-theme="dark-hc"] [data-testid="puck-editor-shell"]');
    expect(stylesSrc).toContain("--puck-color-grey-12: #1f1f23;");
    expect(stylesSrc).toContain("--puck-color-grey-12: #0a0a0c;");
    expect(stylesSrc).toContain("--puck-color-azure-09: #2c4a68;");
    expect(stylesSrc).toContain("--puck-color-selection-border: var(--puck-color-azure-08);");
  });
});
