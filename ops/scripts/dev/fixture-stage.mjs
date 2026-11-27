import { digest } from "./local-fixture.mjs";
import { validReceipt } from "./preflight-evidence.mjs";
import {
  FIXTURE_MODE,
  toolingPathsOnly,
  validFixtureIdentity,
  validLocalFixtureBusiness,
  validRemoteContract,
  validFixtureStage,
  fixtureArchiveMatches,
  selectFixtureBusiness,
} from "./fixture-stage-evidence.mjs";

const blocked = (code) => {
  throw Object.assign(new Error("Stage blocked: " + code), { category: "contract", code });
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export async function executeFixtureStage({ base, check, contract }, io) {
  const source = await io.inspect();
  // Invalidate even if an exact candidate's preflight or selected inputs are now invalid.
  const cached = await io.cached(source.head);
  await io.invalidate(source.head);
  let step = "inputs";
  try {
    if (!source.clean || !validReceipt(await io.preflight(source.head), source.head, source.tree))
      blocked("clean-preflight-required");
    if (check !== "ops/scripts/dev/local-fixture-check.mjs" || contract !== "ops/scripts/dev/remote-contract.mjs")
      blocked("reviewed-tooling-scripts-required");
    const fixture = await io.fixtureIdentity(),
      scope = await io.scope(source);
    if (
      !validFixtureIdentity(fixture) ||
      scope?.name !== "development-tooling" ||
      !toolingPathsOnly(scope.changedPaths)
    )
      blocked("tooling-scope-required");
    const script = { path: check, sha256: await io.checkHash(check) },
      remoteScript = { path: contract, sha256: await io.checkHash(contract) };
    await io.verifyInputs({ source, fixture, scope, check: script, contract: remoteScript });
    const inputsKey = digest(JSON.stringify({ source, base, fixture, scope, script }));
    const unchanged = async (artifact) => {
      if (
        !same(await io.inspect(), source) ||
        !same(await io.fixtureIdentity(), fixture) ||
        (await io.checkHash(check)) !== script.sha256 ||
        (await io.checkHash(contract)) !== remoteScript.sha256 ||
        (await io.artifactHash()) !== artifact
      )
        blocked("verification-inputs-changed");
    };
    let artifact;
    try {
      artifact = await io.artifactHash();
    } catch {
      /* build required */
    }
    if (
      validFixtureStage(cached?.stage, source.head, source.tree) &&
      same(cached.stage.fixture, fixture) &&
      same(cached.stage.scope, scope) &&
      same(cached.stage.check, script) &&
      same(cached.stage.contract, remoteScript) &&
      cached.stage.business.base === base &&
      cached.stage.build.artifactSha256 === artifact &&
      fixtureArchiveMatches(cached.stage, cached.businessBytes, cached.remoteBytes)
    ) {
      // A bounded read-only probe always confirms that the installed version has not changed.
      step = "remote-contract";
      const remoteBytes = await io.runContract({ contract, fixture }),
        remote = JSON.parse(remoteBytes);
      if (!validRemoteContract(remote, scope, fixture))
        throw Object.assign(
          new Error("Stage blocked: remote-contract-failed"),
          remote.failure ?? { category: "contract", code: "remote-identity-or-coverage" },
        );
      await unchanged(artifact);
      await io.verifyRemoteScope(remote, source.head);
      const stage = {
        ...cached.stage,
        remote: { ...remote, evidenceSha256: digest(remoteBytes) },
        recordedAt: io.now(),
      };
      if (!validFixtureStage(stage, source.head, source.tree)) blocked("invalid-stage-evidence");
      await io.persist(source.head, { stage, businessBytes: cached.businessBytes, remoteBytes });
      return { head: source.head, tree: source.tree, reused: true, artifactSha256: artifact };
    }
    const partial = await io.partial(source.head);
    step = "build";
    if (!(
      partial?.build?.head === source.head &&
      partial.build.tree === source.tree &&
      partial.build.status === 0 &&
      partial.build.artifactSha256 === artifact
    )) {
      await io.build();
      await io.bundle();
      artifact = await io.artifactHash();
      await io.saveBuild(source.head, { head: source.head, tree: source.tree, status: 0, artifactSha256: artifact });
    }
    await unchanged(artifact);
    step = "local-business";
    const key = digest(JSON.stringify({ inputsKey, artifactSha256: artifact }));
    let businessBytes = partial?.businessBytes,
      record;
    try {
      record = JSON.parse(businessBytes);
    } catch {
      /* check required */
    }
    const localReused =
      partial?.local?.key === key &&
      partial.local.evidenceSha256 === digest(businessBytes ?? "") &&
      validLocalFixtureBusiness(record, source.tree, base, fixture, scope);
    if (!localReused) {
      businessBytes = await io.runCheck({ base, check, head: source.head, tree: source.tree, fixture, scope });
      record = JSON.parse(businessBytes);
      if (!validLocalFixtureBusiness(record, source.tree, base, fixture, scope)) blocked("local-business-coverage");
      await unchanged(artifact);
      await io.saveLocal(source.head, { key, evidenceSha256: digest(businessBytes) }, businessBytes);
    }
    step = "remote-contract";
    const remoteBytes = await io.runContract({ contract, fixture }),
      remote = JSON.parse(remoteBytes);
    if (!validRemoteContract(remote, scope, fixture))
      throw Object.assign(
        new Error("Stage blocked: remote-contract-failed"),
        remote.failure ?? { category: "contract", code: "remote-identity-or-coverage" },
      );
    const stage = {
      version: 2,
      mode: FIXTURE_MODE,
      head: source.head,
      tree: source.tree,
      scope,
      fixture,
      build: { status: 0, artifactSha256: artifact },
      bundle: { status: 0 },
      check: script,
      contract: remoteScript,
      business: { ...selectFixtureBusiness(record), evidenceSha256: digest(businessBytes) },
      remote: { ...remote, evidenceSha256: digest(remoteBytes) },
      recordedAt: io.now(),
    };
    if (!validFixtureStage(stage, source.head, source.tree)) blocked("invalid-stage-evidence");
    await io.verifyRemoteScope(remote, source.head);
    await unchanged(artifact);
    await io.persist(source.head, { stage, businessBytes, remoteBytes });
    return { head: source.head, tree: source.tree, reused: localReused, artifactSha256: artifact };
  } catch (e) {
    await io.invalidate(source.head);
    await io.failure(source.head, {
      status: 1,
      head: source.head,
      tree: source.tree,
      mode: FIXTURE_MODE,
      step,
      category: ["environment", "contract", "business"].includes(e.category)
        ? e.category
        : step === "local-business"
          ? "business"
          : "contract",
      code: /^[a-z-]{1,80}$/.test(e.code ?? "") ? e.code : "verification-failed",
      recordedAt: io.now(),
    });
    throw e;
  }
}
