## Summary

- **WCAG 4.5:1 Contrast (`MantinePager.tsx`, `MantineEntityList.tsx`, `Integrations.tsx`)**: replace `--tc-muted` / `--tc-muted-foreground` with `--tc-text-muted` (`#595d62`) and `--tc-active` on `page-range`, `page-total`, `offers-mantine-empty`, and `capi-status-*` badges.
- **`e2e/trends-toolbar.spec.ts`**: match `/Time granularity|时间粒度/` when `seedLocale` sets `en-US`.
- **10 catch-all `**/api/**` E2E specs**: allow `GET /api/admin/notifications` (and `role: "administrator"` on `auth/me`) so `NotificationMenu` and `#614-C21` do not trigger unexpected-API failures or `/login` redirects.