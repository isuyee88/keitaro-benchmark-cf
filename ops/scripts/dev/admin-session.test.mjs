import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect } from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { adminErrorMessage, createAdminSession } from "./admin-session.mjs";
import { encodeUuidToOutboundSubId } from "../../../src/lib/crockford-base32.ts";

const SCRIPTS = [
  "ae-report.mjs",
  "ae-dim-report.mjs",
  "ae-timeseries.mjs",
  "stats-summary.mjs",
  "ae-match-click.mjs",
  "attribution-e2e-cloud.mjs",
];
const TOKEN = "fixture-admin-token-230";
const USER = "fixture-admin-user-230";
const PASSWORD = "fixture-admin-password-230";
const CLICK_ID = "019a3f2c-7d1e-7abc-8def-0123456789ab";
const PRIVATE_ID = "fixture-private-attribution-230";
const REVENUE = 123987.46;
const FORBIDDEN_OUTPUT = [TOKEN, USER, PASSWORD, CLICK_ID, PRIVATE_ID, String(REVENUE)];

async function withFixture(callback, options = {}) {
  const requests = [];
  const sockets = new Set();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://fixture.invalid");
    const protectedRead =
      /^(\/api\/report(?:\/|$)|\/api\/stats\/summary$|\/api\/attribution$|\/api\/admin\/auth\/me$)/.test(url.pathname);
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    requests.push({
      path: url.pathname,
      method: request.method,
      authorization: request.headers.authorization,
      protectedRead,
      validLogin: body === JSON.stringify({ username: USER, password: PASSWORD }),
    });
    response.setHeader("content-type", "application/json");
    if (!(options.publicCache && protectedRead)) response.setHeader("cache-control", "no-store");
    if (url.pathname === "/api/admin/auth/login") {
      if (options.loginRedirect) {
        response.writeHead(302, { location: "https://example.invalid/private-login" });
        response.end();
        return;
      }
      response.statusCode = options.loginStatus ?? 200;
      response.end(
        options.loginMalformed
          ? PRIVATE_ID
          : JSON.stringify({ ok: response.statusCode === 200, token: TOKEN, error: PRIVATE_ID }),
      );
      return;
    }
    if (protectedRead && options.enforceAuth && request.headers.authorization !== `Bearer ${TOKEN}`) {
      response.writeHead(401);
      response.end(JSON.stringify({ error: PRIVATE_ID }));
      return;
    }
    if (protectedRead && options.readStatus) {
      response.writeHead(options.readStatus);
      response.end(JSON.stringify({ error: PRIVATE_ID }));
      return;
    }
    if (protectedRead && options.readMalformed) {
      response.end(PRIVATE_ID);
      return;
    }
    if (url.pathname === "/api/health") {
      response.end(JSON.stringify({ ok: true, privateDetail: PRIVATE_ID }));
      return;
    }
    if (url.pathname === "/api/admin/auth/me") {
      response.end(JSON.stringify({ ok: true, sub: USER }));
      return;
    }
    if (url.pathname.startsWith("/c/")) {
      const outbound = encodeUuidToOutboundSubId(CLICK_ID);
      response.writeHead(302, { location: `https://example.invalid/${PRIVATE_ID}?subid=${outbound}` });
      response.end();
      return;
    }
    if (url.pathname === "/api/postback") {
      response.end(
        JSON.stringify({
          ok: true,
          meta: { inserted: true, attribution: "updated", clickId: CLICK_ID, id: PRIVATE_ID },
        }),
      );
      return;
    }
    if (url.pathname === "/api/attribution") {
      response.end(
        JSON.stringify({
          ok: true,
          matched: true,
          attribution: { clickId: CLICK_ID, offerId: PRIVATE_ID, landingId: PRIVATE_ID },
          conversion: [
            {
              clickId: CLICK_ID,
              campaignId: "camp-1",
              offerId: "offer-1",
              flowId: "flow-1",
              landingId: "landing-1",
              revenue: REVENUE,
            },
          ],
        }),
      );
      return;
    }
    if (url.pathname === "/api/stats/summary") {
      response.end(
        JSON.stringify({
          ok: true,
          clicks: 963852,
          uniques: 741852,
          conversions: 2,
          rejected: 1,
          revenue: REVENUE,
          payout: REVENUE,
          conversionRate: 0.1,
        }),
      );
      return;
    }
    if (url.pathname.startsWith("/api/report")) {
      response.end(
        JSON.stringify({
          ok: true,
          rows: [
            { offerId: PRIVATE_ID, clicks: 963852, uniques: 741852, bucket: "2026-11-09T00:00:00Z", revenue: REVENUE },
          ],
        }),
      );
      return;
    }
    response.writeHead(404);
    response.end("{}");
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  // Exercise the existing ProxyAgent transport during RED as well as after the fix.
  // The tunnel is restricted to this local fixture; it cannot forward external traffic.
  server.on("connect", (request, socket, head) => {
    if (request.url !== `127.0.0.1:${server.address().port}`) {
      socket.destroy();
      return;
    }
    const upstream = connect(server.address().port, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    sockets.add(upstream);
    upstream.on("close", () => sockets.delete(upstream));
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await callback({ base, requests });
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function runScript(script, base, extraEnv = {}) {
  const env = { ...process.env };
  for (const key of [
    "ADMIN_TOKEN",
    "ADMIN_USERNAME",
    "ADMIN_PASSWORD",
    "ADMIN_JWT_SECRET",
    "CLICK_SECRET",
    "CLICK_TOKEN_SECRET",
    "POSTBACK_KEY",
  ])
    delete env[key];
  const child = spawn(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), base], {
    env: {
      ...env,
      CLICK_BASE: base,
      PROXY_URL: base,
      CLICK_ID,
      CLICK_TOKEN_SECRET: "fixture-click-secret-230",
      POSTBACK_KEY: "fixture-postback-key-230",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const timeout = setTimeout(() => child.kill(), 15000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    return { code, output };
  } finally {
    clearTimeout(timeout);
  }
}

function assertRedacted(output) {
  for (const value of FORBIDDEN_OUTPUT)
    assert.equal(output.includes(value), false, "diagnostics must omit credentials, tokens and business values");
}

const jsonResponse = (body, status = 200, cache = "no-store") =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "cache-control": cache, "content-type": "application/json" },
  });

test("admin session confines Bearer requests to normalized API paths on the configured origin", async () => {
  const requests = [];
  const session = await createAdminSession({
    base: "https://fixture.invalid",
    env: { ADMIN_TOKEN: TOKEN },
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return jsonResponse({ ok: true });
    },
  });
  for (const path of [
    "https://example.invalid/api/report",
    "//example.invalid/api/report",
    "/outside",
    "/api/../../outside",
    "/api/%2e%2e/../outside",
    "/api/report#fragment",
    "/api/..\\..\\outside",
    "/api/\n/report",
    null,
  ]) {
    await assert.rejects(() => session.fetch(path), /API path/);
  }
  assert.equal(requests.length, 0, "invalid paths must never send the token");
  await session.fetch("/api/./report?next=https://example.invalid");
  assert.equal(requests[0].url, "https://fixture.invalid/api/report?next=https://example.invalid");
  assert.equal(requests[0].init.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(requests[0].init.redirect, "error");
  assert.equal(requests[0].init.cache, "no-store");
});

test("admin session rejects unsafe base URLs and invalid tokens before login or reads", async () => {
  const fetchImpl = () => {
    throw new Error("unexpected request");
  };
  for (const base of [
    "invalid",
    "ftp://fixture.invalid",
    "http://fixture.invalid",
    "https://user:password@fixture.invalid",
    "https://fixture.invalid/api/",
    "https://fixture.invalid?token=secret",
    "https://fixture.invalid#fragment",
  ]) {
    await assert.rejects(() => createAdminSession({ base, env: { ADMIN_TOKEN: TOKEN }, fetchImpl }), /HTTPS origin/);
  }
  for (const token of ["Bearer token", "bad\r\ntoken", " ", 123]) {
    await assert.rejects(
      () => createAdminSession({ base: "https://fixture.invalid", env: { ADMIN_TOKEN: token }, fetchImpl }),
      /token is missing or invalid/,
    );
  }
  await assert.rejects(
    () => createAdminSession({ base: "https://fixture.invalid", env: {}, fetchImpl }),
    /provide ADMIN_TOKEN/,
  );
});

test("admin session uses the login contract and rejects unsuccessful or malformed sessions safely", async () => {
  const env = { ADMIN_USERNAME: USER, ADMIN_PASSWORD: PASSWORD };
  const requests = [];
  const session = await createAdminSession({
    base: "https://fixture.invalid",
    env,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return url.endsWith("/login") ? jsonResponse({ ok: true, token: TOKEN }) : jsonResponse({ ok: true });
    },
  });
  await session.fetch("/api/report");
  assert.equal(requests[0].url, "https://fixture.invalid/api/admin/auth/login");
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.body, JSON.stringify({ username: USER, password: PASSWORD }));
  assert.equal(requests[0].init.redirect, "error");
  assert.equal(requests[0].init.cache, "no-store");
  assert.equal(requests[1].init.headers.authorization, `Bearer ${TOKEN}`);
  for (const response of [
    jsonResponse({ token: TOKEN }, 401),
    jsonResponse({ ok: false, token: TOKEN }),
    jsonResponse({ ok: true }),
    new Response(PRIVATE_ID),
  ]) {
    await assert.rejects(
      () => createAdminSession({ base: "https://fixture.invalid", env, fetchImpl: async () => response }),
      (error) => !adminErrorMessage(error).includes(PRIVATE_ID),
    );
  }
});

