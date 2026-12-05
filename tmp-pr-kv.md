## Summary

- Guard `kv.get` and `kv.put` with `typeof ... === "function"` and `try/catch` in `src/lib/runtime-version-cache.ts` so partial KV test doubles (`{ get }` without `put`) do not throw `TypeError` synchronously.
