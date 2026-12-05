## Summary

- **`e2e/helpers.ts`**: mock `**/api/admin/auth/me**` (`role: "administrator"`) inside `mockEntityApi` so `audit-frontend`, `auth`, and `reports` specs never hit unmocked preview 500s; drop dead `*.ui = "legacy"` init script.
- **`e2e/trends-report-state.spec.ts`**: match bilingual `/Date range|时间范围/` trigger and dialog under `seedLocale`.