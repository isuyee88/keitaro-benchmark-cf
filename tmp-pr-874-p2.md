## Summary

- **`mantine-theme.ts`**: extend `MANTINE_THEME.components` with official Mantine 9 defaults for `Button`, `Select`, `TextInput`, and `SegmentedControl` (#874 / #719).
- **`ConfirmDialog.tsx`**: replace hand-written `.tc-btn` / `.tc-btn-primary` markup with Mantine 9 `<Button>`, `<Group>`, and `<Text>` (preserving `confirm-cancel` / `confirm-accept` test IDs).

- Refs #874, #719