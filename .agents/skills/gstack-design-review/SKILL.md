---
name: gstack-design-review
description: "Visual & Appearance QA skill adapted from garrytan/gstack (design-review). Audits visual consistency, typography, spacing, light/dark theme contrast, dark-mode white-patch regressions, i18n zero-leakage, responsive desktop (1280/1440px) & mobile (375/390px) layout, text overflow/wrapping, and AI-slop patterns in React + Mantine 9 + Tailwind CSS."
---

# Appearance Review (`gstack-design-review`)

Adapted from **garrytan/gstack** (`design-review`) for `keitaro-benchmark-cf` (`web/`).

## Scope & Viewports
- **Desktop**: `1440×900` and `1280×800`
- **Mobile**: `390×844` (iPhone 14) and `375×812` (iPhone SE/mini)
- **Themes**: Light (`[data-theme="light"]`), Soft (`[data-theme="soft"]`), Dark (`[data-theme="dark"]`) & High-Contrast Dark (`[data-theme="dark-hc"]`) via `--tc-*` CSS tokens in `web/src/styles.css`.

## Visual Audit Checklist
1. **Probe Truth Verification (Anti-False-Green)**: Before grading visuals, verify that screenshot pixels match probe metadata (`theme`, `lang`, `scrollY`, `sidebarExpanded`). Explicitly separate **product UI defects** from **audit-script defects**.
2. **Layout, Density & Responsive Integrity**: Zero horizontal page overflow (`scrollWidth <= innerWidth`) on mobile; sidebars/filters collapse cleanly; pinned table columns do not starve mobile scroll area; no unrequested bottom whitespace voids on list/editor pages (#1685).
3. **Typography, i18n Zero-Leakage & String Wrapping**: Zero mixed-language leakage (e.g. English chart axes/legends in `zh-CN` or leftover CJK in `en-US`, #1549); avoid literal translations; long unsegmented strings (URLs, 32+ char IDs, click/sub IDs) wrap or truncate without overlapping siblings.
4. **Spacing & Alignment**: Consistent padding in modals, cards, toolbars, and grid/flex containers; numeric table headers right-aligned with numeric cells; summary rows (`Σ`) highlight the full row rather than only the first cell; no hardcoded pixel widths breaking narrow viewports.
5. **Visual Hierarchy, Semantic Color & Dark-Mode Parity**: WCAG AA contrast (`>= 4.5:1` text, `>= 3:1` UI icons including dark topbars in light mode); zero glaring white un-themed sub-containers/canvases/editors in Dark Mode (#1676); negative financial KPIs use semantic red and standard `-$3.55` sign placement; Top-N panels show readable names rather than raw numeric IDs.
6. **Tables & Data Visualization**: Sticky headers, low header icon clutter, aligned chart time-buckets with recent records, clear empty states instead of flatline zero charts.

## Severity Grading
- **P0 (Blocking)**: Visual overlap/clipping hiding controls, unreadable content, or broken theme/locale rendering.
- **P1 (Major)**: Broken mobile layout, horizontal page overflow, dark-mode white-patch (#1676), severe contrast/i18n/alignment defect.
- **P2 (Minor)**: Inconsistent spacing, awkward wrapping, minor token mismatch, non-blocking density polish.
- **P3 (Polish)**: Subtle visual refinement.
