// Reuse the real /api/admin/auth/login contract used by admin-auth.mjs.
// ADMIN_TOKEN is an explicitly supplied session token; never sign an admin JWT locally.
class AdminSessionError extends Error {}

export function adminErrorMessage(error) {
  return error instanceof AdminSessionError ? error.message : "request or response validation failed";
}

function bearerToken(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9._~+/-]+=*$/.test(value)) {
    throw new AdminSessionError("admin token is missing or invalid");
  }
  return value;
}

export async function createAdminSession({ base, transport = {}, env = process.env, fetchImpl = fetch }) {
  let origin;
  try {
    const url = new URL(base);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    ) {
      throw new Error();
    }
    origin = url.origin;
  } catch {
    throw new AdminSessionError("CLICK_BASE must be an HTTPS origin (HTTP is allowed only on loopback)");
  }

  async function request(path, init) {
    try {
      return await fetchImpl(`${origin}${path}`, {
        ...transport,
        ...init,
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new AdminSessionError("admin request failed (network, redirect or timeout)");
    }
  }

  let token;
  if (env.ADMIN_TOKEN) {
    token = bearerToken(env.ADMIN_TOKEN);
  } else {
    if (!env.ADMIN_USERNAME || !env.ADMIN_PASSWORD) {
      throw new AdminSessionError("provide ADMIN_TOKEN or ADMIN_USERNAME / ADMIN_PASSWORD");
    }
    const response = await request("/api/admin/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD }),
    });
    if (response.status !== 200) throw new AdminSessionError(`admin login failed (HTTP ${response.status})`);
    const body = await response.json().catch(() => null);
    if (body?.ok !== true) throw new AdminSessionError("admin login returned an invalid response");
    token = bearerToken(body.token);
  }

  return {
    async fetch(path) {
      let url;
      try {
        if (typeof path !== "string" || !path.startsWith("/api/") || path.includes("\\") || /[\r\n]/.test(path)) {
          throw new Error();
        }
        url = new URL(path, origin);
        if (url.origin !== origin || !url.pathname.startsWith("/api/") || url.hash) throw new Error();
      } catch {
        throw new AdminSessionError("admin request must use an API path on CLICK_BASE");
      }
      const response = await request(`${url.pathname}${url.search}`, { headers: { authorization: `Bearer ${token}` } });
      if (!response.ok) throw new AdminSessionError(`protected read failed (HTTP ${response.status})`);
      if (response.headers.get("cache-control") !== "no-store") {
        throw new AdminSessionError("protected read must return Cache-Control: no-store");
      }
      return response;
    },
  };
}
