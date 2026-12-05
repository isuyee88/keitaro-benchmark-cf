## Summary

- **`MantineEntityList.tsx`**: fix `page-total`, `page-jump`, and `${name}-mantine-empty` contrast tokens (`--tc-text-muted` / `--tc-text`) for `soft` theme.
- **`Dashboard.tsx`, `Trends.tsx`, `CreateReport.tsx`**: include visible date-range text in `aria-label` to satisfy WCAG 2.5.3 `label-content-name-mismatch` (and update `dashboard-clock.spec.ts` matcher).
- **`e2e/trends-toolbar.spec.ts` & `e2e/log-details.spec.ts`**: match `/Time granularity|时间粒度/i` and `>= 3` Copy buttons.