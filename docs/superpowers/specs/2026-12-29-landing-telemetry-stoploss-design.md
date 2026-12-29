# Landing Behavior Telemetry & Semi-Auto Stop-Loss UI Design

**Date**: 2026-12-29  
**Approach**: Approach A — End-to-End Frontend Telemetry + Strong-Alert Semi-Auto Stop-Loss Loop (Platform-Agnostic First; OddBytes API Plugin/Adapter as Phase 2)

---

## 1. Intent & Why

On Push/Overlay traffic sources (e.g. OddBytes) running delayed-attribution e-commerce CPS offers (e.g. PartnerBoost Amazon 14-day window), waiting for conversion data before cutting bad placements wastes 50%+ of test budget.

The repository already implements the backend half:
- `POST /t/e` (`src/routes/placement-telemetry.ts`, `src/lib/placement-telemetry.ts`): HMAC-SHA256 verified behavioral event ingestion (`pageview`, `engagement`, `scroll_offer1`, `lp_click`, `conversion`), queue/waitUntil buffering, `event_id` deduplication, and D1 `placement_stats` aggregation.
- L1 / L2 / L3 stop-loss rule engine (`src/lib/placement-stop-loss.ts`) + admin APIs (`/api/admin/placements/*` in `src/routes/placements.ts`), supporting `dry_run`, `semi_auto` (Feishu alert + proposal), and `auto` modes.

**What is missing today**:
1. Local landing pages never receive the signed telemetry script, so `placement_stats` receives zero real visitor behavior.
2. The Web Admin Console (`web/src/`) has no UI to inspect placement behavior quality, see strong stop-loss alerts, configure L1/L2/L3 rules, or copy flagged `site_id`s for one-click manual exclusion on platforms without an auto-blacklist adapter yet.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Automatically inject a lightweight (`< 2 KB`), zero-dependency behavioral telemetry script into served local landing pages whenever `TELEMETRY_SIGNING_SECRET` is configured.
- Measure and report industry-standard pre-conversion traffic quality signals per `(campaign_id, site_id)`:
  - `pageview` (Click-to-LP arrival)
  - `engagement` (visibility-aware active dwell time `dwellMs`, true human interaction `interacted`)
  - `scroll_offer1` (scroll reach to first CTA / `[data-tc-offer1]` or 50% page depth)
  - `lp_click` (CTA outbound click)
- Surface flagged placements (L1 Bot/Misclick Fuse, L2 Low-Intent Filter, L3 ROI Stop-Loss) with **strong visual alerts** in the Web Admin Console (Dashboard alert strip + dedicated Placements page) and **one-click manual stop-loss tools** (copy flagged `site_id`s as newline/CSV, configure rules, run evaluation, unblock).

### Non-Goals (Deferred to Phase 2)
- OddBytes REST/SOAP API auto-blacklist adapter & Agent Skill (will plug directly into existing `ad-platform-client.ts` once API Key & IP allowlist are configured).
- New D1 schema migrations (existing `placement_stats`, `placement_telemetry_dedup`, `placement_stop_loss_rules`, `placement_stop_loss_audit` tables from migrations `0095`/`0096` already cover all required fields).

### Anti-Goals
- Never add synchronous D1 or network I/O to `/c` click hot path (signing is pure WebCrypto HMAC-SHA256, `< 0.2ms`).
- Never block or delay CTA outbound redirects (all telemetry uses `navigator.sendBeacon` with `fetch(..., { keepalive: true })` fallback).
- Never break landing rendering when `TELEMETRY_SIGNING_SECRET` is unset (graceful no-op).

---

## 3. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **A (Selected)** | Wire `/t/e` frontend telemetry injection + Web Admin Placement Quality & Stop-Loss UI (strong alerts + one-click copy bad `site_id`s + rule editor). Add OddBytes API adapter/skill next. | Zero dependency on third-party API credentials; immediately works across OddBytes, PropellerAds, ActiveRevenue, Taboola, etc.; zero D1 migration risk. | **Selected by user** |
| **B** | Build frontend telemetry + UI + OddBytes REST/SOAP API auto-blacklist adapter & Agent Skill together in one batch. | Longer delivery cycle; blocked on OddBytes API key & IP allowlist setup; higher blast radius. | Deferred to Phase 2 |

---

## 4. Technical Design

