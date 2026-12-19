// recover-rollback.mjs —— 人工恢复回滚的只读核验与证据归档入口。
//
// 适用边界（runbook §101-113）：一次发布已上传成功、在 capture 注册或上传后校验失败，
// 失败归档确认 rollbackAllowed 且同 DO 边界，操作人已把线上恢复为归档记录的 previous 版本。
// 本入口不新版本、不改流量、不上传、不改 D1、不撤销 capture；它只做两件事：
//   1. 以门禁同一套 reader 精确重算 floor 证据，拒绝任何与归档或线上不一致的状态；
//   2. 全部核验通过后，向失败归档补写 rollback 三件套与恢复索引，使后续发布承认该 reader floor。
// 这与 local-deploy 的 confirmRollback 写出的形状逐字段一致；差别只在触发方式（人工恢复 vs 自动回滚）。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { activeDeployment, healthyRelease } from "../ci/release-record.mjs";
import {
  deliveryProtocolSource,
  parseReleaseProvenance,
  inspectRemoteState,
  verifyDeliveryProtocolHealth,
} from "../ci/do-lifecycle.mjs";
import { createAcceptedReaderFloor } from "./local-reader-floor.mjs";
import { readLocalReleaseEvidence } from "./local-release-evidence.mjs";
import { canonical, digest, durableJson, readJson } from "./local-upload-confirmation-evidence.mjs";

export const WORKER = "keitaro-benchmark-cf";
export const REPO = "isuyee88/keitaro-benchmark-cf";
const HASH = /^[a-f0-9]{64}$/;

const fail = (message) => {
  throw new Error(message);
};

/** 失败发布归档必须证明：上传已尝试、回滚被允许、候选与线上同边界。 */
export function assertRecoveryPreconditions({ release, plan, protocol, before, remote, recovery }) {
  const previous = before?.remote;
  if (!previous) fail("失败归档缺少上传前线上快照");
  if (release.evidenceMode === "bypass")
    fail("bypass 发布没有 strict reader floor，不能通过 recover-rollback 记录恢复");
  if (!(release.status === "failure" && release.mode === "local" && release.uploadAttempted === true))
    fail("候选发布不是已尝试上传的失败发布");
  if (!(plan.schemaVersion === 1 && plan.mode === "ordinary" && plan.rollbackAllowed === true))
    fail("失败发布的 DO 生命周期计划不允许回滚");
  if (!(plan.candidateSha === release.sha && plan.candidateTree === release.tree))
    fail("生命周期计划与失败发布身份不一致");
  if (!(plan.accountId === remote.accountId && plan.workerName === remote.workerName))
    fail("恢复目标账户或 Worker 与失败归档不一致");
  if (!(plan.candidateMigrationTag === remote.migrationTag && plan.previousMigrationTag === remote.migrationTag))
    fail("候选或前序迁移标签与线上不一致：跨 DO 边界，拒绝记录恢复");
  // 回滚会为同一版本创建新的 deployment id；门禁正是通过恢复索引承认新 deployment，
  // 因此比较版本身份（version/tag/message/migration），不比较 deployment id。
  if (!(
    remote.versionId === previous.versionId &&
    remote.versionTag === previous.versionTag &&
    remote.versionMessage === previous.versionMessage &&
    remote.migrationTag === previous.migrationTag
  ))
    fail("线上部署不是失败归档记录的 exact 回滚版本");
  if (!(
    protocol.schemaVersion === 1 &&
    protocol.candidateSha === release.sha &&
    protocol.candidateTree === release.tree &&
    protocol.previousVersionId === previous.versionId &&
    protocol.previousDeploymentId === previous.deploymentId &&
    protocol.previousVersionTag === previous.versionTag &&
    HASH.test(protocol.floorEvidenceSha256 ?? "")
  ))
    fail("交付协议计划与失败归档或回滚目标不一致");
  // 失败候选身份必须由归档记录的自身 release message 证明（线上已换成 previous，不能再从 active 反推）。
  const candidate = recovery.current ?? release.recovery?.current ?? {};
  const failedIdentity = parseReleaseProvenance(candidate.versionTag, candidate.versionMessage);
  if (!(
    failedIdentity?.source === "local" &&
    failedIdentity.sha === release.sha &&
    failedIdentity.releaseId === release.releaseId &&
    failedIdentity.prNumber === release.prNumber
  ))
    fail("失败候选版本来源与归档不一致");
  if (!(
    recovery.mode === "ordinary" &&
    recovery.rollbackAllowed === true &&
    recovery.current?.accountId === remote.accountId &&
    recovery.current?.workerName === remote.workerName &&
    recovery.current?.migrationTag === remote.migrationTag &&
    recovery.previousVersionId === remote.versionId &&
    recovery.previousMigrationTag === remote.migrationTag &&
    recovery.candidateMigrationTag === remote.migrationTag
  ))
    fail("恢复决定记录与失败归档或线上不一致");
  // 幂等与覆盖安全由恢复索引与自洽判定负责：一致则跳过，自相矛盾则修复，另一套自洽证据则拒绝。
  return { previous };
}

