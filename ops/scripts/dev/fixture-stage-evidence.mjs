import { isDeepStrictEqual } from "node:util";
import { digest, sourceFixtureIdentity } from "./local-fixture.mjs";

const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
export const FIXTURE_MODE = "local-fixture+remote-contract";
export const LOCAL_CAPABILITIES = [
  "app-crud-save-reopen",
  "campaign-flow-associations",
  "fixture-boundaries",
  "local-d1-batch-rollback",
  "local-d1-session-read",
  "outbound-blocked",
  "browser-save-reopen",
];
export const REMOTE_CAPABILITIES = ["d1-schema-read", "admin-auth-boundary"];
export const FIXTURE_BUSINESS_FIELDS = [
  "base",
  "environment",
  "sourceTree",
  "remoteBindings",
  "mocked",
  "fixture",
  "coverage",
  "checks",
  "scope",
  "certifiable",
];
export const selectFixtureBusiness = (r) => Object.fromEntries(FIXTURE_BUSINESS_FIELDS.map((k) => [k, r?.[k]]));
export const remoteCoveragePasses = (r, required) =>
  Array.isArray(required) && Array.isArray(r?.coverage) && required.every((c) => r.coverage.includes(c));
const TOOLING_PATHS = new Set([
  ...[
    "cloudflare-dev",
    "fixture-stage",
    "fixture-stage-evidence",
    "local-fixture",
    "local-fixture-check",
    "remote-contract",
    "stage-verify",
    "local-release-evidence",
    "local-deploy",
    "local-reader-floor",
    "manual-release",
    "local-upload-confirmation",
    "local-upload-confirmation-evidence",
    "local-upload-confirmation-adapter",
    "pre-push-fast",
    "latency-probe",
    "latency-probe-evidence",
    "expand-only-guard",
  ].flatMap((name) => [`ops/scripts/dev/${name}.mjs`, `ops/scripts/dev/${name}.test.mjs`]),
  "ops/scripts/dev/cloudflare-dev.ts",
  "ops/scripts/dev/local-fixture-worker.ts",
  "ops/scripts/dev/local-fixture.d.mts",
  ".husky/pre-push",
]);
export function toolingPathsOnly(paths) {
  return (
    Array.isArray(paths) &&
    paths.length > 0 &&
    new Set(paths).size === paths.length &&
    paths.every(
      (p) =>
        typeof p === "string" &&
        !p.split("/").includes("..") &&
        (TOOLING_PATHS.has(p) ||
          /^(?:AGENTS\.md|vite\.config\.ts|package\.json|docs\/.+\.md|\.codex\/\.agents\/skills\/(?:track-delivery|codex-lifecycle)\/SKILL\.md|ops\/runbook\/.+\.md|ops\/fixtures\/local-development\.sql)$/.test(
            p,
          )),
    )
  );
}

