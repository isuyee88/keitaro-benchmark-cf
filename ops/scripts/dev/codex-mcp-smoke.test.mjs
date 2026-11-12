import test from "node:test";
import assert from "node:assert/strict";
import { SERVER_POLICIES, inspectMcp, parseRpcResponse, probeServer, smokeExitCode } from "./codex-mcp-smoke.mjs";

const secret = "github_pat_PRIVATE_SENTINEL";
const config = (name, changes = {}) => ({
  enabled: true,
  url: SERVER_POLICIES[name].url,
  ...(name === "github" ? { bearer_token_env_var: "GITHUB_TOKEN", http_headers: { "X-MCP-Readonly": "true" } } : {}),
  ...changes,
});
const rpc = (id, result) => ({ jsonrpc: "2.0", id, result });
const tools = (name) => ({ tools: [{ name: SERVER_POLICIES[name].tool, inputSchema: { type: "object" } }] });
const wire = (message, sse = false, headers = {}) =>
  new Response(sse ? `event: message\ndata: ${JSON.stringify(message)}\n\n` : JSON.stringify(message), {
    headers: { "content-type": sse ? "text/event-stream" : "application/json", ...headers },
  });
function transport(
  name,
  { sse = false, callResult = { content: [{ type: "text", text: "private response" }] }, onRequest } = {},
) {
  const calls = [];
  return {
    calls,
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, options, body });
      if (onRequest) return onRequest(body, calls.length);
      if (body.method === "initialize")
        return wire(
          rpc(body.id, {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "test", version: "1" },
          }),
          sse,
          { "mcp-session-id": "private-session" },
        );
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (body.method === "tools/list") return wire(rpc(body.id, tools(name)), sse);
      if (body.method === "tools/call") return wire(rpc(body.id, callResult), sse);
      throw new Error("unexpected method");
    },
  };
}

test("JSON and SSE decoding requires a matching JSON-RPC result and ignores notifications", () => {
  assert.deepEqual(parseRpcResponse(JSON.stringify(rpc(7, { ok: true })), "application/json", 7), { ok: true });
  const sse =
    ': heartbeat\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","id":7,\r\ndata: "result":{"ok":true}}\r\n\r\n';
  assert.deepEqual(parseRpcResponse(sse, "text/event-stream; charset=utf-8", 7), { ok: true });
  for (const [body, type] of [
    ["private malformed", "application/json"],
    [JSON.stringify(rpc(8, {})), "application/json"],
    [JSON.stringify({ id: 7, result: {} }), "application/json"],
    [JSON.stringify({ jsonrpc: "2.0", id: 7, error: { code: -1, message: secret } }), "application/json"],
    ["data: [DONE]\n\n", "text/event-stream"],
    [JSON.stringify(rpc(7, {})), "text/plain"],
  ]) {
    assert.throws(
      () => parseRpcResponse(body, type, 7),
      (error) => !String(error).includes(secret) && !String(error).includes("private malformed"),
    );
  }
});

for (const sse of [false, true]) {
  test(`handshake, discovery and bounded read-only invocation succeed over ${sse ? "SSE" : "JSON"}`, async () => {
    const mock = transport("github", { sse });
    const result = await probeServer("github", config("github"), {
      fetch: mock.fetch,
      env: { GITHUB_TOKEN: secret, CLOUDFLARE_API_TOKEN: "must-not-use" },
    });
    assert.equal(result.status, "pass");
    assert.equal(result.evidenceLevel, "tool-call");
    assert.equal(result.tool, "get_me");
    assert.deepEqual(
      mock.calls.map((call) => call.body.method),
      ["initialize", "notifications/initialized", "tools/list", "tools/call"],
    );
    assert.equal(mock.calls.at(-1).body.params.name, "get_me");
    assert.deepEqual(mock.calls.at(-1).body.params.arguments, {});
    assert.ok(
      mock.calls.every(
        (call) => call.options.redirect === "error" && call.options.headers.Authorization === `Bearer ${secret}`,
      ),
    );
    assert.ok(mock.calls.every((call) => call.options.headers["X-MCP-Readonly"] === "true"));
    assert.equal(mock.calls[1].body.id, undefined);
    assert.equal(mock.calls.at(-1).options.headers["Mcp-Session-Id"], "private-session");
    assert.equal(mock.calls.at(-1).options.headers["MCP-Protocol-Version"], "2025-03-26");
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SENTINEL|private-session|private response|must-not-use/);
  });
}