### 4.1 Worker Side: `src/lib/landing-telemetry-hook.ts` (New Module, `<= 180` lines) + Single-Summary Extension
- **Injected once per page response**: Worker injects `<script data-tc-telemetry="1">` once when rendering the landing HTML. All intermediate user behavior (scroll depth, hover, active dwell timer, interaction count) is accumulated strictly in browser memory with zero network chatter.
- **At most 2 requests per visit (Entry + Single Exit/CTA Summary)**:
  1. **Request 1 (Entry)**: The `/c/<alias>` page load itself (plus optional 1-time `pageview` beacon on DOM ready if JS-execution confirmation is enabled — or strictly 1 `/t/e` `pageview` on load so non-JS bots never increment `pageview`).
  2. **Request 2 (Exit or CTA Click — single merged beacon, fired once via `sent` guard)**: Triggered when the visitor either **clicks a CTA link** or **leaves/hides the page (`pagehide` / `visibilitychange === 'hidden'`)**. Sends a single `engagement` summary payload to `POST /t/e`:
     - `dwellMs`: cumulative visible active dwell time (ms, capped at 10 min)
     - `interacted`: `true` if any trusted `scroll` / `pointerdown` / `touchstart` / `keydown` occurred
     - `scrolledOffer1`: `true` if `IntersectionObserver` saw first CTA / `[data-tc-offer1]` or `maxScrollPct >= 50`
     - `lpClicked`: `true` if triggered by CTA click
     - `maxScrollPct`: max scroll depth `0..100`
     - `eventCount`: count of distinct micro-interaction events (scroll milestones, CTA hover > 500ms, pointer/key interactions)
- **Backend compatibility (`src/lib/placement-telemetry.ts`)**:
  - Extend `placementTelemetryEventSchema` with optional fields `scrolledOffer1?: boolean`, `lpClicked?: boolean`, `maxScrollPct?: number`, `eventCount?: number` (100% backward-compatible with existing single-event tests).
  - When `eventType === "engagement"` arrives with `scrolledOffer1` / `lpClicked`, `ingestPlacementTelemetryBatch` atomically increments `interactive_visitors`, `total_active_dwell_ms`, `scroll_to_offer1_count`, and `lp_clicks` in **one single D1 UPSERT** (cutting Worker/Queue/D1 writes by 50–75% vs separate events).
- **Site ID resolution**: Resolve `siteId` from click macros in priority order: `sub_id_2` (OddBytes `t2={targetingDomainId}`) → `sub_id_1` → `source` → `"unknown"`.
- **Token signing**: Reuse `signTelemetryClickId(secret, clickId, campaignId, siteId, exp)` with `exp = Date.now() + 3_600_000` (1 hour replay window).
- **Injection Points**:
  - Standard delivery (`src/routes/click/delivery-standard.ts`) when `landingHtml` is served.
  - V2 / Independent delivery (`src/lib/landing-delivery/entry.ts` & `src/lib/independent-runtime.ts`) when local landing HTML is returned.
  - Only runs when `env.TELEMETRY_SIGNING_SECRET` is set and `clickId` + `campaignId` are non-empty.

### 4.2 Web Admin UI (`web/src/`)
- **API Client**: `web/src/api/placements.ts` wrapping existing `/api/admin/placements/{stats,rules,evaluate,audit,unblock}` endpoints.
- **New Page**: `web/src/pages/Placements.tsx` (registered in sidebar navigation under Reports / Monitoring, route `/placements`):
  - **Top Alert Strip** (Mantine `Alert`, red/orange): Shows count of placements currently triggering L1/L2/L3 stop-loss rules, with a one-click **"Copy Flagged Site IDs"** button (copies newline-separated `site_id`s for immediate paste into OddBytes/traffic-source exclusion lists) and **"Run Evaluation"** button.
  - **Placement Quality Table** (Mantine 9 + `TcDataTable`): Filter by Campaign & Status (`all` / `flagged` / `active` / `blacklisted`), displaying:
    - `site_id`, Campaign, Clicks, Active Dwell (s), Interactive Rate (%), Scroll `#1` Reach (%), LP CTR (%), Conversions, Spend, Risk Tier Badge (`L1 Bot`, `L2 Low Intent`, `L3 ROI`, `Healthy`, `Blacklisted`), Trigger Reason, Actions (`Copy ID`, `Unblock`).
  - **Rule Config Drawer** (Mantine `Drawer`): Edit per-campaign (or `default`) L1/L2/L3 thresholds and `mode` (`dry_run` / `semi_auto` / `auto`) via `PUT /api/admin/placements/rules/:campaignId`.
- **Dashboard Strong Alert** (`web/src/pages/Dashboard.tsx`): Lightweight non-blocking query to `POST /api/admin/placements/evaluate` (dry-run); when `matches.length > 0`, renders a high-visibility red/amber `Alert` banner linking directly to `/placements?filter=flagged` with one-click copy of flagged `site_id`s.

### 4.3 Verification Plan
- Unit tests (`src/lib/landing-telemetry-hook.test.ts`): verify HMAC signature round-trip with `verifyTelemetryClickId`, graceful no-op without secret, `siteId` fallback order (`sub_id_2` → `sub_id_1` → `source`), and HTML injection before `</body>`.
- Integration test: verify `/c/<alias>` local landing serves `<script data-tc-telemetry="1">` and simulated payload passes `POST /t/e` (`202 Accepted`).
- Web tests + `npm run lint` + `npm run typecheck` + targeted Playwright verification on `/placements` & Dashboard alert strip.