/** 恢复「成功版本」的索引（该版本没有失败归档，因此不能套用失败恢复的形状）。
 *  门禁在 local-reader-floor 用同一 kind 做等价核验：restored 精确等于当前 active 部署。 */
export function buildSuccessRestoreIndex({ releaseId, remote, successfulFloorSha256, deployment, health }) {
  const active = activeDeployment(deployment);
  const core = {
    schemaVersion: 1,
    kind: "success-release-restore",
    releaseId,
    successfulFloorSha256,
    restoredSha256: digest(canonical(remote)),
    deployment,
    health,
    deploymentSha256: digest(canonical(active)),
    healthSha256: digest(canonical(health)),
  };
  return { ...core, proofSha256: digest(canonical(core)) };
}

/** 与 local-deploy confirmRollback 写出的 restoration 形状逐字段一致。 */
export function buildRestoration({
  releaseId,
  plan,
  protocol,
  recovery,
  remote,
  successfulFloorSha256,
  floorKind,
  deployment,
  healthEvidence,
}) {
  if (!HASH.test(successfulFloorSha256 ?? "")) fail("恢复 floor 哈希无效");
  return {
    schemaVersion: 1,
    releaseId,
    restored: remote,
    floorSha: plan.baseSha,
    floorTree: plan.baseTree,
    successfulFloorSha256,
    ...(floorKind === "confirmed-upload" ? { floorKind } : {}),
    protocol: protocol.previous,
    lifecyclePlanSha256: digest(canonical(plan)),
    protocolPlanSha256: digest(canonical(protocol)),
    recoverySha256: digest(canonical(recovery)),
    deploymentSha256: digest(canonical(deployment)),
    healthSha256: digest(canonical(healthEvidence)),
  };
}

export function buildRestorationIndex(releaseId, restoration) {
  return { schemaVersion: 1, releaseId, proofSha256: digest(canonical(restoration)) };
}

/** 门禁对 rollback-deployment.json 取的是 activeDeployment 视图的哈希，不是原始 wrangler payload。 */
export function deploymentHash(payload) {
  return digest(canonical(activeDeployment(payload)));
}

/** 已有证据若与自身落盘文件哈希不符，属可修的自相矛盾，而不是"另一套有效证据"。 */
export function existingEvidenceIsSelfConsistent({ restoration, deploymentPayload, healthEvidence }) {
  return (
    !!restoration &&
    restoration.deploymentSha256 === deploymentHash(deploymentPayload ?? {}) &&
    restoration.healthSha256 === digest(canonical(healthEvidence ?? {}))
  );
}

/** 恢复决定：只改动作标签，其余字节保持不变，保证 reader 的 recorded === decision 断言成立。 */
export function markRecovered(recovery) {
  const decision = { ...recovery, action: "rollback" };
  delete decision.reason;
  return { decision, releaseRecovery: { ...decision, rollback: "confirmed" } };
}

