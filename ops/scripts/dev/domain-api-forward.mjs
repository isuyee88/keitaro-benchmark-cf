export const DOMAIN_ORIGIN = "http://127.0.0.1:8816";
export const DOMAIN_HOST = "127.0.0.1:8816";
const upstreamOrigin = "https://p.isuyee.com";
const loginPath = "/api/admin/auth/login";
const publicReads = new Set(["/api/health", "/api/branding", "/api/runtime/currency"]);
const privateReads = new Set(["/api/admin/auth/me", "/api/admin/clicks", "/api/admin/conversions"]);
const queryKeys = new Set([
  "since_iso",
  "until_iso",
  "filters",
  "limit",
  "before",
  "before_id",
  "context_snapshot_iso",
  "sort",
  "order",
  "offset",
  "campaign_id",
  "offer_id",
  "country",
  "sub_id",
  "status",
  "conversion_id",
]);

async function boundedBytes(stream, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > limit) throw new Error("body-limit");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/** Fixed business API forwarding; never constructs a D1/SQL or arbitrary-target bridge. */
export function createDomainForwarder(fetchImpl = fetch, { timeoutMs = 20_000 } = {}) {
  return async (req, res, next) => {
    const reject = (status, code) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: false, code, error: "Domain development request unavailable" }));
    };
    if (
      req.headers.host !== DOMAIN_HOST ||
      (req.headers.origin && req.headers.origin !== DOMAIN_ORIGIN) ||
      (req.headers["sec-fetch-site"] && !["same-origin", "none"].includes(req.headers["sec-fetch-site"]))
    )
      return reject(403, "local-origin-required");
    const raw = req.url ?? "";
    if (
      !raw.startsWith("/") ||
      raw.startsWith("//") ||
      [...raw].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)
    )
      return reject(400, "invalid-path");
    const rawPath = raw.split("?")[0];
    if (rawPath.includes("%") || rawPath.split("/").some((part) => part === "." || part === ".."))
      return reject(404, "path-denied");
    if (rawPath === "/" && req.method === "GET") {
      res.writeHead(302, { location: "/reports/clicks", "cache-control": "no-store" });
      return res.end();
    }
    if (!rawPath.startsWith("/api") && rawPath !== "/api") return next();
    const url = new URL(raw, upstreamOrigin);
    const login = rawPath === loginPath;
    const asset = /^\/api\/branding\/(?:logo|favicon)$/.test(rawPath);
    const log = rawPath === "/api/admin/clicks" || rawPath === "/api/admin/conversions";
    if (!login && !asset && !publicReads.has(rawPath) && !privateReads.has(rawPath)) return reject(404, "path-denied");
    if (req.method !== (login ? "POST" : "GET")) return reject(405, "method-denied");
    if (login && req.headers.origin !== DOMAIN_ORIGIN) return reject(403, "local-origin-required");
    const params = [...url.searchParams.keys()];
    if (
      new Set(params).size !== params.length ||
      (asset
        ? !/^\?v=[a-f0-9]{32}$/.test(url.search)
        : log
          ? params.some((key) => !queryKeys.has(key))
          : params.length > 0) ||
      raw.length > 65_536
    )
      return reject(400, "query-denied");
    const headers = new Headers({ accept: asset ? "image/*" : "application/json" });
    if (privateReads.has(rawPath) && req.headers.authorization) headers.set("authorization", req.headers.authorization);
    let body;
    if (login) {
      if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers["content-type"] ?? ""))
        return reject(400, "login-json-required");
      try {
        body = (await boundedBytes(req, 4096)).toString("utf8");
        const data = JSON.parse(body);
        if (
          !data ||
          typeof data !== "object" ||
          Array.isArray(data) ||
          Object.keys(data).sort().join(",") !== "password,username" ||
          typeof data.username !== "string" ||
          !data.username ||
          typeof data.password !== "string" ||
          !data.password
        )
          return reject(400, "invalid-login");
      } catch (error) {
        return reject(error.message === "body-limit" ? 413 : 400, "invalid-login");
      }
      headers.set("content-type", "application/json");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const disconnected = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on("close", disconnected);
    try {
      const response = await fetchImpl(url, {
        method: req.method,
        headers,
        body,
        redirect: "manual",
        signal: controller.signal,
      });
      const type = response.headers.get("content-type") ?? "";
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        return reject(502, "upstream-redirect");
      }
      if (!(
        type.toLowerCase().startsWith("application/json") ||
        (asset && /^image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)(?:;|$)/i.test(type))
      )) {
        await response.body?.cancel();
        return reject(502, "upstream-content");
      }
      const bytes = response.body ? await boundedBytes(response.body, 16 * 1024 * 1024) : Buffer.alloc(0);
      res.writeHead(response.status, {
        "content-type": type,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        ...(asset && /^image\/svg\+xml(?:;|$)/i.test(type)
          ? { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" }
          : {}),
        ...(response.headers.has("retry-after") ? { "retry-after": response.headers.get("retry-after") } : {}),
      });
      res.end(bytes);
    } catch {
      if (!res.destroyed) reject(controller.signal.aborted ? 504 : 502, "upstream-unavailable");
    } finally {
      clearTimeout(timer);
      res.off("close", disconnected);
    }
  };
}
