// Fixed, externally observed read-only samples. Never discover or create business fixtures here.
export const kinds = Object.freeze(["sources", "networks"]);
export function requireCheck(condition) {
  if (!condition) throw new Error("workbench assertion failed");
}
const iso = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value));
const text = (value, max) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  [...value].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127);
const id = (value) => typeof value === "string" && /^[1-9]\d{0,14}$/.test(value) && Number.isSafeInteger(Number(value));

export function validBase(base) {
  return /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(base ?? "") && Number(base.split(":").at(-1)) <= 65535;
}

export function readManifest(manifest) {
  requireCheck(manifest?.version === 1 && iso(manifest.observedAt));
  return Object.fromEntries(
    kinds.map((kind) => {
      const scope = manifest[kind];
      requireCheck(iso(scope?.since) && iso(scope?.until) && Date.parse(scope.since) < Date.parse(scope.until));
      requireCheck(Date.parse(scope.until) <= Date.parse(manifest.observedAt));
      requireCheck(typeof scope.q === "string" && (scope.q === "" || text(scope.q, 100)) && scope.q.trim() === scope.q);
      requireCheck(scope.group === undefined || text(scope.group, 200));
      requireCheck(scope.state === undefined || scope.state === "active");
      requireCheck(scope.q || scope.group || scope.state);
      requireCheck(Array.isArray(scope.members) && scope.members.length >= 26 && scope.members.length <= 100);
      requireCheck(
        scope.members.every((member) => id(member?.id) && Number.isSafeInteger(member.clicks) && member.clicks >= 0),
      );
      requireCheck(new Set(scope.members.map((member) => member.id)).size === scope.members.length);
      // All-zero or all-equal samples cannot establish numerical ordering or actual AE metrics.
      requireCheck(
        scope.members.some((member) => member.clicks === 0) &&
          new Set(scope.members.filter((member) => member.clicks > 0).map((member) => member.clicks)).size >= 2,
      );
      return [
        kind,
        {
          since: new Date(scope.since).toISOString(),
          until: new Date(scope.until).toISOString(),
          q: scope.q,
          ...(scope.group === undefined ? {} : { group: scope.group }),
          ...(scope.state === undefined ? {} : { state: scope.state }),
          members: scope.members.map(({ id, clicks }) => ({ id, clicks })),
        },
      ];
    }),
  );
}

const bounds = (scope) => ({
  since_iso: scope.since,
  until_iso: scope.until,
  q: scope.q,
  ...(scope.group ? { group: scope.group } : {}),
  ...(scope.state ? { state: scope.state } : {}),
});
export function listPath(kind, scope, order, offset, limit, fresh = true) {
  requireCheck(kinds.includes(kind) && ["asc", "desc"].includes(order));
  requireCheck(Number.isSafeInteger(offset) && offset >= 0 && [25, 500].includes(limit));
  return `/api/admin/${kind}?${new URLSearchParams({ ...bounds(scope), sort: "clicks", order, offset: String(offset), limit: String(limit), ...(fresh ? { fresh: "1" } : {}) })}`;
}
export function reportPath(kind, scope) {
  requireCheck(kinds.includes(kind));
  return `${kind === "sources" ? "/api/report/over" : "/api/report/networks"}?${new URLSearchParams({ ...bounds(scope), entity_scope: kind, ...(kind === "sources" ? { dim: "sourceId", metrics: "1" } : {}) })}`;
}
export function sortedIds(scope, order) {
  requireCheck(["asc", "desc"].includes(order));
  return [...scope.members]
    .sort((a, b) => (order === "asc" ? a.clicks - b.clicks : b.clicks - a.clicks) || Number(a.id) - Number(b.id))
    .map((member) => member.id);
}
export function assertListPage(data, scope, order, offset, limit) {
  requireCheck(data?.ok === true && data.total === scope.members.length && Array.isArray(data.rows));
  requireCheck(
    JSON.stringify(data.rows.map((row) => String(row.id))) ===
      JSON.stringify(sortedIds(scope, order).slice(offset, offset + limit)),
  );
}
export function assertReport(data, kind, scope) {
  requireCheck(data?.ok === true && Array.isArray(data.rows));
  const key = kind === "sources" ? "sourceId" : "networkId";
  const expected = new Map(scope.members.map((member) => [member.id, member.clicks]));
  const seen = new Set();
  for (const row of data.rows) {
    const value = String(row[key]);
    requireCheck(
      expected.has(value) &&
        !seen.has(value) &&
        (typeof row.clicks === "number" || (typeof row.clicks === "string" && row.clicks.trim() !== "")) &&
        Number.isFinite(Number(row.clicks)) &&
        Number(row.clicks) === expected.get(value),
    );
    seen.add(value);
  }
  requireCheck(scope.members.every((member) => member.clicks === 0 || seen.has(member.id)));
  return scope.members.reduce((sum, member) => sum + member.clicks, 0);
}

const listKeys = new Set([
  "limit",
  "offset",
  "q",
  "group",
  "state",
  "sort",
  "order",
  "fresh",
  "since_iso",
  "until_iso",
]);
const reportKeys = new Set(["since_iso", "until_iso", "q", "group", "state", "dim", "metrics", "entity_scope"]);
const readApi = new Set(["/api/health", "/api/branding", "/api/runtime/currency", "/api/admin/auth/me"]);
const staticEntries = new Set([
  "/@vite/client",
  "/@react-refresh",
  "/node_modules/vite/dist/client/env.mjs",
  "/node_modules/@mantine/core/styles.layer.css",
  "/node_modules/mantine-datatable/dist/styles.layer.css",
]);
const validQuery = (params, keys) =>
  [...params.keys()].every((key) => keys.has(key) && params.getAll(key).length === 1);
export function allowedBrowserRequest(base, request) {
  const url = new URL(request.url());
  if (url.origin !== base || url.username || url.password || request.method() !== "GET") return false;
  const { pathname, searchParams: params, search } = url;
  const type = request.resourceType();
  if (type === "document") return /^\/(sources|networks)$/.test(pathname);
  if (type === "fetch" || type === "xhr") {
    if (readApi.has(pathname)) return search === "";
    if (/^\/api\/admin\/(sources|networks)$/.test(pathname)) return validQuery(params, listKeys);
    if (pathname === "/api/admin/groups")
      return validQuery(params, new Set(["limit", "offset", "sort", "order", "fresh"]));
    if (pathname === "/api/report/networks")
      return (
        validQuery(params, reportKeys) && (!params.has("entity_scope") || params.get("entity_scope") === "networks")
      );
    return (
      pathname === "/api/report/over" &&
      validQuery(params, reportKeys) &&
      params.get("dim") === "sourceId" &&
      (!params.has("entity_scope") || params.get("entity_scope") === "sources")
    );
  }
  if (type === "image") return /^\/api\/branding\/(logo|favicon)$/.test(pathname) && /^\?v=[0-9a-f]{32}$/.test(search);
  if (type !== "script" && type !== "stylesheet") return false;
  if (staticEntries.has(pathname)) return search === "";
  return (
    /^\/(?:web\/src|shared|\.wrangler\/vite-cache\/deps)\/(?:[\w@-]+\/)*[\w@.-]+\.(?:[cm]?js|jsx|tsx?|json|css|svg)$/.test(
      pathname,
    ) && validQuery(params, new Set(["import", "t", "v"]))
  );
}