const replaceJson = (path, value) => {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n");
  renameSync(temp, path);
};

export async function recoverRollback({
  releaseId,
  env = process.env,
  cwd = process.cwd(),
  fetchImpl = fetch,
  log = console.log,
  invoke = spawnSync,
  releaseEvidence = readLocalReleaseEvidence,
  readerFactory = createAcceptedReaderFloor,
  inspectRemote = inspectRemoteState,
} = {}) {
  if (!/^[a-f0-9-]{36}$/.test(releaseId ?? ""))
    fail("需要明确的失败发布 UUID：人工恢复后线上已不是候选版本，不能从 active 版本反推");
  const git = (args, trim = true) => {
    const r = invoke("git", args, { cwd, encoding: "utf8", windowsHide: true, shell: false });
    if (r.error || r.status !== 0) fail(`git 失败：${args.join(" ")}：${String(r.stderr).slice(-200)}`);
    return trim ? String(r.stdout).trim() : String(r.stdout);
  };
  const wrangler = (args) => {
    const r = invoke(
      process.execPath,
      [join(cwd, "node_modules/wrangler/bin/wrangler.js"), ...args, "--config", join(cwd, "wrangler.jsonc")],
      { cwd, encoding: "utf8", windowsHide: true, shell: false, timeout: 180000 },
    );
    if (r.error || r.status !== 0) fail(`wrangler 失败：${args.join(" ")}：${String(r.stderr).slice(-300)}`);
    try {
      return JSON.parse(String(r.stdout));
    } catch {
      fail("wrangler 输出不是 JSON");
    }
  };
  const token = env.CLOUDFLARE_API_TOKEN,
    accountId = env.CLOUDFLARE_ACCOUNT_ID || env.CF_ACCOUNT_ID;
  if (!token) fail("缺少 CLOUDFLARE_API_TOKEN");
  const common = resolve(cwd, git(["rev-parse", "--git-common-dir"]));
  /** 读取指定提交的 Landing 交付协议（与门禁同一来源）。 */
  const protocolAt = (sha) => {
    const sourceAt = (path) => git(["show", `${sha}:${path}`], false);
    const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", sourceAt("wrangler.jsonc"));
    if (parsed.error || !parsed.config) fail("Landing 协议 Git 配置不可读");
    return deliveryProtocolSource(
      sourceAt("shared/landing-delivery-release.ts"),
      sourceAt("src/routes/health.ts"),
      parsed.config,
    );
  };

  // 1) 干净 checkout + 已合并 PR + 该 HEAD 的真实收据
  if (git(["status", "--porcelain", "--untracked-files=normal"]) !== "")
    fail("工作树不干净：恢复证据必须在干净 checkout 上记录");
  const head = git(["rev-parse", "HEAD"]);
  releaseEvidence(REPO, head);

  // 2) common-dir 排他锁（不抢占残留锁）
  const lock = join(common, "local-release.lock");
  mkdirSync(lock);
  try {
    writeFileSync(
      join(lock, "owner.json"),
      JSON.stringify({ kind: "tracker-recover-rollback", pid: process.pid, head }),
      {
        flag: "wx",
        encoding: "utf8",
      },
    );

    // 3) 线上真实状态；失败发布由操作人显式指定，工具只校验线上等于该归档记录的 previous。
    const remote = await inspectRemote({ run: wrangler, accountId, token, fetchImpl });
    const file = (name) => join(common, "local-releases", releaseId, name);
    const release = readJson(file("release.json"));
    const plan = readJson(file("do-lifecycle-plan.json"));
    const protocol = readJson(file("delivery-protocol-plan.json"));
    const before = readJson(file("do-lifecycle-before.json"));

    // 分支：恢复「未失败的成功版本」（受控/手工回滚）。该版本没有 recovery 记录，不能套用失败恢复形状。
    if (release.status === "success") {
      // 该版本的 floor 是「它自己作为候选」时的叶子：用合成 plan（base=candidate=release 自身）
      // 与 release.sha 处的协议复算，与后续发布时的 reader 口径完全一致。
      const source = protocolAt(release.sha);
      const leafPlan = {
        ...plan,
        baseSha: release.sha,
        baseTree: release.tree,
        candidateSha: release.sha,
        candidateTree: release.tree,
        baseLifecycleFingerprint: plan.lifecycleFingerprint,
        previousMigrationTag: plan.candidateMigrationTag,
      };
      if (!(
        release.version_id === remote.versionId &&
        release.version_tag === remote.versionTag &&
        release.version_message === remote.versionMessage &&
        release.sha === plan.candidateSha &&
        release.tree === plan.candidateTree &&
        activeDeployment(wrangler(["deployments", "status", "--name", WORKER, "--json"])).id === remote.deploymentId
      ))
        fail("线上部署不是该成功版本的精确恢复");
      const response = await fetchImpl("https://p.isuyee.com/api/health", {
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      });
      if (response.status !== 200) fail("边缘健康不可用");
      const health = await response.json();
      if (!healthyRelease(health) || health.cloudflareVersion?.id !== remote.versionId)
        fail("边缘健康未证明恢复后的 exact 版本");
      verifyDeliveryProtocolHealth(health, remote.versionId, remote.versionTag, source.protocol);
      const reader = readerFactory({ common, sourceProtocol: () => source, readJson, gitRead: git });
      const leaf = reader.leaf(leafPlan, remote, source);
      if (!leaf) fail("reader floor 缺少叶子证据");
      if (leaf.kind === "verified-installed-floor")
        fail("installed reader floor cannot authorize a restored deployment");
      const deployment = wrangler(["deployments", "status", "--name", WORKER, "--json"]);
      const index = buildSuccessRestoreIndex({
        releaseId,
        remote,
        successfulFloorSha256: leaf.successfulFloorSha256,
        deployment,
        health: {
          status: "ok",
          versionId: remote.versionId,
          versionTag: remote.versionTag,
          landingDeliveryProtocol: source.protocol,
        },
      });
      const restorations = join(common, "local-release-restorations");
      mkdirSync(restorations, { recursive: true });
      const indexPath = join(restorations, `${remote.deploymentId}.json`);
      if (existsSync(indexPath)) {
        if (canonical(readJson(indexPath)) === canonical(index)) {
          log(`[recover-rollback] 已存在一致的成功版本恢复证据；deployment=${remote.deploymentId}`);
          return { kind: "already-recorded", indexPath };
        }
        fail("该部署已有不同的恢复证据，拒绝覆盖");
      }
      durableJson(indexPath, index);
      log(
        `[recover-rollback] 已记录成功版本恢复；release=${releaseId}；version=${remote.versionId}；deployment=${remote.deploymentId}`,
      );
      return { kind: "success-release-restore", indexPath };
    }

    const recovery = readJson(file("do-lifecycle-recovery.json"));
    const { previous } = assertRecoveryPreconditions({ release, plan, protocol, before, remote, recovery });

    // 4) 用门禁同一套 reader 精确重算 floor 与 leaf
    const source = protocolAt(plan.baseSha);
    const acceptedReaderFloor = readerFactory({
      common,
      sourceProtocol: () => source,
      readJson,
      gitRead: git,
    });
    const floor = acceptedReaderFloor(plan, previous, source);
    if (floor !== protocol.floorEvidenceSha256) fail("重算的 reader floor 与失败归档记录不一致");
    const leaf = acceptedReaderFloor.leaf(plan, previous, source);
    if (!leaf) fail("reader floor 缺少叶子证据");
    if (leaf.kind === "verified-installed-floor") fail("installed reader floor cannot authorize a restored deployment");

    // 5) 边缘健康必须证明就是恢复后的 exact 版本与协议
    const response = await fetchImpl("https://p.isuyee.com/api/health", {
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (response.status !== 200) fail("边缘健康不可用");
    const health = await response.json();
    if (!healthyRelease(health) || health.cloudflareVersion?.id !== remote.versionId)
      fail("边缘健康未证明恢复后的 exact 版本");
    verifyDeliveryProtocolHealth(health, remote.versionId, remote.versionTag, protocol.previous);
    if (canonical(health.landingDeliveryProtocol) !== canonical(source.protocol)) fail("边缘协议与源协议不一致");

    // 6) 部署快照必须就是当前 active deployment
    const deployment = wrangler(["deployments", "status", "--name", WORKER, "--json"]);
    if (activeDeployment(deployment).id !== remote.deploymentId) fail("部署快照与线上 active deployment 不一致");

    // 7) 组装并排他落盘
    const healthEvidence = {
      status: "ok",
      versionId: remote.versionId,
      versionTag: remote.versionTag,
      landingDeliveryProtocol: protocol.previous,
    };
    const restoration = buildRestoration({
      releaseId,
      plan,
      protocol,
      recovery,
      remote,
      successfulFloorSha256: leaf.successfulFloorSha256,
      floorKind: leaf.kind,
      deployment: activeDeployment(deployment),
      healthEvidence,
    });
    const index = buildRestorationIndex(releaseId, restoration);
    const restorations = join(common, "local-release-restorations");
    mkdirSync(restorations, { recursive: true });
    const indexPath = join(restorations, `${remote.deploymentId}.json`);
    let repairing = false;
    if (existsSync(indexPath)) {
      if (canonical(readJson(indexPath)) === canonical(index)) {
        log(`[recover-rollback] 已存在一致证据；deployment=${remote.deploymentId}`);
        return { kind: "already-recorded", indexPath, restoration };
      }
      // 只允许修复"自身哈希与落盘文件不符"的记录；另一套自洽证据一律拒绝。
      const existing = readJson(file("rollback-protocol.json"));
      if (existingEvidenceIsSelfConsistent({ restoration: existing, deploymentPayload: deployment, healthEvidence }))
        fail("该部署已有不同的自洽恢复证据，拒绝覆盖");
      repairing = true;
      log("[recover-rollback] 现有证据与自身落盘文件不一致（自相矛盾），按修复模式重写");
    }
    const { decision, releaseRecovery } = markRecovered(recovery);
    // 首次写入用排他 fsync（link 语义，绝不覆盖）；修复模式改用原子替换，因为目标是已存在的坏记录。
    const writeArtifact = repairing ? replaceJson : durableJson;
    writeArtifact(file("rollback-deployment.json"), deployment);
    writeArtifact(file("rollback-health.json"), healthEvidence);
    writeArtifact(file("rollback-protocol.json"), restoration);
    // 决定与发布记录最后写：失败中止时不留下半套索引。
    replaceJson(file("do-lifecycle-recovery.json"), decision);
    replaceJson(file("release.json"), { ...release, recovery: releaseRecovery });
    replaceJson(indexPath, index);
    log(
      `[recover-rollback] ${repairing ? "已修复" : "已记录"}确认回滚；release=${releaseId}；version=${remote.versionId}；deployment=${remote.deploymentId}`,
    );
    return { kind: repairing ? "repaired" : "recorded", indexPath, restoration };
  } finally {
    try {
      unlinkSync(join(lock, "owner.json"));
      rmdirSync(lock);
    } catch {
      /* 锁已由异常路径清理 */
    }
  }
}

if (process.argv[1] && process.argv[1].endsWith("recover-rollback.mjs")) {
  const args = process.argv.slice(2);
  if (!args.includes("--yes")) {
    console.error("[recover-rollback] 需要 --yes 明确确认；该入口只记录已核实的人工恢复，不上传、不改流量。");
    process.exit(3);
  }
  try {
    await recoverRollback({ releaseId: args.find((a) => !a.startsWith("--")) });
  } catch (error) {
    console.error("[recover-rollback] " + error.message);
    process.exit(2);
  }
}
