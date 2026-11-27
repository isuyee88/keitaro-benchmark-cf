import test from "node:test";
import assert from "node:assert/strict";
const probe = await import("./remote-contract.mjs").catch(() => ({}));
const health = {
  status: "ok",
  db: "1.60.0",
  environment: "prod",
  ts: new Date().toISOString(),
  cloudflareVersion: { id: "08cf8f61-8845-44d9-a1cc-1bb5e7bb0fbc", tag: `gh-${"a".repeat(40)}` },
};
const response = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

test("fixed GET probes record installed code separately, with no cloud session/batch claim", async () => {
  assert.equal(typeof probe.runRemoteContract, "function");
  const calls = [];
  const r = await probe.runRemoteContract({
    fetcher: async (url, opts) => {
      calls.push(url);
      assert.equal(opts.method, "GET");
      assert.equal(opts.redirect, "manual");
      return url.endsWith("/health") ? response(health) : response({ ok: false }, 401);
    },
  });
  assert.equal(r.status, 0);
  assert.equal(r.transport, "http-api");
  assert.equal(r.deployed.tag, health.cloudflareVersion.tag);
  assert.equal(r.sourceTree, undefined);
  assert.equal(r.coverage.includes("d1-batch-atomicity"), false);
  assert.equal(r.coverage.includes("d1-session-consistency"), false);
  assert.deepEqual(calls, ["https://p.isuyee.com/api/health", "https://p.isuyee.com/api/admin/campaigns"]);
});

test("200 degraded, invalid identity, timeout and unauthorized contracts fail with sanitized classifications", async () => {
  assert.equal(typeof probe.runRemoteContract, "function");
  for (const [fetcher, category] of [
    [async () => response({ ...health, status: "degraded", db: "unreachable" }), "business"],
    [async () => response({ ...health, cloudflareVersion: {} }), "contract"],
    [
      async () => {
        throw Error("timeout secret=https://user:password@example.org");
      },
      "environment",
    ],
    [async () => response("<secret-html>", 403), "environment"],
    [async (url) => (url.endsWith("/health") ? response(health) : response({ ok: true })), "contract"],
  ]) {
    const r = await probe.runRemoteContract({ fetcher });
    assert.equal(r.status, 1);
    assert.equal(r.failure.category, category);
    assert.doesNotMatch(JSON.stringify(r), /password|secret-html|user:/);
  }
});

test("explicit proxy validation and schema mismatch cannot widen the fixed read-only contract", async () => {
  assert.equal(probe.parseContractProxy(undefined), null);
  assert.equal(probe.parseContractProxy("http://127.0.0.1:7897"), "http://127.0.0.1:7897");
  for (const value of [
    "https://127.0.0.1:7897",
    "http://user:secret@127.0.0.1:7897",
    "http://example.com:80",
    "http://127.0.0.1:7897/path",
  ])
    assert.throws(() => probe.parseContractProxy(value));
  const r = await probe.runRemoteContract({ fetcher: async () => response(health), expectedSchema: "9.0.0" });
  assert.equal(r.failure.category, "contract");
  assert.equal(r.failure.code, "schema-mismatch");
});

test("curl adapter enforces endpoints, explicit proxy, time/size bounds and transport failures", async () => {
  for (const proxy of [null, "http://127.0.0.1:7897"]) {
    const fetcher = probe.contractFetcher(proxy, {
      invoke: (_program, args, options) => {
        assert.equal(args[0], "--disable", "ignore user curlrc routes, credentials and extra URLs");
        assert.equal(options.shell, false);
        assert.equal(options.timeout, 15000);
        assert.ok(args.includes("--max-filesize"));
        assert.ok(args.includes("--connect-timeout"));
        assert.ok(!args.includes("--location"));
        assert.equal(args.includes("--proxy"), Boolean(proxy));
        assert.equal(args.at(-1), "https://p.isuyee.com/api/health");
        return {
          status: 0,
          stdout: `HTTP/1.1 200 Connection established\r\n\r\nHTTP/2 200\r\ncontent-type: application/json\r\ncache-control: no-store\r\n\r\n${JSON.stringify(health)}\n200`,
        };
      },
    });
    assert.deepEqual(await (await fetcher("https://p.isuyee.com/api/health")).json(), health);
    await assert.rejects(fetcher("https://example.com/"), /endpoint/);
  }
  for (const [r, code] of [
    [{ status: 28 }, "timeout"],
    [{ status: 7 }, "transport-unavailable"],
    [{ status: 0, stdout: "malformed" }, "invalid-http-response"],
  ]) {
    await assert.rejects(
      probe.contractFetcher(null, { invoke: () => r })("https://p.isuyee.com/api/health"),
      (e) => e.code === code,
    );
  }
});
