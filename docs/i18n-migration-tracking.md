# i18n Migration Tracking — 2026-11-22

**Goal**: Migrate all 234 files with hardcoded Chinese to use react-i18next translation keys.

**Strategy**: High-traffic pages first, then systematic file-by-file migration.

**Completion**: 1/234 files (0.4%)

---

## Migration Phases

### Phase A: High-Traffic Pages (Priority P0)

**Target**: 6 core pages (estimated 300-400 translation keys)

| File | Status | Keys | Assignee | Notes |
|------|--------|------|----------|-------|
| `web/src/pages/Dashboard.tsx` | ✅ DONE | 5 | - | Main landing page (6 aria-labels) |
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
