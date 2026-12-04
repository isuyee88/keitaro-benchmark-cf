---
name: gstack-design-review
description: "Visual & Appearance QA skill adapted from garrytan/gstack (design-review). Audits visual consistency, typography, spacing, light/dark theme contrast, responsive desktop (1280/1440px) & mobile (375/390px) layout, text overflow/wrapping, and AI-slop patterns in React + Mantine 9 + Tailwind CSS."
---

# Appearance Review (`gstack-design-review`)

Adapted from **garrytan/gstack** (`design-review`) for `keitaro-benchmark-cf` (`web/`).

## Scope & Viewports
- **Desktop**: `1440×900` and `1280×800`
- **Mobile**: `390×844` (iPhone 14) and `375×812` (iPhone SE/mini)
- **Themes**: Light (`[data-theme="light"]`) & Dark (`[data-theme="dark"]`) via `--tc-*` CSS tokens in `web/src/styles.css`.

## Visual Audit Checklist
1. **Layout & Responsive Integrity**: Zero horizontal page overflow (`scrollWidth <= innerWidth`) on mobile; sidebars/filters collapse cleanly; pinned table columns do not starve mobile scroll area.
2. **Typography & String Wrapping**: Page titles, KPI values, badges, and long unsegmented strings (URLs, 32+ char IDs, click/sub IDs, user-agents) wrap or truncate (`overflow-wrap: anywhere` / `truncate`) without overlapping siblings.
3. **Spacing & Alignment**: Consistent padding in modals, cards, toolbars, and grid/flex containers; no hardcoded pixel widths (`w-[464px]`, `grid-cols-[211px_374px]`) breaking narrow viewports.
4. **Visual Hierarchy & Surface Contrast**: Clear primary/secondary/muted text contrast in both light and dark modes; consistent Mantine 9 + Tailwind token usage without ad-hoc colors.
5. **Tables & Data Density**: Sticky headers, readable cell padding, clean badge/action alignment, no clipped dropdowns inside `overflow: hidden` containers.

## Severity Grading
- **P0 (Blocking)**: Visual overlap/clipping hiding controls or unreadable content.
- **P1 (Major)**: Broken mobile layout, horizontal page overflow, severe contrast/alignment defect.
- **P2 (Minor)**: Inconsistent spacing, awkward wrapping, minor token mismatch.
- **P3 (Polish)**: Subtle visual refinement.