// These exact reviewed bootstrap templates preserve the production Vite branch.
// Updating them requires an explicit review of the production configuration too.
const REVIEWED_BUILD_INPUTS = {
  "vite.config.ts": [
    "6091df6262a7801e6c2fdb5523b375f2c8ef7b226d6beb6b7398ad21aac229d7",
    "b304088328062d874876f781ca5cb1b405fb0300f96dfdfb17b7703af9cc66f9",
  ],
  "ops/scripts/dev/cloudflare-dev.ts": [
    "d0cfe02a3efdf70fd250c9eb1eaf83c1e22fe4752ed9a2c504989683d516f299",
    "7437e49a6b199b4296e884ff7e7429d4c40f654c171efed499da0dcbbf336a7b",
  ],
  "ops/scripts/dev/local-fixture.mjs": [null, "6a98b72856c6cb12f58af67fd5d9bc411228f38f1f3632e301cc2415d4ec48eb"],
};
const LOCAL_SCRIPTS = {
  "dev:local": "vite dev --mode offline",
  "fixture:local": "node ops/scripts/dev/local-fixture.mjs",
  "contract:remote": "node ops/scripts/dev/remote-contract.mjs",
};
export function verifyToolingContent(base, head, paths, git) {
  if (paths.includes("package-lock.json")) throw Error("Dependency lock must remain unchanged");
  if (paths.includes("package.json")) {
    const before = JSON.parse(git(["show", `${base}:package.json`])),
      after = JSON.parse(git(["show", `${head}:package.json`]));
    const withoutLocalScripts = (p) => ({
      ...p,
      scripts: Object.fromEntries(Object.entries(p.scripts ?? {}).filter(([k]) => !Object.hasOwn(LOCAL_SCRIPTS, k))),
    });
    if (!isDeepStrictEqual(withoutLocalScripts(before), withoutLocalScripts(after)))
      throw Error("Unreviewed package dependencies, metadata or production scripts");
    for (const [key, command] of Object.entries(LOCAL_SCRIPTS))
      if (before.scripts?.[key] !== after.scripts?.[key] && after.scripts?.[key] !== command)
        throw Error("Unreviewed package development script");
  }
  for (const [path, [previous, candidate]] of Object.entries(REVIEWED_BUILD_INPUTS)) {
    if (!paths.includes(path)) continue;
    const before =
      previous === null && !String(git(["ls-tree", "--name-only", base, "--", path])).trim()
        ? null
        : digest(git(["show", `${base}:${path}`]));
    if (![previous, candidate].includes(before) || digest(git(["show", `${head}:${path}`])) !== candidate)
      throw Error("Unreviewed production build input: " + path);
  }
}
export function validFixtureIdentity(f) {
  return (
    ["schemaSha256", "fixtureSha256", "toolingSha256"].every((k) => HASH.test(f?.[k] ?? "")) &&
    /^\d+\.\d+\.\d+$/.test(f?.schemaVersion ?? "")
  );
}
export function validChecks(checks) {
  return (
    Array.isArray(checks) &&
    checks.length > 0 &&
    new Set(checks.map((c) => c?.name)).size === checks.length &&
    checks.every((c) => /^[A-Za-z0-9][A-Za-z0-9 _./:-]{0,127}$/.test(c?.name ?? "") && c.status === 0)
  );
}
export function validLocalFixtureBusiness(b, tree, base, fixture, scope) {
  let loopback = false;
  try {
    const u = new URL(b?.base);
    loopback =
      u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) && u.origin === b.base;
  } catch {
    /* invalid origin */
  }
  return Boolean(
    loopback &&
    b.base === base &&
    b.environment === "local-fixture" &&
    b.sourceTree === tree &&
    b.remoteBindings === false &&
    b.mocked === false &&
    b.certifiable === true &&
    validFixtureIdentity(b.fixture) &&
    isDeepStrictEqual(b.fixture, fixture) &&
    isDeepStrictEqual(b.scope, scope) &&
    validChecks(b.checks) &&
    remoteCoveragePasses(b, LOCAL_CAPABILITIES) &&
    LOCAL_CAPABILITIES.every((n) => b.checks.some((c) => c.name === n && c.status === 0)),
  );
}
export function validRemoteContract(r, scope, fixture) {
  return Boolean(
    r?.version === 1 &&
    r.status === 0 &&
    r.transport === "http-api" &&
    r.origin === "https://p.isuyee.com" &&
    r.readOnly === true &&
    r.executesCandidate === false &&
    !Object.hasOwn(r, "sourceTree") &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(r.deployed?.id ?? "") &&
    SHA.test(scope?.baseHead ?? "") &&
    /^gh-[a-f0-9]{40}$/.test(r.deployed.tag ?? "") &&
    r.deployed.schemaVersion === fixture?.schemaVersion &&
    validChecks(r.checks) &&
    remoteCoveragePasses(r, REMOTE_CAPABILITIES) &&
    isDeepStrictEqual(r.coverage, REMOTE_CAPABILITIES) &&
    REMOTE_CAPABILITIES.every((n) => r.checks.some((c) => c.name === n && c.status === 0)) &&
    Number.isFinite(Date.parse(r.startedAt)) &&
    Number.isFinite(Date.parse(r.finishedAt)),
  );
}
export function validFixtureStage(s, head, tree) {
  return Boolean(
    SHA.test(head ?? "") &&
    SHA.test(tree ?? "") &&
    s?.version === 2 &&
    s.mode === FIXTURE_MODE &&
    s.head === head &&
    s.tree === tree &&
    s.build?.status === 0 &&
    HASH.test(s.build.artifactSha256 ?? "") &&
    s.bundle?.status === 0 &&
    HASH.test(s.check?.sha256 ?? "") &&
    s.check.path === "ops/scripts/dev/local-fixture-check.mjs" &&
    HASH.test(s.contract?.sha256 ?? "") &&
    s.contract.path === "ops/scripts/dev/remote-contract.mjs" &&
    s.scope?.name === "development-tooling" &&
    SHA.test(s.scope.baseHead ?? "") &&
    s.scope.baseHead !== head &&
    toolingPathsOnly(s.scope.changedPaths) &&
    validFixtureIdentity(s.fixture) &&
    validLocalFixtureBusiness(s.business, tree, s.business?.base, s.fixture, s.scope) &&
    HASH.test(s.business.evidenceSha256 ?? "") &&
    validRemoteContract(s.remote, s.scope, s.fixture) &&
    s.remote.deployed.tag !== `gh-${head}` &&
    HASH.test(s.remote.evidenceSha256 ?? ""),
  );
}
export function fixtureArchiveMatches(s, businessBytes, remoteBytes) {
  try {
    const b = JSON.parse(businessBytes),
      r = JSON.parse(remoteBytes),
      { evidenceSha256: _hash, ...remote } = s.remote;
    return (
      digest(businessBytes) === s.business.evidenceSha256 &&
      digest(remoteBytes) === s.remote.evidenceSha256 &&
      isDeepStrictEqual(selectFixtureBusiness(b), selectFixtureBusiness(s.business)) &&
      isDeepStrictEqual(r, remote)
    );
  } catch {
    return false;
  }
}
export function verifyFixtureGitInputs(s, git) {
  const tree = s.tree ?? s.source?.tree,
    head = s.head ?? s.source?.head;
  if (!SHA.test(tree ?? "") || !SHA.test(head ?? "") || !SHA.test(s.scope?.baseHead ?? ""))
    throw Error("Invalid fixture source identity");
  git(["merge-base", "--is-ancestor", s.scope.baseHead, head]);
  if (String(git(["rev-parse", `${head}^{tree}`])).trim() !== tree) throw Error("Fixture head tree mismatch");
  const paths = String(git(["diff", "--name-only", s.scope.baseHead, head, "--"]))
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  if (!toolingPathsOnly(paths) || !isDeepStrictEqual(paths, s.scope.changedPaths))
    throw Error("Fixture scope differs from Git objects");
  verifyToolingContent(s.scope.baseHead, head, paths, git);
  const names = String(git(["ls-tree", "-r", "--name-only", tree, "--", "migrations/"]))
    .trim()
    .split(/\r?\n/)
    .map((p) => p.slice("migrations/".length))
    .filter((n) => /^\d+_.+\.sql$/.test(n))
    .sort();
  const objects = new Map();
  const read = (path) => {
    if (!objects.has(path)) objects.set(path, Buffer.from(git(["show", `${tree}:${path}`])));
    return objects.get(path);
  };
  if (!isDeepStrictEqual(sourceFixtureIdentity(read, names), s.fixture))
    throw Error("Fixture or schema differs from Git objects");
  for (const script of [s.check, s.contract])
    if (digest(read(script.path)) !== script.sha256) throw Error("Fixture stage script differs from Git objects");
  if (s.remote) verifyRemoteGitScope(s.remote, head, git);
}

export function verifyRemoteGitScope(remote, head, git) {
  const deployed = remote?.deployed?.tag?.match(/^gh-([a-f0-9]{40})$/)?.[1];
  if (!SHA.test(head ?? "") || !deployed || deployed === head) throw Error("Invalid deployed source identity");
  git(["merge-base", "--is-ancestor", deployed, head]);
  const paths = String(git(["diff", "--name-only", deployed, head, "--"]))
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  if (!toolingPathsOnly(paths)) throw Error("Deployed scope includes untested production changes");
  verifyToolingContent(deployed, head, paths, git);
}

export function verifyFixtureReleaseArchive(stage, archive, git) {
  if (
    !validFixtureStage(stage, stage?.head, stage?.tree) ||
    !fixtureArchiveMatches(stage, Buffer.from(archive?.business ?? ""), Buffer.from(archive?.remote ?? ""))
  )
    throw Error("Fixture release archive is incomplete or changed");
  verifyFixtureGitInputs(stage, git);
}
