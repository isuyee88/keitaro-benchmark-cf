## Summary

Fixes the production `MantineProvider` crash, `/networks` + `/trends?dim=...` + `/api/report/group` 502 regressions, nested `DateRange` modal stacking/Escape focus issues, i18n/E2E mock drift, and enables full mocked-preview E2E coverage in GitHub Actions.

### Root Causes Fixed
1. **MantineProvider outside shell modals (`AuthenticatedLayout.tsx`, `AppShell.tsx`)**: moved `<TcMantineProvider>` above `<HelpProvider>` and `<AppShell>` so `HelpPanel`, `PostbackModal`, `StatusModal`, `BlackWhiteListsModal`, `SimulateTrafficModal`, fallback `Modal`, and `<Outlet />` share one Mantine root (entry gzip stays ~146 kB < 200 kB).
2. **Analytics Engine SQL 502 on `/networks`, `/trends?dim=campaignId`, and `/api/report/group` (`src/lib/report.ts`, `src/lib/report-object.ts`)**: Cloudflare AE SQL rejects aliasing a physical column (`index1` / `blobN`) as `d0`/`dim_value` and referencing that alias in `GROUP BY`/`ORDER BY`. Kept physical columns bare in `groupedDimensionQuery`, `trendDimensionTopQuery`, and `trendDimensionSeriesQuery` while preserving backward-compatible row mapping.
3. **Nested `DateRange` inside Mantine `Modal` (`Modal.tsx`, `dialog-layer.ts`)**: bridged `Modal` into `DialogDepth`/`useDialogLayer` and raised `dialog-layer` `zIndex` base to `300 + depth * 10` (above Mantine overlay `z-index: 200`).
4. **Table header ARIA & lazy HeaderMenu focus (`TcDataTable.tsx`, `ConversionTypes.tsx`, `HeaderMenu.tsx`)**: cleared `sortLabels` to avoid polluting `columnheader` accessible names, kept `nextStatuses` non-sortable, and added a `MutationObserver` focus fallback for lazy menu items.
5. **i18n & E2E alignment (`i18n.ts`, `Integrations.tsx`, `e2e/helpers.ts`, `e2e/settings.spec.ts`, `e2e/shell.spec.ts`, `e2e/shell-i18n.spec.ts`, `e2e/overlay-contract.spec.ts`)**: added `partialBundledLanguages: true`, wired `t()` keys in `Integrations.tsx`, added missing `logs/system` / `integrations/capi` / `report/progression/landings` mocks, updated `ConfirmDialog` & `Users` selectors.
6. **GitHub Actions full E2E (`ci.yml`, `playwright.config.ts`, `shared-flow-stage-journey.mjs`)**: whitelisted `/api/admin/auth/me`, `/api/admin/notifications`, and `mantine-datatable/styles.layer.css` in the hermetic journey, and added full mocked-preview E2E execution to `ci.yml`.

### Verification
- `vitest run src/lib/report.test.ts src/lib/report-object.test.ts src/routes/report.test.ts src/routes/report-groups-time.test.ts src/routes/report-dimension-trends.test.ts src/routes/object-report.integration.test.ts`: 6 files, 81 passed
- `npm run typecheck`, `npm run lint`, `npm run build`, `npm run check:bundle`, `npm run check:codex && npm run test:codex`
- Local targeted E2E (`overlay-contract`, `shell-i18n`, `shell`, `settings`, `shell-keyboard`, `s2s-logs`): verified fixes before handing full E2E matrix to GitHub Actions.