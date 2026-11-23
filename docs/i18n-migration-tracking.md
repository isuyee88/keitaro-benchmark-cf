# i18n Migration Tracking — 2026-11-22

## 2026-11-23 login checkpoint

The login entry maps English and Chinese browser variants to `en-US` and `zh-CN`, respects the existing `i18nextLng` preference, updates the document language, and translates an already-visible failure when the language changes. Auth errors shown by the UI are classified without forwarding backend error strings. The local Cloudflare dev server browser check (`playwright test e2e/auth.spec.ts e2e/i18n.spec.ts --workers=2 --retries=0`) passed **7/7** with mocked authentication: 1440×900 `en-GB`, 375×667 `zh-Hans`, one-click switching, reload persistence, and the incorrect-credentials alert. This is not full management-console localization or real remote authentication evidence. Dashboard’s five translated accessible names are partial coverage, not a fully localized page.

## 2026-11-23 shared console checkpoint

The signed-in shell translates navigation, route titles, search messages and entity group names, header controls, and the theme control. Switching keeps the active route and expanded groups. English navigation terms remain searchable in Chinese; stored entity names are not translated. The original shell pass did not cover help content, dialog bodies, or full business pages. The subsequent Appearance pass translates the form and its help link, while keeping the help article itself outside this scope.

On `dev:local` at `127.0.0.1:5198`, a targeted Chromium run passed 13 cases. A broader 15-file run reported 215 passed, 8 failed, 2 skipped (exit 1). After adding missing users API fixtures, a targeted rerun passed all 5 cases, including the two fixture failures and the desktop/mobile language cases. This is mocked browser evidence, not remote-stage or release evidence.

A follow-up reran the six remaining cases with Chromium, two workers and no retry, using offline Worker instances for detached baseline `82e0b7a` and the current candidate. Baseline: **0/6**, candidate: **1/6**; both exited 1. Flow clone (missing row) and domain columns (expected 9, observed 21) failed with the same assertions on both. The date-range case passed on the candidate once. The Offer options case timed out on baseline and reached a 4-vs-7 option assertion on the candidate; that is not a same-cause reproduction. Object editor and grouped report filter still timed out on both; the underlying causes remain unconfirmed. Raw local reports: `tmp/goal-round4-baseline.json` and `tmp/goal-round4-candidate.json`.

Follow-up: both reproducible assertions were stale. The Flow clone test now checks the ID returned by the create response, the refreshed row, the inactive Regular state and Unicode-safe naming. The domain test checks default diagnostic columns and explicitly switches on DNS nameservers; domain and traffic source filters now verify `state=paused`, active-row exclusion, and the filtered count. Both targeted Playwright cases passed on the offline Worker (exit 0), and `flow-clone.test.ts` plus `domain-columns.test.ts` passed 11 tests (exit 0). Production logic was not changed for these two fixes; Offer options, object editor and grouped report filter still need investigation, and the date-range test still needs stability evidence.

The next offline run aligned the Offer menu test with all seven redirect options (still verifying 301 persistence), waited for each editor save to return to its listing before opening the next editor, and verified that the Source chip sends both `dims=offerId` and `filter_sourceId=src-a`. The four targeted cases, including date-range restoration, passed with Chromium (`--workers=1 --timeout=90000 --retries=0`, exit 0). Date range passed 3/3 in a separate repeat run under the same settings (25.9–36.2 s). The earlier two-worker run at the default 30 s ceiling was 1 passed / 3 timed out (exit 1). These results do not establish that the default parallel suite is green or that real bindings are verified.

## 2026-11-23 Appearance checkpoint

Appearance now translates the form title, radio groups, five theme choices, three accent choices and their descriptions. The narrow layout stacks fields; desktop keeps the two-column layout. Settings retain a stable ID and the help link opens the Appearance topic; the help article itself is still English.

On the offline Cloudflare Worker, the Chromium theme suite passed 11/11 (`--workers=2 --timeout=90000 --retries=0`, exit 0). A follow-up passed both 1440px and 375px cases with the help-link assertion. These runs verified language switching, unchanged preferences after switching and reloading, and no document-level horizontal overflow in the tested viewports. They do not establish physical-device or production acceptance.

**Goal**: Migrate all 234 files with hardcoded Chinese to use react-i18next translation keys.

**Strategy**: High-traffic pages first, then systematic file-by-file migration.

**Completion**: 1/234 files (0.4%)

---

## Migration Phases

### Phase A: High-Traffic Pages (Priority P0)

**Target**: 6 core pages (estimated 300-400 translation keys)

| File | Status | Keys | Assignee | Notes |
|------|--------|------|----------|-------|
| `web/src/pages/Dashboard.tsx` | Partial | 5 | - | Accessible names only; visible labels and other states still need review |
| `web/src/pages/EntityEditor.tsx` | ⬜ TODO | ~80 | - | Campaign/Flow/Landing/Offer editor |
| `web/src/pages/Reports.tsx` | ⬜ TODO | ~60 | - | Reports page |
| `web/src/pages/settings/SettingsPage.tsx` | ⬜ TODO | ~70 | - | Settings hub |
| `web/src/components/CampaignForm.tsx` | ⬜ TODO | ~60 | - | Campaign creation |
| `web/src/components/FlowBuilder.tsx` | ⬜ TODO | ~80 | - | Flow logic editor |

**Estimated**: 2-3 days (1 developer)

