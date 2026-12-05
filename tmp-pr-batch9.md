## Summary

- **`ClickLog.tsx`**: switch `.mt-2` helper/export-note text from `--tc-muted` to `--tc-text-muted` so `soft` theme meets WCAG 4.5:1 contrast.
- **`e2e/helpers.ts`**: mock `**/api/admin/auth/me**` (`role: "administrator"`) inside `mockEntityApi` so `audit-frontend` and `auth` specs do not hit preview 500s.
- **`e2e/trends-toolbar.spec.ts`**: match bilingual `/Date range|时间范围/` and `/Refresh|刷新/` labels under `seedLocale`.