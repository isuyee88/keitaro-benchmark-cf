---
name: impeccable-critique
description: "Interaction Logic & UX Critique skill adapted from pbakaus/impeccable (critique + operate mode). Evaluates Operate-surface workflows, interactive states, overlay/portal escaping, keyboard & touch affordances, form action completeness, destructive guards, and desktop/mobile user journeys."
---

# Interaction Logic Review (`impeccable-critique`)

Adapted from **pbakaus/impeccable** (`critique` + `operate` mode) for `keitaro-benchmark-cf` (`web/`).

## Operate-Surface Principles
Our tracking platform (`Dashboard`, `Campaigns`, `Offers`, `Flows`, `Logs`, `Reports`, `Settings`) is an **Operate** surface: users complete high-frequency operational tasks where scanability, predictability, and zero-friction interaction outrank decoration.

## Interaction Logic Audit Checklist
1. **Interactive State Completeness & Immediate Feedback**: Every control/view handles `default`, `hover`, `focus`, `active`, `disabled`, `loading`, `empty`, and `error`. Multi-state toggles (e.g. `auto -> light -> dark`) must produce immediate visible feedback on first click when system theme already matches light.
2. **Overlays, Portals & Focus Restoration (#1545)**: Dropdowns, popovers, column pickers, and context menus inside `overflow: hidden` or `overflow: auto` containers must use portals / `position: fixed` / `<dialog>` so they never clip; closing via Cancel or `Esc` restores focus to the trigger.
3. **Navigation, Accordion Exclusion & URL State (#1651)**: Sibling collapsible sidebar groups collapse mutually; expand chevrons match visual state (`>` collapsed vs `v` expanded); filters, tabs, pagination, numeric column sort order, and drawer/modal context preserve expected state across refresh and cross-page links.
4. **Form Action Completeness & Destructive Flows (#1546 / #1836)**: Every editor/form sticky action bar must provide a complete action loop (Save + Cancel/Back), clear validation timing (`role="alert"`), unsaved-changes awareness, and explicit confirmation on destructive actions.
5. **Desktop vs. Mobile Ergonomics (#1541)**:
   - **Desktop (`1280px+`)**: Keyboard navigation (`Tab`, `Esc`, `Enter`), visible focus rings, hover-only affordances not hiding critical actions, dense table scannability.
   - **Mobile (`375–390px`)**: Touch targets `>= 24×24px` hard floor (WCAG 2.2 2.5.8 AA) and `>= 44×44px` target for primary controls, no drag-vs-scroll conflicts, drawers/modals scrollable with sticky action footers.

## Heuristic Scoring & Severity
Score key journeys 0–10 (Clarity, Efficiency, State Coverage, Error Recovery, Mobile Ergonomics) and tag findings **P0–P3** (`P0` Blocking, `P1` Major, `P2` Minor, `P3` Polish).
