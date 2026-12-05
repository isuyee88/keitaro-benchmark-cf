## Summary

- **`e2e/helpers.ts`**: mock `/api/admin/bootstrap` alongside `mockDashboardApi` so mocked E2E runs never hit an unmocked bootstrap route.
- **`e2e/audit-frontend.spec.ts`**: update object list column/export selectors (`offers-column-option-clicks`, `offers-export`, `offers-export-error`) to match `MantineEntityList` and call `seedLocale(page, "en-US")` for `Grouping 1`.
- **`e2e/auth.spec.ts`**: assert `object-list-offers` on `/offers` after login redirect.
