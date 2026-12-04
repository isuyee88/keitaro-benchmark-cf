---
name: impeccable-critique
description: "Interaction Logic & UX Critique skill adapted from pbakaus/impeccable (critique + operate mode). Evaluates Operate-surface workflows, interactive states, overlay/portal escaping, keyboard & touch affordances, destructive guards, and desktop/mobile user journeys."
---

# Interaction Logic Review (`impeccable-critique`)

Adapted from **pbakaus/impeccable** (`critique` + `operate` mode) for `keitaro-benchmark-cf` (`web/`).

## Operate-Surface Principles
Our tracking platform (`Dashboard`, `Campaigns`, `Offers`, `Flows`, `Logs`, `Reports`, `Settings`) is an **Operate** surface: users complete high-frequency operational tasks where scanability, predictability, and zero-friction interaction outrank decoration.

## Interaction Logic Audit Checklist
1. **Interactive State Completeness**: Every control/view handles `default`, `hover`, `focus`, `active`, `disabled`, `loading` (skeleton/inline feedback), `empty` (actionable guidance), and `error` (recoverable retry).
2. **Overlays, Portals & Clipping**: Dropdowns, popovers, column pickers, and context menus inside `overflow: hidden` or `overflow: auto` containers (tables, cards, drawers) must use portals / `position: fixed` / `<dialog>` so they never clip.
3. **Navigation & URL State**: Filters, tabs, pagination, sort order, and drawer/modal context preserve expected state across refresh, back/forward, and cross-page links (e.g., EntityEditor `Log` button -> Logs).
4. **Form & Destructive Flows**: Clear validation timing, unsaved-changes awareness, explicit confirmation on destructive actions, and zero ambiguous button affordances across screens.
5. **Desktop vs. Mobile Ergonomics**:
   - **Desktop (`1280px+`)**: Keyboard navigation (`Tab`, `Esc`, `Enter`), focus rings, hover-only affordances not hiding critical actions, dense table scannability.
   - **Mobile (`375–390px`)**: Touch targets `>= 44×44px` (or `>= 36px` with spacing), no accidental horizontal drag vs. vertical scroll conflicts, drawers/modals scrollable with sticky action footers, filter bars reachable without overlapping inputs.

## Heuristic Scoring & Severity
Score key journeys 0–10 (Clarity, Efficiency, State Coverage, Error Recovery, Mobile Ergonomics) and tag findings **P0–P3** (`P0` Blocking, `P1` Major, `P2` Minor, `P3` Polish).
