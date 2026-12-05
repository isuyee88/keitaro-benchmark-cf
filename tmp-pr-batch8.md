## Summary

- Mock `/api/admin/notifications` in all remaining catch-all `**/api/**` E2E specs so `NotificationMenu` never triggers unexpected-API assertions or 401 redirects.
- Add `role: "administrator"` to synthetic `/api/admin/auth/me` payloads across E2E specs for `#614-C21` permission checks.
- Remove the remaining obsolete `legacy` pagination test in `e2e/object-pagination.spec.ts`.