test("admin session sanitizes network failures and unsafe protected responses", async () => {
  const failingFetch = async () => {
    throw new Error(PRIVATE_ID);
  };
  await assert.rejects(
    () =>
      createAdminSession({
        base: "https://fixture.invalid",
        env: { ADMIN_USERNAME: USER, ADMIN_PASSWORD: PASSWORD },
        fetchImpl: failingFetch,
      }),
    /network, redirect or timeout/,
  );
  const session = await createAdminSession({
    base: "https://fixture.invalid",
    env: { ADMIN_TOKEN: TOKEN },
    fetchImpl: failingFetch,
  });
  await assert.rejects(
    () => session.fetch("/api/report"),
    (error) => adminErrorMessage(error).includes("network") && !adminErrorMessage(error).includes(PRIVATE_ID),
  );
  assert.equal(adminErrorMessage(new Error(PRIVATE_ID)), "request or response validation failed");
  for (const response of [
    jsonResponse({ error: PRIVATE_ID }, 401),
    jsonResponse({ ok: true }, 200, "public, max-age=30"),
  ]) {
    const rejected = await createAdminSession({
      base: "http://127.0.0.1",
      env: { ADMIN_TOKEN: TOKEN },
      fetchImpl: async () => response,
    });
    await assert.rejects(
      () => rejected.fetch("/api/report"),
      (error) => !adminErrorMessage(error).includes(PRIVATE_ID),
    );
  }
});

