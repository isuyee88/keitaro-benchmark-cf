import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { digest } from "./local-upload-confirmation-evidence.mjs";
import { recoveryFixture, businessFixture } from "./local-reader-floor-recovery.fixtures.mjs";
import { validateRecoveryBusiness } from "./local-reader-floor-business-evidence.mjs";
import { APPROVED_FLOOR } from "./local-reader-floor-recovery.mjs";
const api = await import("./local-reader-floor-asn-evidence.mjs").catch(() => ({}));
const installedSources = new Map();

function readInstalledSource(root, path) {
  if (!installedSources.has(path)) {
    installedSources.set(
      path,
      execFileSync("git", ["show", `${APPROVED_FLOOR.sha}:${path}`], {
        cwd: root,
        encoding: "utf8",
        windowsHide: true,
      }),
    );
  }
  return installedSources.get(path);
}

export function asnFixture() {
  const context = {
    installed: { sha: APPROVED_FLOOR.sha, tree: APPROVED_FLOOR.tree },
    tool: { sha: "c".repeat(40) },
    expectedRemote: { accountId: "d1215a30b84b673ef0367010b0e78c10" },
  };
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const gitRead = ([, spec]) => {
    const separator = spec.indexOf(":");
    const path = spec.slice(separator + 1);
    // The fixed replay closure belongs to the installed commit, never the evolving worktree.
    if (spec.startsWith(`${APPROVED_FLOOR.sha}:`)) return readInstalledSource(root, path);
    return path === "ops/scripts/dev/reader-floor-asn-contract.mjs"
      ? "collector"
      : readFileSync(resolve(root, path), "utf8");
  };
  const generation = "reviewed-generation",
    prefix = `ipdb:idx:${generation}:`;
  const rows = [
    ["ipdb:idx:gen", generation],
    [prefix + "asn:hosting", "[15169]"],
    ["ipdb:idx:gen", generation],
    [prefix + "meta", JSON.stringify({ version: 2, generation, complete: true })],
    [prefix + "v4:203", "[]"],
    [prefix + "asn:hosting", "[15169]"],
    [prefix + "asn:vpn", "[]"],
    [prefix + "v4:203", "[]"],
  ];
  const bytes = rows.map(([key, body]) =>
    Buffer.from(
      JSON.stringify({
        key,
        observedAt: "2026-11-27T08:00:00Z",
        request: {
          method: "GET",
          origin: "https://api.cloudflare.com",
          path: `/accounts/${context.expectedRemote.accountId}/storage/kv/namespaces/6be399cf7b0944ce9304b74a346cf64c/values/${encodeURIComponent(key)}`,
        },
        response: { status: 200, body },
      }),
    ),
  );
  const result = {
    ipClass: "hosting",
    proxy: true,
    score: 40,
    reasons: ["dc:asn"],
    sources: ["iplogs-datacenter-asns"],
    trust: false,
  };
  const report = {
    kind: "installed-asn-remote-kv-contract",
    source: {
      ...context.installed,
      files: (api.ASN_SOURCE_FILES ?? []).map((path) => ({
        path,
        sha256: digest(gitRead(["show", `${context.installed.sha}:${path}`])),
      })),
    },
    collector: { path: "ops/scripts/dev/reader-floor-asn-contract.mjs", sha256: digest("collector") },
    target: { accountId: context.expectedRemote.accountId, namespaceId: "6be399cf7b0944ce9304b74a346cf64c" },
    environment: "production",
    remoteBindings: true,
    mocked: false,
    execution: "original-installed-source/node/real-kv-rest-adapter",
    controlledInput: true,
    cacheApiAvailable: false,
    observedAt: "2026-11-27T08:01:00Z",
    generation,
    input: {
      ip: "203.0.113.1",
      asn: 15169,
      settings: {
        enabled: true,
        proxyClasses: ["tor", "vpn", "hosting", "abuse"],
        useTrustedLists: false,
        observeOnly: false,
      },
      bots: { enableTrustedBotList: false, trustedIpList: [], trustedAsnList: [] },
      cacheBase: "https://p.isuyee.com",
    },
    first: { result, reads: rows.slice(2, 7).map(([key]) => key) },
    second: { result, reads: [prefix + "v4:203"] },
    files: bytes.map((b, i) => ({ path: `kv-${i}.json`, bytes: b.length, sha256: digest(b) })),
  };
  return {
    report,
    context,
    gitRead,
    observedAt: Date.parse(report.observedAt),
    readBytes: (path) => bytes[Number(path.match(/\d+/)[0])],
    bytes,
  };
}
test("ASN fixture binds source identity and lock to the approved installed Git commit", () => {
  const f = asnFixture();
  assert.deepEqual(f.context.installed, { sha: APPROVED_FLOOR.sha, tree: APPROVED_FLOOR.tree });
  for (const path of ["src/lib/runtime-settings.ts", "package-lock.json"]) {
    const spec = `${APPROVED_FLOOR.sha}:${path}`;
    const expected = execFileSync("git", ["show", spec], {
      cwd: fileURLToPath(new URL("../../../", import.meta.url)),
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(f.gitRead(["show", spec]), expected);
  }
});

test("ASN proof replays installed classifier with raw real-KV observations and memo reads", () => {
  const f = asnFixture();
  assert.equal(api.validateAsnContract(f.report, f), true);
});
test("ASN labels, source changes, raw tamper, missing reads and mock inputs fail closed", () => {
  for (const mutate of [
    (r) => (r.mocked = true),
    (r) => (r.target.namespaceId = "f".repeat(32)),
    (r) => r.source.files.pop(),
    (r) => (r.first.result = { reasons: ["dc:asn"] }),
    (r) => r.first.reads.pop(),
    (r) => r.second.reads.push("ipdb:idx:gen"),
    (r) => (r.input.asn = 99999),
    (r) => (r.files[0].sha256 = "0".repeat(64)),
  ]) {
    const f = asnFixture();
    mutate(f.report);
    assert.throws(() => api.validateAsnContract(f.report, f));
  }
});

test("full business proof binds nested per-run ASN replay and a real installed classification", (t) => {
  const f = recoveryFixture(t),
    a = asnFixture();
  const gitRead = (args, trim) =>
    api.ASN_SOURCE_FILES.some((p) => args[1]?.endsWith(":" + p)) ||
    args[1] === `${APPROVED_FLOOR.sha}:package-lock.json` ||
    args[1]?.endsWith(":ops/scripts/dev/reader-floor-asn-contract.mjs")
      ? a.gitRead(args)
      : f.gitRead(args, trim);
  const b = businessFixture(f.context, gitRead),
    prefix = "asn-contract-unique-run/";
  a.report.source = { ...a.report.source, ...f.context.installed };
  b.observations[prefix + "asn-contract.json"] = a.report;
  for (const file of a.report.files) b.observations[prefix + file.path] = JSON.parse(a.readBytes(file.path));
  const row = b.observations["click-query.json"].response.body.rows[0];
  row.requestContext = { asn: "136199", ip_class: "clean", ip_proxy: false, ip_score: 0, ip_reason: [] };
  b.report.observedAt = "2026-11-27T09:00:00Z";
  b.report.observations.asn = {
    mode: "original-source-real-kv",
    file: prefix + "asn-contract.json",
    liveClickId: row.clickId,
  };
  b.report.checks.find((c) => c.name === "asn-hit").evidence = [prefix + "asn-contract.json"];
  b.seal();
  const options = { context: f.context, gitRead, readObservationBytes: b.readObservationBytes };
  assert.equal(validateRecoveryBusiness(b.report, options), true);
  row.requestContext.ip_class = undefined;
  b.seal();
  assert.throws(() => validateRecoveryBusiness(b.report, options));
});