### Phase B: Shared Components (Priority P0)

**Target**: 20 reusable components (estimated 200-300 keys)

| Component | Status | Keys | Notes |
|-----------|--------|------|-------|
| `web/src/components/ObjectList.tsx` | ⬜ TODO | ~40 | Table headers, actions |
| `web/src/components/FilterPanel.tsx` | ⬜ TODO | ~30 | Filter labels |
| `web/src/components/Modal/*.tsx` | ⬜ TODO | ~50 | All modal dialogs |
| `web/src/components/Form/*.tsx` | ⬜ TODO | ~40 | Form labels, validation |
| `web/src/lib/validation.ts` | ⬜ TODO | ~30 | Error messages |
| (15 more components) | ⬜ TODO | ~110 | - |

**Estimated**: 3-4 days

### Phase C: Backend Routes (Priority P1)

**Target**: 30 API route files (estimated 150-200 keys)

| Route | Status | Keys | Notes |
|-------|--------|------|-------|
| `src/routes/admin.ts` | ⬜ TODO | ~20 | Error messages, logs |
| `src/routes/settings.ts` | ⬜ TODO | ~15 | - |
| `src/routes/tracking-links.ts` | ⬜ TODO | ~25 | - |
| (27 more files) | ⬜ TODO | ~90 | - |

**Estimated**: 2-3 days

### Phase D: Remaining Files (Priority P2)

**Target**: 178 files (estimated 400-600 keys)

- Tests (can keep Chinese in test descriptions)
- Utility functions
- Type definitions (comments only)
- Documentation files (separate Chinese/English versions)

**Estimated**: 5-7 days

---

## Translation Key Naming Convention

**Pattern**: `<module>.<component>.<element>.<variant>`

Examples:
- `dashboard.welcome.title` → "欢迎使用"
- `campaign.form.name.label` → "Campaign Name"
- `campaign.form.name.placeholder` → "Enter campaign name"
- `campaign.form.name.error.required` → "Campaign name is required"
- `reports.table.column.clicks` → "Clicks"
- `common.button.save` → "Save"
- `common.button.cancel` → "Cancel"

---

## Automation Scripts

### 1. Extract Chinese Strings

```bash
node ops/scripts/dev/i18n-extract.mjs <file_path>
```

Output: List of Chinese strings with line numbers

### 2. Generate Translation Keys

```bash
node ops/scripts/dev/i18n-keygen.mjs <file_path>
```

Output: Suggested translation keys for each string

### 3. Apply Translation Keys

```bash
node ops/scripts/dev/i18n-apply.mjs <file_path> --keys=keys.json
```

Replaces hardcoded strings with `t('key')` calls

### 4. Validate Migration

```bash
node ops/scripts/dev/i18n-audit.mjs --file <file_path>
```

Exit 0 if no hardcoded Chinese remains

---

## Quality Gates

### Pre-Commit Hook

```bash
# Block new hardcoded Chinese
node ops/scripts/dev/i18n-audit.mjs --changed-only
```

### Pre-Push Gate

```bash
# Assert zero hardcoded Chinese in UI code
node ops/scripts/dev/i18n-audit.mjs
```

Exit 1 if any UI files contain hardcoded Chinese (comments allowed)

---

## Testing Strategy

### Visual Regression

For each migrated page:
1. Screenshot in Chinese (before)
2. Screenshot in English (after key application)
3. Switch language and verify layout doesn't break

### E2E Coverage

Add language switching tests:
- `e2e/i18n-dashboard.spec.ts`
- `e2e/i18n-campaign.spec.ts`
- `e2e/i18n-reports.spec.ts`

### Manual QA Checklist

- [ ] All buttons and labels translated
- [ ] No "undefined" or key names visible
- [ ] No layout overflow in English (longer text)
- [ ] Date/time formats respect locale
- [ ] Number formats respect locale (1,000 vs 1.000)

---

## Progress Tracking

**Last Updated**: 2026-11-22

| Phase | Files | Status | Completion |
|-------|-------|--------|------------|
| A: High-Traffic | 6 | IN PROGRESS | 1/6 (17%) |
| B: Components | 20 | TODO | 0/20 (0%) |
| C: Routes | 30 | TODO | 0/30 (0%) |
| D: Remaining | 178 | TODO | 0/178 (0%) |
| **TOTAL** | **234** | **IN PROGRESS** | **1/234 (0.4%)** |

---

## Estimated Timeline (1 Developer, Full-Time)

- Phase A: 2-3 days
- Phase B: 3-4 days
- Phase C: 2-3 days
- Phase D: 5-7 days
- **Total**: 12-17 days (2.5-3.5 weeks)

With 2 developers: 6-9 days (1.5-2 weeks)

---

## Next Actions

1. ✅ Framework setup complete (react-i18next, LanguageSwitcher)
2. ✅ Dashboard.tsx migrated (1/234, 0.4%)
3. ⬜ Create automation scripts (i18n-extract, i18n-keygen, i18n-apply)
4. ⬜ Add pre-commit hook to block new hardcoded Chinese
5. ⬜ Document translation workflow for team

---

## Related Documents

- Audit script: `ops/scripts/dev/i18n-audit.mjs`
- Smoke test: `ops/scripts/dev/i18n-smoke.mjs`
- Translation files: `web/locales/*.json`
- Component: `web/src/components/LanguageSwitcher.tsx`
