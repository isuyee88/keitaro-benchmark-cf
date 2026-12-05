## Summary

- **`ops/scripts/dev/shared-flow-stage-journey.mjs`**: allow `/api/admin/campaigns`, `/api/admin/sources`, `/api/admin/domains`, `/api/admin/groups`, `/api/admin/templates` reads in `isJourneyBrowserRead` so `Campaign` editor loads `Create Flow` without being aborted in hermetic E2E.
- **`.gitignore` + cleanup**: remove leftover `tmp-pr-*.md` files tracked in git and ignore `tmp-pr-*.md`.