test("unknown endpoint, disabled server, literal credentials and write tools never reach the network", async () => {
  let count = 0;
  const options = {
    fetch: async () => {
      count += 1;
      throw new Error(secret);
    },
    env: { GITHUB_TOKEN: secret },
  };
  for (const changes of [
    { url: "https://attacker.invalid/mcp" },
    { enabled: false },
    { enabled_tools: ["get_me", "create_pull_request"] },
    { http_headers: { Authorization: secret } },
    { http_headers: {} },
    { http_headers: { "X-MCP-Readonly": "false" } },
    { http_headers: { "X-MCP-Readonly": "true", "X-Unknown": secret } },
    { env_http_headers: { "X-Unknown": "PRIVATE_ENV" } },
    { bearer_token_env_var: "OTHER_TOKEN" },
    { disabled_tools: ["get_me"] },
    { enabled_tools: ["search_code"] },
  ]) {
    assert.notEqual((await probeServer("github", config("github", changes), options)).status, "pass");
  }
  assert.equal((await probeServer("unknown", { url: "https://attacker.invalid" }, options)).status, "fail");
  assert.equal(count, 0);
});

test("missing GitHub token is unavailable without credential discovery or a request", async () => {
  let called = false;
  const result = await probeServer("github", config("github"), {
    env: {},
    fetch: async () => {
      called = true;
    },
  });
  assert.equal(result.status, "unavailable");
  assert.equal(result.code, "auth.missing");
  assert.equal(called, false);
});

test("403 bodies, thrown errors, RPC errors and tool isError results stay sanitized", async () => {
  const cases = [
    { fetch: async () => new Response(secret, { status: 403 }), status: "unavailable", code: "http.403" },
    {
      fetch: async () => {
        throw new Error(secret);
      },
      status: "unavailable",
      code: "network.error",
    },
    {
      fetch: async (_url, options) =>
        wire({ jsonrpc: "2.0", id: JSON.parse(options.body).id, error: { code: -1, message: secret } }),
      status: "fail",
      code: "protocol.rpc_error",
    },
    {
      fetch: transport("github", { callResult: { isError: true, content: [{ type: "text", text: secret }] } }).fetch,
      status: "fail",
      code: "tool.error",
    },
  ];
  for (const entry of cases) {
    const result = await probeServer("github", config("github"), { fetch: entry.fetch, env: { GITHUB_TOKEN: secret } });
    assert.equal(result.status, entry.status);
    assert.equal(result.code, entry.code);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SENTINEL|Bearer/);
  }
});

test("timeouts bound a fetch that ignores abort and a response stream that never finishes", async () => {
  for (const fetch of [
    async () => new Promise(() => {}),
    async () => new Response(new ReadableStream({ start() {} }), { headers: { "content-type": "application/json" } }),
  ]) {
    const result = await probeServer("cloudflare_docs", config("cloudflare_docs"), { fetch, timeoutMs: 20 });
    assert.equal(result.status, "unavailable");
    assert.equal(result.code, "network.timeout");
  }
});

test("missing tools, protocol mismatch and oversized responses cannot become successful evidence", async () => {
  const cases = [
    transport("github", {
      onRequest: (body) =>
        body.method === "initialize"
          ? wire(rpc(body.id, { protocolVersion: "private-invalid" }))
          : new Response(null, { status: 202 }),
    }).fetch,
    transport("github", {
      onRequest: (body) =>
        body.method === "notifications/initialized"
          ? new Response(null, { status: 202 })
          : wire(
              rpc(
                body.id,
                body.method === "initialize"
                  ? { protocolVersion: "2025-03-26", capabilities: { tools: {} } }
                  : { tools: [{ name: "create_pull_request" }] },
              ),
            ),
    }).fetch,
    async () => new Response("x".repeat(100), { headers: { "content-type": "application/json" } }),
  ];
  for (const fetch of cases) {
    const result = await probeServer("github", config("github"), {
      fetch,
      env: { GITHUB_TOKEN: secret },
      maxResponseBytes: 64,
    });
    assert.equal(result.status, "fail");
    assert.notEqual(result.evidenceLevel, "tool-call");
  }
});

