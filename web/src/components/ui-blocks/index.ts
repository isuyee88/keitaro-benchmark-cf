/**
 * @module web/src/components/ui-blocks
 * Issue #1641 Step 1: Mantine 9 UI blocks isolation layer and shared style/theme baseline.
 *
 * External `ui.mantine.dev`-style blocks live under this directory, separate from business
 * containers, so each block can be audited against the repository's `--tc-*` tokens and
 * interaction contracts. Overlay stacking / Escape ownership remains owned by
 * `web/src/lib/dialog-layer.ts` (single source of truth, #1545).
 */

/** Cross-page style baseline enforced by the #1641 audit (toolbar, column control, create action). */
export interface StyleConsistencyContract {
  /** Toolbar actions and custom-column controls align to the end of the row. */
  toolbarAlign: "end";
  /** Custom-column controls use the shared `columns` icon, not a page-specific gear. */
  columnPickerIcon: "columns";
  /** Create/Add/New primary actions share the Mantine `sm` size baseline. */
  createButtonSize: "sm";
}

export const UI_1641_BASELINE_CONTRACT: StyleConsistencyContract = {
  toolbarAlign: "end",
  columnPickerIcon: "columns",
  createButtonSize: "sm",
};

/**
 * Semantic `--tc-*` tokens every ui-block consumes. The theme-contract test asserts these exist
 * in `web/src/styles.css` for both light and dark themes (WCAG contrast is covered separately).
 */
export const UI_1641_REQUIRED_THEME_TOKENS = [
  "--tc-surface",
  "--tc-text",
  "--tc-text-muted",
  "--tc-border",
  "--tc-primary",
  "--tc-danger-bg",
  "--tc-danger-border",
  "--tc-pos",
  "--tc-neg",
] as const;
