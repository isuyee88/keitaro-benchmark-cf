import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const head = "a".repeat(40);
const base = "b".repeat(40);
const repo = "owner/repo";
const compareUrl = `repos/${repo}/compare/${base}...${head}`;
const statusUrl = `repos/${repo}/commits/${head}/status`;
const metadata = { status: "ahead", merge_base_commit: { sha: base } };
const success = { sha: head, statuses: [{ context: "local/preflight", state: "success" }] };
const script = new URL("./verify-local-preflight.mjs", import.meta.url).href;
const query = "{status: .status, merge_base_commit: {sha: .merge_base_commit.sha}}";

// Exercise the gate without network calls. The large fixture really crosses
// spawnSync's default stdout buffer unless gh projects the compare response.
function run(config = {}) {
  const bootstrap = `
    import childProcess from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const fixture = ${JSON.stringify(config)};
    const calls = [];
    const buffers = [];
    const nativeSpawn = childProcess.spawnSync;
    childProcess.spawnSync = (command, args, options) => {
      if (command !== "gh") throw new Error("Unexpected process");
      calls.push({ command, args });
      const compare = args.some((arg) => arg.includes("/compare/"));
      if (compare && fixture.large) {
        const projected = !fixture.forceUnfiltered && args[args.indexOf("--jq") + 1] === ${JSON.stringify(query)};
        const source = "const data=" + JSON.stringify(${JSON.stringify(metadata)}) +
          "; data.files=[{patch:'x'.repeat(2*1024*1024)}];process.stdout.write(JSON.stringify(" +
          (projected ? "{status:data.status,merge_base_commit:{sha:data.merge_base_commit.sha}}" : "data") + "));";
        const result = nativeSpawn(process.execPath, ["--eval", source], options);
        buffers.push({ status: result.status, code: result.error?.code, stdoutBytes: Buffer.byteLength(result.stdout ?? "") });
        return result;
      }
      const response = compare ? fixture.compare : fixture.status;
      if (response?.error) return response;
      if (response?.exit !== undefined) return { ...response, status: response.exit };
      const payload = compare ? ("ancestry" in fixture ? fixture.ancestry : ${JSON.stringify(metadata)}) :
        (fixture.statuses?.[calls.length - 2] ?? fixture.evidence ?? ${JSON.stringify(success)});
      return { status: 0, stdout: response?.stdout ?? JSON.stringify(payload) };
    };
    syncBuiltinESMExports();
    globalThis.setTimeout = (resolve) => { queueMicrotask(resolve); return 1; };
    try {
      const verifier = await import(${JSON.stringify(script)});
      console.log(await verifier.verifyLocalPreflight({ env: process.env, invoke: childProcess.spawnSync }));
    }
    catch (error) { console.error(error.message); process.exitCode = 1; }
    finally {
      console.log("FIXTURE_CALLS=" + JSON.stringify(calls));
      console.log("FIXTURE_BUFFERS=" + JSON.stringify(buffers));
    }
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", bootstrap], {
    encoding: "utf8",
    env: {
      ...process.env,
      PREFLIGHT_SHA: head,
      PREFLIGHT_BASE_SHA: base,
      GITHUB_REPOSITORY: repo,
      GH_TOKEN: "fixture-env-gh-secret",
      GITHUB_TOKEN: "fixture-env-github-secret",
      ...config.env,
    },
  });
  const line = result.stdout.split("\n").find((line) => line.startsWith("FIXTURE_CALLS="));
  const bufferLine = result.stdout.split("\n").find((line) => line.startsWith("FIXTURE_BUFFERS="));
  return {
    ...result,
    calls: line ? JSON.parse(line.slice("FIXTURE_CALLS=".length)) : [],
    buffers: bufferLine ? JSON.parse(bufferLine.slice("FIXTURE_BUFFERS=".length)) : [],
  };
}

test("#258 large compare responses use a bounded metadata projection and preserve exact GET inputs", () => {
  const result = run({ large: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PASS local\/preflight/);
  assert.equal(result.buffers[0].status, 0);
  assert.ok(result.buffers[0].stdoutBytes < 256);
  assert.deepEqual(result.calls, [
    { command: "gh", args: ["api", "--method", "GET", compareUrl, "--jq", query] },
    { command: "gh", args: ["api", "--method", "GET", statusUrl] },
  ]);
  const unfiltered = run({ large: true, forceUnfiltered: true });
  assert.equal(unfiltered.status, 1);
  assert.match(unfiltered.stderr, /ENOBUFS/);
  assert.equal(unfiltered.buffers[0].code, "ENOBUFS");
  assert.ok(unfiltered.buffers[0].stdoutBytes > 1024 * 1024);
});

test("only ahead or identical ancestry with the exact base reaches the status gate", () => {
  for (const ancestry of [
    { ...metadata, status: "behind" },
    { ...metadata, status: "diverged" },
    { ...metadata, status: "unknown" },
    { ...metadata, merge_base_commit: { sha: head } },
    { status: "ahead" },
    null,
    [],
    {},
  ]) {
    const result = run({ ancestry });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /PR branch is behind its base/);
    assert.equal(result.calls.length, 1);
  }
  assert.equal(run({ ancestry: { ...metadata, status: "identical" } }).status, 0);
});

test("malformed compare and status JSON fail closed without printing response bodies", () => {
  for (const phase of ["compare", "status"]) {
    const result = run({ [phase]: { stdout: "private-response-body" } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid JSON/);
    assert.ok(result.stderr.includes(phase === "compare" ? compareUrl : statusUrl));
    assert.doesNotMatch(result.stderr, /private-response|private-re/);
    assert.equal(result.calls.length, phase === "compare" ? 1 : 2);
  }
});

test("transport diagnostics identify endpoint and failure while redacting credentials and limiting output", () => {
  for (const phase of ["compare", "status"]) {
    const result = run({
      [phase]: {
        status: null,
        error: { code: "ENOBUFS", message: "spawnSync gh ENOBUFS fixture-env-gh-secret" },
        stderr: "private stderr and response body",
        stdout: "private stdout and diff",
      },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ENOBUFS/);
    assert.ok(result.stderr.includes(phase === "compare" ? compareUrl : statusUrl));
    assert.doesNotMatch(result.stderr, /fixture-env-gh-secret|private stderr|private stdout/);
  }
  const result = run({
    compare: {
      exit: 1,
      stderr:
        "Resource not accessible by integration fixture-env-gh-secret fixture-env-github-secret " +
        "github_pat_sensitive_value ghp_sensitivevalue\nAuthorization: Bearer hidden\n" +
        "x".repeat(2000),
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Resource not accessible by integration/);
  assert.doesNotMatch(result.stderr, /fixture-env-|sensitive_value|sensitivevalue|Bearer hidden/);
  assert.ok(result.stderr.length < 1400);
});

test("local status still requires one successful context on the exact head", () => {
  for (const evidence of [
    { ...success, sha: base },
    { ...success, statuses: [] },
    { ...success, statuses: [{ context: "local/preflight", state: "failure" }] },
    { ...success, statuses: [...success.statuses, ...success.statuses] },
    {},
  ]) {
    const result = run({ evidence });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing successful local\/preflight/);
    assert.equal(result.calls.length, 20);
  }
  const result = run({ statuses: [{ ...success, statuses: [] }, success] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls.length, 3);
});

test("invalid SHA and repository inputs fail before invoking gh", () => {
  for (const env of [
    { PREFLIGHT_SHA: "bad" },
    { PREFLIGHT_BASE_SHA: "bad" },
    { GITHUB_REPOSITORY: "owner/repo/extra" },
  ]) {
    const result = run({ env });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Expected exact/);
    assert.equal(result.calls.length, 0);
  }
});