test("all five services are independently reported; a 403 does not hide successful services", async () => {
  const servers = Object.fromEntries(Object.keys(SERVER_POLICIES).map((name) => [name, config(name)]));
  const mocks = Object.fromEntries(Object.keys(servers).map((name) => [name, transport(name)]));
  const result = await inspectMcp("/fixture", {
    read: () =>
      Object.entries(servers)
        .map(
          ([name, value]) =>
            `[mcp_servers.${name}]\nenabled = true\nurl = "${value.url}"\n${name === "github" ? 'bearer_token_env_var = "GITHUB_TOKEN"\nhttp_headers = { "X-MCP-Readonly" = "true" }\n' : ""}`,
        )
        .join("\n") + '[mcp_servers.untrusted]\nurl = "https://attacker.invalid"\n',
    env: { GITHUB_TOKEN: secret },
    fetch: (url, options) => {
      const name = Object.keys(servers).find((entry) => servers[entry].url === url);
      assert.ok(name);
      return name === "openaiDeveloperDocs" ? new Response(secret, { status: 403 }) : mocks[name].fetch(url, options);
    },
  });
  assert.equal(result.results.length, 5);
  assert.equal(result.results.filter((entry) => entry.status === "pass").length, 3);
  assert.equal(result.results.find((entry) => entry.name === "cloudflare_api").code, "auth.oauth_required");
  assert.equal(result.results.find((entry) => entry.name === "cloudflare_api").status, "unavailable");
  assert.equal(result.results.find((entry) => entry.name === "openaiDeveloperDocs").code, "http.403");
  assert.equal(result.status, "unavailable");
  assert.equal(smokeExitCode(result), 2);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SENTINEL|untrusted|attacker/);
});

test("unreadable configuration fails safely; exit code distinguishes broken policy from network gaps", async () => {
  for (const read of [
    () => {
      throw new Error(secret);
    },
    () => `invalid = "${secret}`,
  ]) {
    const result = await inspectMcp("/fixture", { read });
    assert.equal(result.status, "fail");
    assert.equal(result.code, "config.invalid");
    assert.equal(smokeExitCode(result), 1);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SENTINEL/);
  }
  assert.equal(smokeExitCode({ status: "pass" }), 0);
  assert.equal(smokeExitCode({ status: "unavailable" }), 2);
  assert.equal(smokeExitCode({ status: "fail" }), 1);
});

test("paged discovery sends only the configured safe tool after finding it", async () => {
  const mock = transport("github");
  const fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    if (body.method === "tools/list" && !body.params.cursor) {
      return wire(rpc(body.id, { tools: [{ name: "unrelated" }], nextCursor: "page-two" }));
    }
    if (body.method === "tools/list") assert.equal(body.params.cursor, "page-two");
    return mock.fetch(url, options);
  };
  const result = await probeServer("github", config("github"), { fetch, env: { GITHUB_TOKEN: secret } });
  assert.equal(result.status, "pass");
  assert.equal(mock.calls.at(-1).body.params.name, "get_me");
});

test("invalid session, cursor, tool result or token cannot produce successful call evidence", async () => {
  const cases = [
    async (_url, options) =>
      wire(rpc(JSON.parse(options.body).id, { protocolVersion: "2025-03-26", capabilities: { tools: {} } }), false, {
        "mcp-session-id": "x".repeat(1025),
      }),
    transport("github", {
      onRequest: (body) =>
        body.method === "initialize"
          ? wire(rpc(body.id, { protocolVersion: "2025-03-26", capabilities: { tools: {} } }))
          : body.method === "notifications/initialized"
            ? new Response(null, { status: 204 })
            : wire(rpc(body.id, { tools: [], nextCursor: 123 })),
    }).fetch,
    transport("github", { callResult: { content: [], isError: false } }).fetch,
  ];
  for (const fetch of cases) {
    const result = await probeServer("github", config("github"), { fetch, env: { GITHUB_TOKEN: secret } });
    assert.equal(result.status, "fail");
    assert.notEqual(result.evidenceLevel, "tool-call");
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SENTINEL/);
  }
  let called = false;
  const invalid = await probeServer("github", config("github"), {
    fetch: async () => {
      called = true;
    },
    env: { GITHUB_TOKEN: "invalid\r\ntoken" },
  });
  assert.equal(invalid.code, "auth.invalid");
  assert.equal(called, false);
});
