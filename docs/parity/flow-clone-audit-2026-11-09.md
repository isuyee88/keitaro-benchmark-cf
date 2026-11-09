# Flow Duplication Entry Point Audit

Issue 211 extends the cross-entrypoint audit from cache freshness to nested configuration copying. Global Flow duplication copied a list row, which omits schema children, while Campaign inline cloning separately read detail. Two browser regressions failed before implementation: missing rotation rows and creation despite a failed detail read.

Both entrypoints now use the same complete-detail operation. It preserves current writable parent values and ordered child destinations/weights, removes generated parent/child identifiers, limits copy names to 200 UTF-16 units without splitting a surrogate pair, and resets Default/Forced to Regular. A missing or failed complete schema read stops creation. Empty schema/direct URL Flows remain supported. No server persistence or schema change is made.

Focused browser coverage passed 4/4, including global clone, read failure, shared editor failure and Campaign inline clone/archive. Unit coverage passed 3/3 for immutable copying, generated metadata, direct URL/empty rows and incomplete detail rejection. Typecheck/build passed. Full exact-HEAD preflight, independent review and Preview acceptance are separate PR evidence; live production Flow duplication has not been exercised by these fixtures. Coverage percentage was not measured.
