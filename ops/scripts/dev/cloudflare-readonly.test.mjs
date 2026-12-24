import test from "node:test";
import assert from "node:assert/strict";
const api = await import("./cloudflare-readonly.mjs").catch(() => ({}));
const id = "11111111-1111-4111-8111-111111111111",
  worker = "keitaro-benchmark-cf";
const status = ["deployments", "status", "--name", worker, "--json"];
test("transient timeout retries only exact read-only snapshot commands", async () => {
  assert.equal(typeof api.readonlyCommand, "function");
  let calls = 0;
  const events = [];
  const result = await api.readonlyCommand(
    status,
    async () => {
      calls++;
      if (calls < 3) throw Object.assign(Error("secret raw output"), { code: "ETIMEDOUT" });
      return { ok: true };
    },
    { delay: async () => {}, onAttempt: (e) => events.push(e) },
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 3);
  assert.doesNotMatch(JSON.stringify(events), /secret/);
});
for (const args of [
  ["deploy"],
  ["rollback", id],
  ["d1", "execute", id, "--remote"],
  ["versions", "view", id, "--name", "other", "--json"],
  [...status, "--extra"],
  ["versions", "view", "bad", "--name", worker, "--json"],
])
  test("rejects non-snapshot command " + args.join(" "), async () => {
    assert.equal(typeof api.readonlyCommand, "function");
    let calls = 0;
    await assert.rejects(
      api.readonlyCommand(args, async () => {
        calls++;
      }),
      /snapshot_command/,
    );
    assert.equal(calls, 0);
  });
for (const code of ["EACCES", "HTTP_401", "HTTP_403", "HTTP_404", "INVALID_JSON", "IDENTITY_MISMATCH"])
  test("does not retry " + code, async () => {
    assert.equal(typeof api.readonlyCommand, "function");
    let calls = 0;
    await assert.rejects(
      api.readonlyCommand(
        status,
        async () => {
          calls++;
          throw Object.assign(Error("private"), { code });
        },
        { delay: async () => {} },
      ),
    );
    assert.equal(calls, 1);
  });
test("timeout retries are bounded and versions UUID snapshot is allowed", async () => {
  assert.equal(typeof api.readonlyCommand, "function");
  let calls = 0;
  await assert.rejects(
    api.readonlyCommand(
      ["versions", "view", id, "--name", worker, "--json"],
      async () => {
        calls++;
        throw Object.assign(Error("private"), { name: "TimeoutError" });
      },
      { delay: async () => {} },
    ),
  );
  assert.equal(calls, 3);
});
test("service retries only fixed account/Worker GET timeouts and redacts errors", async () => {
  let calls = 0;
  const seen = [];
  const value = await api.readonlyService(
    "a".repeat(32),
    async (url) => {
      seen.push(url);
      if (++calls < 3) throw { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } };
      return "ok";
    },
    { delay: async () => {} },
  );
  assert.equal(value, "ok");
  assert.equal(calls, 3);
  assert.ok(
    seen.every(
      (s) =>
        s ===
        "https://api.cloudflare.com/client/v4/accounts/" + "a".repeat(32) + "/workers/services/keitaro-benchmark-cf",
    ),
  );
  await assert.rejects(
    api.readonlyService("bad", () => {
      throw Error("must not run");
    }),
    /account_invalid/,
  );
  calls = 0;
  await assert.rejects(
    api.readonlyService(
      "a".repeat(32),
      async () => {
        calls++;
        throw Error("secret-401");
      },
      { delay: async () => {} },
    ),
    /SNAPSHOT_REJECTED/,
  );
  assert.equal(calls, 1);
});
test("stderr timeout classification never retries authentication, absent resources or arbitrary network errors", () => {
  for (const stderr of [
    "ETIMEDOUT",
    "UND_ERR_CONNECT_TIMEOUT",
    "request timed out",
    "The request to Cloudflare's API timed out",
  ])
    assert.equal(api.snapshotCommandError({ stderr }).code, "ETIMEDOUT");
  for (const stderr of [
    "401 ETIMEDOUT",
    "403 request timed out",
    "404 UND_ERR_CONNECT_TIMEOUT",
    "ECONNRESET",
    "API rejected",
  ])
    assert.equal(api.snapshotCommandError({ stderr }).code, "SNAPSHOT_REJECTED");
  assert.equal(api.snapshotCommandError({ error: { code: "ETIMEDOUT" } }).code, "ETIMEDOUT");
  assert.equal(api.snapshotCommandError({ error: { code: "ETIMEDOUT" }, stderr: "403" }).code, "SNAPSHOT_REJECTED");
  const safe = api.snapshotCommandError({
    status: 1,
    stderr: "Bearer secret-token-xyz HTTP 502 [code: 10021] account=deadbeef",
  });
  assert.match(safe.message, /code=SNAPSHOT_REJECTED/);
  assert.match(safe.message, /exit=1/);
  assert.match(safe.message, /cfCodes=10021/);
  assert.match(safe.message, /http=502/);
  assert.doesNotMatch(safe.message, /secret-token-xyz|deadbeef/);
});
