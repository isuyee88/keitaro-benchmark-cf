## Summary

Implements server-side cursor-paginated streaming export (`GET /api/admin/clicks/export?format=csv|html`, up to 100k rows) with shared formula-injection-safe CSV/HTML escaping (`shared/export-format.ts`).

- Refs #494, #537