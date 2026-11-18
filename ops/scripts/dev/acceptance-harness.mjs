// acceptance-harness.mjs —— #314 本地远程验收 harness（业务检查点 + 只读续验）。
//
// 问题：一次本地远程验收在业务效果已产生后，最终只读读回发生传输失败；失败报告没有
// 绑定 精确 HEAD/tree/脚本/绑定/产物哈希，无法作为已认证 stage 复用，整个业务跑必须重做。
//
// 本模块只做「纯函数 + 本地文件」，不接 GitHub/Cloudflare：
//   buildCheckpoint     仅在业务断言成功后生成；绑定 HEAD/tree、脚本/资源/产物哈希、runId、
//                       实体/点击 ID、phase、已完成断言；拒绝任何凭据/签名 URL（不落敏感数据）。
//   canResume           身份（HEAD/tree/脚本/资源/产物）变化或证据畸形/不完整 → 拒绝续验。
//   planResume          失败后只允许「只读续验」：不再执行变更（save/click/postback），
//                       未变更的已完成检查不重复。
//   writeFailedReport   失败报告不可变；不允许把失败报告覆盖成成功收据。
//
// 该模块不改变发布门禁；发布仍走 ops/run.mjs 的唯一入口。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PHASES = ["business-effects", "read-only-verify", "complete"];
const SECRET_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9]{20,}/, // GitHub tokens
  /\bBearer\s+\S+/i,
  /[?&](?:token|key|sig|signature|secret)=/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, // JWT
];
const HASH = /^[a-f0-9]{64}$/i;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function assertNoSecrets(value, path = "checkpoint") {
  if (typeof value === "string") {
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(value)) throw new Error(`${path} contains a credential or signed URL`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSecrets(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) assertNoSecrets(item, `${path}.${key}`);
  }
}

function assertHash(value, label) {
  if (typeof value !== "string" || !HASH.test(value)) throw new Error(`${label} must be a sha256 hex digest`);
}

/** 身份指纹：只覆盖「源码/脚本/绑定/产物」——任一项变化都使续验失效。 */
export function identityFingerprint(identity) {
  const { head, tree, scriptHash, resourceHashes, artifactHash } = identity ?? {};
  if (typeof head !== "string" || !/^[a-f0-9]{40}$/i.test(head)) throw new Error("head must be a git sha");
  if (typeof tree !== "string" || !/^[a-f0-9]{40}$/i.test(tree)) throw new Error("tree must be a git sha");
  assertHash(scriptHash, "scriptHash");
  assertHash(artifactHash, "artifactHash");
  if (!resourceHashes || typeof resourceHashes !== "object") throw new Error("resourceHashes required");
  for (const [name, hash] of Object.entries(resourceHashes)) assertHash(hash, `resourceHashes.${name}`);
  return sha256(JSON.stringify({ head, tree, scriptHash, resourceHashes: sorted(resourceHashes), artifactHash }));
}

function sorted(record) {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * 仅在业务断言成功后调用。返回可落盘的 checkpoint（不含任何凭据）。
 * @param {{ identity: object, runId: string, phase: string, entityIds: string[], clickIds: string[],
 *           completedAssertions: string[] }} input
 */
export function buildCheckpoint(input) {
  const { identity, runId, phase, entityIds = [], clickIds = [], completedAssertions = [] } = input ?? {};
  if (!runId || typeof runId !== "string") throw new Error("runId required");
  if (!PHASES.includes(phase)) throw new Error(`phase must be one of ${PHASES.join(",")}`);
  if (!Array.isArray(completedAssertions) || completedAssertions.length === 0)
    throw new Error("completedAssertions must list the assertions that actually passed");
  const fingerprint = identityFingerprint(identity);
  const checkpoint = {
    version: 1,
    fingerprint,
    identity: { ...identity, resourceHashes: sorted(identity.resourceHashes) },
    runId,
    phase,
    entityIds: [...entityIds],
    clickIds: [...clickIds],
    completedAssertions: [...completedAssertions],
    createdAt: new Date().toISOString(),
  };
  assertNoSecrets(checkpoint);
  return checkpoint;
}

/** 续验判定：身份一致且证据完整才允许；否则 fail-closed。 */
export function canResume(checkpoint, identity) {
  try {
    if (!checkpoint || typeof checkpoint !== "object") return { ok: false, reason: "missing checkpoint" };
    if (checkpoint.version !== 1) return { ok: false, reason: "unsupported checkpoint version" };
    if (!PHASES.includes(checkpoint.phase) || checkpoint.phase === "complete")
      return { ok: false, reason: "checkpoint already complete or invalid phase" };
    if (!Array.isArray(checkpoint.completedAssertions) || checkpoint.completedAssertions.length === 0)
      return { ok: false, reason: "incomplete checkpoint evidence" };
    if (identityFingerprint(identity) !== checkpoint.fingerprint)
      return { ok: false, reason: "source/script/binding/artifact changed" };
    return { ok: true, reason: "same verified source" };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
}

/**
 * 失败后只允许只读续验：不重放变更（save/click/postback），跳过已完成的断言。
 * 若 checkpoint 不存在（首次跑），返回 null 表示需要完整业务跑。
 */
export function planResume(checkpoint, identity) {
  const verdict = canResume(checkpoint, identity);
  if (!verdict.ok) return { ok: false, reason: verdict.reason };
  return {
    ok: true,
    mutations: false, // 绝不重放业务变更
    retryReadsOnly: true,
    resumeFrom: checkpoint.phase,
    skipAssertions: [...checkpoint.completedAssertions],
    entityIds: [...checkpoint.entityIds],
    runId: checkpoint.runId,
  };
}

/** 失败报告不可变：已存在的失败报告不能被覆盖成成功。 */
export function writeFailedReport(dir, report) {
  if (!report || typeof report !== "object") throw new Error("report required");
  assertNoSecrets(report);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "acceptance-failed.json");
  if (existsSync(path)) {
    const previous = JSON.parse(readFileSync(path, "utf8"));
    if (previous?.status === "failed" && report.status !== "failed")
      throw new Error("failed acceptance report is immutable");
    return { path, written: false, existing: previous };
  }
  const stored = { status: "failed", ...report, at: new Date().toISOString() };
  writeFileSync(path, JSON.stringify(stored, null, 2));
  return { path, written: true, stored };
}

export function writeCheckpoint(dir, checkpoint) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "business-effects.json");
  writeFileSync(path, JSON.stringify(checkpoint, null, 2));
  return path;
}

export function readCheckpoint(dir) {
  const path = join(dir, "business-effects.json");
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}