for (const script of SCRIPTS) {
  test(`reports use login Bearer: ${script}`, async () => {
    await withFixture(async ({ base, requests }) => {
      const result = await runScript(script, base, { ADMIN_USERNAME: USER, ADMIN_PASSWORD: PASSWORD });
      assert.equal(result.code, 0, "the authenticated smoke check must pass");
      const logins = requests.filter((request) => request.path === "/api/admin/auth/login");
      assert.equal(logins.length, 1, "the script must obtain its token from the actual login route");
      assert.equal(logins[0].validLogin, true);
      const reads = requests.filter((request) => request.protectedRead);
      assert.ok(reads.length > 0);
      assert.ok(
        reads.every((request) => request.authorization === `Bearer ${TOKEN}`),
        "every protected read must carry the login token",
      );
      assert.ok(
        requests
          .filter((request) => !request.protectedRead && request.path !== "/api/admin/auth/login")
          .every((request) => !request.authorization),
        "public click/postback requests must not receive an admin Bearer",
      );
      assertRedacted(result.output);
    });
  });

  test(`reports accept an explicit token: ${script}`, async () => {
    await withFixture(
      async ({ base, requests }) => {
        const result = await runScript(script, base, { ADMIN_TOKEN: TOKEN });
        assert.equal(result.code, 0);
        assert.equal(
          requests.some((request) => request.path === "/api/admin/auth/login"),
          false,
        );
        const reads = requests.filter((request) => request.protectedRead);
        assert.ok(reads.length > 0);
        assert.ok(reads.every((request) => request.authorization === `Bearer ${TOKEN}`));
        assertRedacted(result.output);
      },
      { enforceAuth: true },
    );
  });

  test(`reports fail before requests without admin credentials: ${script}`, async () => {
    await withFixture(async ({ base, requests }) => {
      const result = await runScript(script, base);
      assert.equal(result.code, 2);
      assert.equal(requests.length, 0, "missing auth must fail before protected reads or click/postback writes");
      assertRedacted(result.output);
    });
  });

  test(`reports stop after a denied login: ${script}`, async () => {
    await withFixture(
      async ({ base, requests }) => {
        const result = await runScript(script, base, { ADMIN_USERNAME: USER, ADMIN_PASSWORD: PASSWORD });
        assert.equal(result.code, 2);
        assert.deepEqual(
          requests.map((request) => request.path),
          ["/api/admin/auth/login"],
        );
        assertRedacted(result.output);
      },
      { loginStatus: 401 },
    );
  });
}

for (const [name, options] of [
  ["malformed login JSON", { loginMalformed: true }],
  ["login redirect", { loginRedirect: true }],
  ["malformed report JSON", { readMalformed: true }],
  ["denied protected read", { readStatus: 401 }],
  ["publicly cacheable report", { publicCache: true }],
]) {
  test(`report errors are safe: ${name}`, async () => {
    await withFixture(async ({ base }) => {
      const result = await runScript("stats-summary.mjs", base, { ADMIN_USERNAME: USER, ADMIN_PASSWORD: PASSWORD });
      assert.equal(result.code, 2);
      assertRedacted(result.output);
    }, options);
  });
}

test("an empty PROXY_URL enables direct local requests", async () => {
  await withFixture(
    async ({ base }) => {
      const result = await runScript("stats-summary.mjs", base, { ADMIN_TOKEN: TOKEN, PROXY_URL: "" });
      assert.equal(result.code, 0);
      assertRedacted(result.output);
    },
    { enforceAuth: true },
  );
});

test("attribution rejects an invalid explicit token before click/postback writes", async () => {
  await withFixture(
    async ({ base, requests }) => {
      const result = await runScript("attribution-e2e-cloud.mjs", base, { ADMIN_TOKEN: TOKEN });
      assert.equal(result.code, 2);
      assert.equal(
        requests.some((request) => request.path.startsWith("/c/") || request.path === "/api/postback"),
        false,
        "a rejected session must not create a click or conversion",
      );
      assert.deepEqual(
        requests.map((request) => request.path),
        ["/api/admin/auth/me"],
      );
      assertRedacted(result.output);
    },
    { readStatus: 401 },
  );
});
