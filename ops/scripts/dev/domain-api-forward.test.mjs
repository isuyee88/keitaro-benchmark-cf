import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { createDomainForwarder, DOMAIN_HOST } from "./domain-api-forward.mjs";

async function serve(t, upstream, options) {
  const middleware = createDomainForwarder(upstream, options);
  const server = http.createServer((req, res) => middleware(req, res, () => res.end("vite")));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return (target, { method = "GET", headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: server.address().port,
          method,
          path: target,
          headers: { host: DOMAIN_HOST, ...headers },
        },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () =>
            resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }),
          );
        },
      );
      req.on("error", reject);
      req.end(body);
    });
}

const origin = "http://127.0.0.1:8816";
const login = "/api/admin/auth/login";
const json = (data, init = {}) => Response.json(data, init);

test("forwards approved log queries with only their Bearer credentials", async (t) => {
  const calls = [];
  const request = await serve(t, async (...args) => {
    calls.push(args);
    return json({ ok: true, rows: [] });
  });
  const target = "/api/admin/conversions?since_iso=2026-11-28T00%3A00%3A00.000Z&limit=20&filters=%5B%5D";
  const response = await request(target, {
    headers: { authorization: "Bearer local-test", cookie: "test=ignored", origin, "sec-fetch-site": "same-origin" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(calls[0][0].href, `https://p.isuyee.com${target}`);
  assert.equal(calls[0][1].redirect, "manual");
  assert.deepEqual(Object.fromEntries(new Headers(calls[0][1].headers)), {
    accept: "application/json",
    authorization: "Bearer local-test",
  });
  assert.equal((await request("/api/branding", { headers: { authorization: "Bearer local-test" } })).status, 200);
  assert.equal(new Headers(calls[1][1].headers).has("authorization"), false);
  assert.equal((await request("/reports/clicks")).body, "vite");
});

test("blocks unsafe requests before the upstream or Vite handles them", async (t) => {
  let calls = 0;
  const request = await serve(t, async () => {
    calls += 1;
    return json({});
  });
  for (const [target, options, status] of [
    ["/reports/clicks", { headers: { host: "wrong.example" } }, 403],
    ["/api/health", { headers: { origin: "https://wrong.example" } }, 403],
    ["/api/health", { headers: { "sec-fetch-site": "same-site" } }, 403],
    [login, { method: "POST" }, 403],
    ["//p.isuyee.com/api/health", {}, 400],
    ["http://127.0.0.1:8816/api/health", {}, 400],
    ["/api/%68ealth", {}, 404],
    ["/api/admin/../health", {}, 404],
    ["/api/admin/clicks?sort=country&sort=offerId", {}, 400],
    ["/api/admin/clicks?_method=POST", {}, 400],
    ["/api/admin/conversions/import", { method: "POST", headers: { origin } }, 404],
    ["/api/admin/conversions", { method: "DELETE", headers: { origin } }, 405],
    ["/api/admin/campaigns", {}, 404],
  ])
    assert.equal((await request(target, options)).status, status, target);
  assert.equal(calls, 0);
});

test("accepts bounded same-origin login JSON and preserves only safe response headers", async (t) => {
  let call;
  const request = await serve(t, async (...args) => {
    call = args;
    return json(
      { ok: false },
      {
        status: 429,
        headers: {
          "retry-after": "60",
          "set-cookie": "test=ignored",
          "access-control-allow-origin": "*",
          location: "/other",
        },
      },
    );
  });
  const headers = { origin, "content-type": "application/json" };
  const body = JSON.stringify({ username: "test", password: "test" });
  assert.equal((await request(login, { method: "POST", headers, body: "x".repeat(5000) })).status, 413);
  assert.equal((await request(login, { method: "POST", headers, body: '{"other":42}' })).status, 400);
  assert.equal(call, undefined);
  const response = await request(login, { method: "POST", headers, body });
  assert.equal(response.status, 429);
  assert.equal(call[1].body, body);
  assert.equal(response.headers["retry-after"], "60");
  for (const h of ["set-cookie", "access-control-allow-origin", "location"])
    assert.equal(response.headers[h], undefined);
});

test("fails closed on upstream redirects, unexpected content, broken transport and timeout", async (t) => {
  const responses = [
    () => new Response(null, { status: 307, headers: { location: "https://wrong.example/" } }),
    () => new Response("<html>secret</html>", { headers: { "content-type": "text/html" } }),
    () => {
      throw new Error("private network diagnostic");
    },
    ({ signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
  ];
  const request = await serve(t, async (_url, options) => responses.shift()(options), { timeoutMs: 30 });
  for (const status of [502, 502, 502, 504]) {
    const response = await request("/api/health");
    assert.equal(response.status, status);
    assert.equal(response.headers.location, undefined);
    assert.equal(response.body.includes("secret") || response.body.includes("private network diagnostic"), false);
  }
});

test("serves versioned branding images without forwarding credentials", async (t) => {
  const calls = [];
  const request = await serve(t, async (url, options) => {
    calls.push({ url, options });
    return new Response(Buffer.from([1, 2, 3]), { headers: { "content-type": "image/png" } });
  });
  const path = "/api/branding/logo?v=" + "a".repeat(32);
  const response = await request(path, { headers: { authorization: "Bearer private" } });
  assert.equal(response.status, 200);
  assert.equal(calls[0].options.headers.has("authorization"), false);
  for (const suffix of ["", "?v=bad", "?v=" + "a".repeat(32) + "&other=1"])
    assert.equal((await request("/api/branding/logo" + suffix)).status, 400);
  assert.equal(calls.length, 1);
});

test("keeps SVG branding sandboxed when served by the local origin", async (t) => {
  const request = await serve(
    t,
    async () =>
      new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
        headers: { "content-type": "image/svg+xml" },
      }),
  );
  const response = await request("/api/branding/logo?v=" + "b".repeat(32));
  assert.equal(response.status, 200);
  assert.equal(response.headers["content-security-policy"], "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  assert.equal(response.headers["x-content-type-options"], "nosniff");
});

test("redirects the local root to the supported log entry point", async (t) => {
  const request = await serve(t, async () => json({}));
  const response = await request("/");
  assert.equal(response.status, 302);
  assert.equal(response.headers.location, "/reports/clicks");
});
