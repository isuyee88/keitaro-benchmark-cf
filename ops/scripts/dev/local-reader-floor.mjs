import assertNode from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { activeDeployment } from "../ci/release-record.mjs";
import { parseReleaseProvenance, planDeliveryProtocol } from "../ci/do-lifecycle.mjs";
import { canonical, digest, readConfirmedUpload, assertNoSymlink } from "./local-upload-confirmation-evidence.mjs";
import { assertReleaseVerification } from "./release-verification-profile.mjs";
import { localReleaseGatePasses } from "./local-release-evidence.mjs";
import { verifyFixtureReleaseArchive } from "./fixture-stage-evidence.mjs";
import { BOT_PREVIEW_ARCHIVE, BOT_PREVIEW_MODE, verifyPreviewReleaseArchive } from "./remote-preview-stage.mjs";
import { readVerifiedInstalledFloor } from "./local-reader-floor-recovery.mjs";

/** Existing success/restoration rules, plus separately proven uploaded confirmations. */
export function createAcceptedReaderFloor({ common, sourceProtocol, readJson: suppliedReadJson, gitRead }) {
  const assert = (condition, message) => assertNode.ok(condition, message);
  const readJson = (path) => {
    assertNoSymlink(path);
    return suppliedReadJson(path);
  };
  const acceptedLeaf = (plan, remote, source, seen = new Set()) => {
    const provenance = parseReleaseProvenance(
      remote.codeProvenance?.tag ?? remote.versionTag,
      remote.codeProvenance?.message ?? remote.versionMessage,
    );
    assert(
      provenance?.source === "local" && provenance.sha === plan.baseSha,
      "Landing reader floor lacks a guarded local release",
    );
    const releaseDirectory = join(common, "local-releases", provenance.releaseId);
    const archive = (name) => readJson(join(releaseDirectory, name));
    const release = archive("release.json");
    if (release.status === "success" && release.evidenceMode === "bypass") {
      try {
        const verified = readVerifiedInstalledFloor({ common, gitRead, remote, source });
        assert(
          verified.context.installed.sha === plan.baseSha && verified.context.installed.tree === plan.baseTree,
          "Landing reader floor recovery source mismatch",
        );
        return {
          kind: verified.kind,
          successfulFloorSha256: verified.evidenceSha256,
          originalDeploymentId: verified.originalDeploymentId,
        };
      } catch (error) {
        throw new Error("Landing reader floor lacks verified installed authority for this exact bypass deployment", {
          cause: error,
        });
      }
    }
    if (release.status !== "success") {
      const confirmed = readConfirmedUpload({
        common,
        releaseId: provenance.releaseId,
        source,
        sourceProtocol,
        acceptedReaderFloor,
        gitRead,
        seen,
      });
      assert(
        confirmed.context.installed.sha === plan.baseSha && confirmed.context.installed.tree === plan.baseTree,
        "Confirmed reader floor source mismatch",
      );
      const expected = confirmed.context.expectedRemote;
      assert(
        canonical({ ...remote, deploymentId: expected.deploymentId }) === canonical(expected),
        "Confirmed reader floor exact version mismatch",
      );
      return {
        kind: "confirmed-upload",
        successfulFloorSha256: confirmed.evidenceSha256,
        originalDeploymentId: expected.deploymentId,
      };
    }
    const verification = archive("verification.json");
    const protocolPlan = archive("delivery-protocol-plan.json"),
      artifact = archive("do-lifecycle-artifact.json");
    const cloudflare = archive("cloudflare-release.json");
    let fixtureStage, previewStage;
    try {
      if (verification.profile === "deployment-smoke") {
        const proof = archive("local-source-evidence.json"),
          configText = gitRead(["show", `${plan.baseSha}:wrangler.jsonc`], false);
        assert(
          localReleaseGatePasses(proof, plan.baseSha) && proof.trees.merge === plan.baseTree,
          "Landing reader floor lacks exact local stage evidence",
        );
        if (proof.stage.mode === "local-fixture+remote-contract") {
          const payload = archive("fixture-stage-archive.json");
          verifyFixtureReleaseArchive(proof.stage, payload, (args) => gitRead(args, false));
          fixtureStage = { stage: proof.stage, payload };
        }
        if (proof.stage.mode === BOT_PREVIEW_MODE) {
          const payload = archive(BOT_PREVIEW_ARCHIVE);
          verifyPreviewReleaseArchive(proof.stage, payload, join(common, "local-release-evidence"), (args) =>
            gitRead(args, false),
          );
          previewStage = { stage: proof.stage, payload };
        }
        assertReleaseVerification(verification, {
          previousVersionId: protocolPlan.previousVersionId,
          expected: {
            accountId: remote.accountId,
            workerName: remote.workerName,
            migrationTag: remote.migrationTag,
            versionId: remote.codeProvenance?.referenceVersionId ?? remote.versionId,
            deploymentId: release.deployment_id,
            versionTag: release.version_tag,
            versionMessage: release.version_message,
          },
          source: {
            sha: plan.baseSha,
            tree: plan.baseTree,
            stageHead: proof.pr.headRefOid,
            stageScriptSha256: proof.stage.check.sha256,
            artifactSha256: artifact.artifactSha256,
            configSha256: digest(configText),
          },
          protocol: source.protocol,
        });
      } else {
        // Older strict-eight archives may predate source evidence. When present, its mode requires the attachment.
        const proof = existsSync(join(releaseDirectory, "local-source-evidence.json"))
          ? archive("local-source-evidence.json")
          : undefined;
        if (
          release.stageMode === BOT_PREVIEW_MODE ||
          proof?.stage?.mode === BOT_PREVIEW_MODE ||
          existsSync(join(releaseDirectory, BOT_PREVIEW_ARCHIVE))
        ) {
          assert(
            localReleaseGatePasses(proof, plan.baseSha) &&
              proof.trees.merge === plan.baseTree &&
              proof.stage.mode === BOT_PREVIEW_MODE,
            "Landing reader floor lacks exact remote preview stage evidence",
          );
          const payload = archive(BOT_PREVIEW_ARCHIVE);
          verifyPreviewReleaseArchive(proof.stage, payload, join(common, "local-release-evidence"), (args) =>
            gitRead(args, false),
          );
          previewStage = { stage: proof.stage, payload };
        }
        assertReleaseVerification(verification);
      }
    } catch (error) {
      throw new Error("Landing reader floor verification is incomplete", { cause: error });
    }
    const expectedVersion = remote.codeProvenance?.referenceVersionId ?? remote.versionId;
    const transition = planDeliveryProtocol(protocolPlan.previous, protocolPlan.candidate);
    assert(
      release.status === "success" &&
        release.mode === "local" &&
        release.evidenceMode !== "bypass" &&
        release.sha === plan.baseSha &&
        release.tree === plan.baseTree &&
        release.releaseId === provenance.releaseId &&
        release.version_id === expectedVersion &&
        release.version_tag === `gh-${plan.baseSha}` &&
        release.version_message === (remote.codeProvenance?.message ?? remote.versionMessage) &&
        release.prNumber === provenance.prNumber &&
        cloudflare.version_id === release.version_id &&
        cloudflare.version_tag === release.version_tag &&
        cloudflare.version_message === release.version_message &&
        cloudflare.deployment_id === release.deployment_id &&
        protocolPlan.schemaVersion === 1 &&
        protocolPlan.candidateSha === plan.baseSha &&
        protocolPlan.candidateTree === plan.baseTree &&
        canonical(transition.candidate) === canonical(source.protocol) &&
        protocolPlan.rollbackAllowed === transition.rollbackAllowed &&
        canonical(protocolPlan.source) === canonical(source) &&
        artifact.candidateSha === plan.baseSha &&
        artifact.candidateTree === plan.baseTree &&
        canonical(artifact.deliveryProtocol) === canonical(source.protocol) &&
        release.deliveryProtocol?.planSha256 === digest(canonical(protocolPlan)) &&
        release.deliveryProtocol?.artifactSha256 === artifact.artifactSha256 &&
        canonical(release.deliveryProtocol?.protocol) === canonical(source.protocol),
      "Landing reader floor lacks exact successful release, protocol, artifact or strict acceptance evidence",
    );
    const successfulFloorSha256 = digest(
      canonical({
        release,
        verification,
        protocolPlan,
        artifact,
        cloudflare,
        ...(fixtureStage ? { fixtureStage } : {}),
        ...(previewStage ? { previewStage } : {}),
      }),
    );
    return { kind: "successful-release", successfulFloorSha256, originalDeploymentId: release.deployment_id };
  };
  const acceptedReaderFloor = (plan, remote, source, seen = new Set()) => {
    assert(
      !seen.has(remote.deploymentId) && seen.size < 16,
      "Landing reader floor restoration chain is cyclic or too long",
    );
    const visited = new Set([...seen, remote.deploymentId]);
    const {
      kind: floorKind,
      successfulFloorSha256,
      originalDeploymentId,
    } = acceptedLeaf(plan, remote, source, visited);
    if (remote.codeProvenance?.source === "secret-successor" || originalDeploymentId === remote.deploymentId)
      return successfulFloorSha256;

    // A rollback creates a new deployment of the accepted version. Admit that deployment only
    // through the complete, successfully confirmed restoration archive, not version equality.
    const indexPath = join(common, "local-release-restorations", `${remote.deploymentId}.json`);
    assert(existsSync(indexPath), "Landing reader floor deployment has no verified rollback archive");
    const index = readJson(indexPath);
    // 恢复成功版本的目录（手工/受控回滚到未失败的上一个成功版本）走较轻但等价的核验：
    // 该版本没有失败归档，因此不能要求 failure/recovery 证据，只核验「当前部署就是该成功版本的
    // 精确恢复」+ 自洽哈希 + 同一 floor 证明。由 recover-rollback 在完整只读核验后写入。
    if (index.kind === "success-release-restore") {
      const restoredProvenance = parseReleaseProvenance(remote.versionTag, remote.versionMessage);
      assert(
        index.schemaVersion === 1 &&
          restoredProvenance?.source === "local" &&
          index.releaseId === restoredProvenance.releaseId &&
          index.successfulFloorSha256 === successfulFloorSha256 &&
          index.restoredSha256 === digest(canonical(remote)) &&
          /^[a-f0-9]{64}$/.test(index.proofSha256 || "") &&
          index.deploymentSha256 === digest(canonical(activeDeployment(index.deployment))) &&
          index.healthSha256 === digest(canonical(index.health)) &&
          index.health.status === "ok" &&
          index.health.versionId === remote.versionId &&
          index.health.versionTag === remote.versionTag &&
          index.deployment.id === remote.deploymentId &&
          activeDeployment(index.deployment).versions[0].version_id === remote.versionId,
        "Landing reader floor success-restore archive does not prove this exact restored deployment",
      );
      return digest(canonical({ index, successfulFloorSha256, remote }));
    }
    assert(
      index.schemaVersion === 1 &&
        /^[a-f0-9-]{36}$/.test(index.releaseId || "") &&
        /^[a-f0-9]{64}$/.test(index.proofSha256 || ""),
      "Landing reader floor rollback index is invalid",
    );
    const rollbackArchive = (name) => readJson(join(common, "local-releases", index.releaseId, name));
    const restoration = rollbackArchive("rollback-protocol.json");
    const failed = rollbackArchive("release.json");
    const failedPlan = rollbackArchive("do-lifecycle-plan.json");
    const failedProtocol = rollbackArchive("delivery-protocol-plan.json");
    const recovery = rollbackArchive("do-lifecycle-recovery.json");
    const previous = rollbackArchive("do-lifecycle-before.json").remote;
    const deployment = activeDeployment(rollbackArchive("rollback-deployment.json"));
    const health = rollbackArchive("rollback-health.json");
    const { rollback, ...recordedRecovery } = failed.recovery ?? {};
    const failedIdentity = parseReleaseProvenance(recovery.current?.versionTag, recovery.current?.versionMessage);
    assert(
      restoration.schemaVersion === 1 &&
        restoration.releaseId === index.releaseId &&
        index.proofSha256 === digest(canonical(restoration)) &&
        canonical(restoration.restored) === canonical(remote) &&
        restoration.successfulFloorSha256 === successfulFloorSha256 &&
        (floorKind === "confirmed-upload"
          ? restoration.floorKind === floorKind
          : restoration.floorKind === undefined || restoration.floorKind === floorKind) &&
        restoration.floorSha === plan.baseSha &&
        restoration.floorTree === plan.baseTree &&
        canonical(restoration.protocol) === canonical(source.protocol) &&
        failed.status === "failure" &&
        failed.mode === "local" &&
        failed.evidenceMode !== "bypass" &&
        failed.uploadAttempted === true &&
        failed.releaseId === index.releaseId &&
        rollback === "confirmed" &&
        canonical(recordedRecovery) === canonical(recovery) &&
        recovery.action === "rollback" &&
        recovery.mode === "ordinary" &&
        recovery.rollbackAllowed === true &&
        recovery.current?.accountId === remote.accountId &&
        recovery.current?.workerName === remote.workerName &&
        failedIdentity?.source === "local" &&
        failedIdentity.sha === failed.sha &&
        failedIdentity.releaseId === failed.releaseId &&
        failedIdentity.prNumber === failed.prNumber &&
        failedPlan.mode === "ordinary" &&
        failedPlan.rollbackAllowed === true &&
        /^[a-f0-9]{64}$/.test(failedPlan.lifecycleFingerprint || "") &&
        failedPlan.baseLifecycleFingerprint === failedPlan.lifecycleFingerprint &&
        failedPlan.accountId === remote.accountId &&
        failedPlan.workerName === remote.workerName &&
        failedPlan.candidateSha === failed.sha &&
        failedPlan.candidateTree === failed.tree &&
        failedPlan.baseSha === plan.baseSha &&
        failedPlan.baseTree === plan.baseTree &&
        failedPlan.previousVersionId === previous.versionId &&
        failedPlan.previousDeploymentId === previous.deploymentId &&
        failedPlan.previousVersionTag === previous.versionTag &&
        previous.versionId === remote.versionId &&
        previous.versionTag === remote.versionTag &&
        previous.versionMessage === remote.versionMessage &&
        previous.migrationTag === remote.migrationTag &&
        failedPlan.previousMigrationTag === remote.migrationTag &&
        failedPlan.candidateMigrationTag === remote.migrationTag &&
        recovery.current?.migrationTag === remote.migrationTag &&
        recovery.previousVersionId === remote.versionId &&
        recovery.previousMigrationTag === remote.migrationTag &&
        recovery.candidateMigrationTag === remote.migrationTag &&
        restoration.lifecyclePlanSha256 === digest(canonical(failedPlan)) &&
        restoration.protocolPlanSha256 === digest(canonical(failedProtocol)) &&
        restoration.recoverySha256 === digest(canonical(recovery)) &&
        failedProtocol.schemaVersion === 1 &&
        failedProtocol.candidateSha === failed.sha &&
        failedProtocol.candidateTree === failed.tree &&
        failedProtocol.previousVersionId === previous.versionId &&
        failedProtocol.previousDeploymentId === previous.deploymentId &&
        failedProtocol.previousVersionTag === previous.versionTag &&
        canonical(failedProtocol.previousSource) === canonical(source) &&
        canonical(failedProtocol.source) === canonical(sourceProtocol(failed.sha)) &&
        canonical(failedProtocol.candidate) === canonical(failedProtocol.source.protocol) &&
        canonical(planDeliveryProtocol(failedProtocol.previous, failedProtocol.candidate)) ===
          canonical(failedPlan.deliveryProtocol) &&
        canonical(failedProtocol.previous) === canonical(source.protocol) &&
        failedProtocol.floorEvidenceSha256 === acceptedReaderFloor(plan, previous, source, visited) &&
        deployment.id === remote.deploymentId &&
        deployment.versions[0].version_id === remote.versionId &&
        health.status === "ok" &&
        health.versionId === remote.versionId &&
        health.versionTag === remote.versionTag &&
        canonical(health.landingDeliveryProtocol) === canonical(source.protocol) &&
        restoration.deploymentSha256 === digest(canonical(deployment)) &&
        restoration.healthSha256 === digest(canonical(health)),
      "Landing reader floor rollback archive does not prove this exact restored deployment",
    );
    return digest(
      canonical({
        successfulFloorSha256,
        restoration,
        index,
        failed,
        failedPlan,
        failedProtocol,
        recovery,
        previous,
        deployment,
        health,
      }),
    );
  };
  return Object.assign(acceptedReaderFloor, { leaf: acceptedLeaf });
}
