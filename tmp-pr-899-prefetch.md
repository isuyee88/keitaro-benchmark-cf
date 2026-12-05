## Summary

- **`web/src/lib/prefetch.ts` + `prefetch.test.ts`**: add unified desktop (`onMouseEnter` 0ms JS chunk preload + 80ms hover-intent API prefetch + `onFocus`) and mobile (`onPointerDown`) prefetch engine with `navigator.connection.saveData` / `2g` guard and 25s `staleTime` (#899 Phase 4).
- **`AppShell.tsx` & `EntityRefLink.tsx`**: wire sidebar links and inline entity links to `createPrefetchHandlers` (`preloadRouteChunk` + `prefetchRouteData` / `prefetchEntityDetail`).
- **`MantinePager.tsx`, `ClickLog.tsx`, `ConversionLog.tsx`, `MantineEntityList.tsx`**: prefetch previous/next cursor & offset pages on hover/focus/pointerdown using exact `listQueryKey` structure.

- Refs #899, #881, #720
