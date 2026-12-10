#!/usr/bin/env node
// ops/scripts/dev/release-evidence-archive.mjs —— 发布证据的可复现归档 / 远端同步 / 回读接口（issue #1196）。
//
// 背景：发布证据（release.json + cloudflare-release.json 等）只落在本机
// `<git-common-dir>/local-releases/<releaseId>/`，CI 无法读取。本模块把该证据树
// 打包成**确定性**归档（每次归档同一输入 -> 同一 treeSha256），并提供：
//
//   archive <releaseId|latest>   —— 把 local-releases/<id> 复制到
//                                   local-release-archives/<id>，附 MANIFEST.json（逐文件 sha256 + treeSha256）。
//   list                         —— 列出已归档的 release。
//   read <releaseId>             —— 回读并逐文件校验归档（供 CI exact-receipt 核验）。
//   sync <releaseId> [--r2-bucket <name>] [--r2-prefix <prefix>]  —— 尽力把归档同步到 Cloudflare R2。
//
// 纪律：只新增「归档/同步到远端」的增量，不改动 local-releases 本体读写，不动部署门禁判定本身。

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  fsyncSync,
  openSync,
} from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Git exports GIT_DIR/GIT_WORK_TREE into hook/harness processes; resolve common-dir against cwd only. */
const cwdScopedGitEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));

/** Production common dir = `git rev-parse --git-common-dir` (contains local-releases/). */
export function gitCommonDir(cwd = process.cwd()) {
  const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd,
    env: cwdScopedGitEnv(),
    encoding: "utf8",
    shell: false,
    windowsHide: true,
  }).trim();
  return resolve(cwd, common);
}

/** Source evidence tree root (unchanged semantics of the existing writer). */
export const sourceRoot = (common, releaseId) => join(common, "local-releases", releaseId);
/** Deterministic archive tree root for a given release. */
export const archiveRoot = (common, releaseId) => join(common, "local-release-archives", releaseId);

/** Recursively list regular files under root, relative paths sorted (deterministic). */
function listFiles(rootDir, base = rootDir, out = []) {
  for (const entry of readdirSync(base, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const abs = join(base, entry.name);
    if (entry.isDirectory()) listFiles(rootDir, abs, out);
    else if (entry.isFile()) out.push(relative(rootDir, abs).split(sep).join("/"));
  }
  return out.sort();
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * Archive a source release evidence tree to a deterministic local archive + MANIFEST.json.
 * treeSha256 depends only on file names & contents, so re-archiving identical inputs is stable.
 */
export function archiveRelease({ common, releaseId, now = new Date() }) {
  if (!UUID.test(releaseId)) throw new Error(`release evidence archive requires a UUID releaseId, got: ${releaseId}`);
  const src = sourceRoot(common, releaseId);
  if (!existsSync(src)) throw new Error(`source evidence tree missing: ${src}`);
  const dst = archiveRoot(common, releaseId);
  const rels = listFiles(src);
  if (!rels.length) throw new Error(`source evidence tree is empty: ${src}`);
  const entries = rels.map((rel) => {
    const bytes = readFileSync(join(src, rel));
    return { path: rel, sha256: sha256(bytes), size: bytes.length };
  });
  const treeSha256 = sha256(entries.map((e) => `${e.path}\0${e.sha256}\0`).join(""));
  const manifest = {
    version: 1,
    kind: "release-evidence-archive",
    releaseId,
    archivedAt: now.toISOString(),
    count: entries.length,
    treeSha256,
    entries,
  };
  mkdirSync(dst, { recursive: true });
  for (const rel of rels) {
    const to = join(dst, rel);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, readFileSync(join(src, rel)));
  }
  writeManifest(dst, manifest);
  return { archiveDir: dst, manifest };
}

function writeManifest(dst, manifest) {
  const path = join(dst, "MANIFEST.json");
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
  for (const mode of ["r+", "r"]) {
    try {
      const fd = openSync(path, mode);
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      break;
    } catch {
      /* filesystem/VM fsync not supported — durability is best-effort */
    }
  }
}

/** Read an archive back and verify every file against its manifest entry. */
export function readArchive({ common, releaseId }) {
  const dst = archiveRoot(common, releaseId);
  const manifestPath = join(dst, "MANIFEST.json");
  if (!existsSync(manifestPath)) throw new Error(`no release evidence archive for ${releaseId} at ${dst}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest?.kind !== "release-evidence-archive" || manifest.releaseId !== releaseId) {
    throw new Error("archive manifest does not match the requested release");
  }
  for (const entry of manifest.entries || []) {
    const abs = join(dst, entry.path);
    if (!existsSync(abs)) throw new Error(`archive missing ${entry.path}`);
    const digest = sha256(readFileSync(abs));
    if (digest !== entry.sha256) throw new Error(`archive digest mismatch for ${entry.path}`);
  }
  const recomputed = sha256((manifest.entries || []).map((e) => `${e.path}\0${e.sha256}\0`).join(""));
  if (recomputed !== manifest.treeSha256) throw new Error("archive treeSha256 does not match its manifest entries");
  return {
    releaseId,
    treeSha256: manifest.treeSha256,
    count: manifest.count,
    archivedAt: manifest.archivedAt,
    version: manifest.version,
    // 只回读哈希与元信息，不把可能含平台响应/身份的原始字节外泄。
    verified: true,
  };
}

/** List archived release ids (directories with MANIFEST.json), newest first. */
export function listArchives({ common }) {
  const root = join(common, "local-release-archives");
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, d.name, "MANIFEST.json")))
    .map((d) => d.name)
    .sort()
    .reverse();
}

/** Resolve a CLI release token: "latest" picks the most recent source release; else validates the UUID dir. */
export function resolveReleaseId({ common, releaseId }) {
  const root = join(common, "local-releases");
  if (releaseId === "latest") {
    if (!existsSync(root)) throw new Error("no local release evidence yet");
    const ids = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => statSync(join(root, b)).mtimeMs - statSync(join(root, a)).mtimeMs);
    if (!ids.length) throw new Error("no local release evidence to archive");
    return ids[0];
  }
  if (!UUID.test(releaseId)) throw new Error("release evidence id must be a UUID or 'latest'");
  if (!existsSync(sourceRoot(common, releaseId))) throw new Error(`no source evidence for ${releaseId}`);
  return releaseId;
}

function resolveWrangler(cwd = process.cwd()) {
  const local = resolve(cwd, "node_modules/wrangler/bin/wrangler.js");
  if (existsSync(local)) return local;
  throw new Error("wrangler not found; run from the repository root (node_modules/wrangler)");
}

/**
 * Best-effort sync of one release's archived evidence to Cloudflare R2.
 * Deterministic key layout: `<prefix>/<releaseId>/<rel>` plus `<prefix>/<releaseId>/MANIFEST.json`.
 * Reads the R2 bucket from the `release-evidence-r2` wrangler binding, or an explicit --r2-bucket.
 * Returns a per-object outcome list (no gating: failures are reported, not fatal).
 */
export function syncToR2({ common, releaseId, bucket, prefix = "release-evidence", cwd }) {
  const rf = [readArchive({ common, releaseId })];
  if (!rf[0].verified) throw new Error("cannot sync an unverified archive");
  const dst = archiveRoot(common, releaseId);
  const b = bucket ?? process.env.CLOUDFLARE_RELEASE_EVIDENCE_R2_BUCKET;
  if (!b) {
    return {
      releaseId,
      skipped: true,
      reason:
        "no R2 bucket configured (pass --r2-bucket <name> or set CLOUDFLARE_RELEASE_EVIDENCE_R2_BUCKET); local archive remains the verifiable sync artifact",
      objects: [],
    };
  }
  const wrangler = resolveWrangler(cwd ?? process.cwd());
  const manifest = JSON.parse(readFileSync(join(dst, "MANIFEST.json"), "utf8"));
  const objects = [];
  for (const rel of ["MANIFEST.json", ...manifest.entries.map((e) => e.path)]) {
    const key = `${prefix}/${releaseId}/${rel}`;
    const args = ["r2", "object", "put", `${b}/${key}`, "--file", join(dst, rel)];
    try {
      execFileSync(process.execPath, [wrangler, ...args], { encoding: "utf8", stdio: "inherit", shell: false });
      objects.push({ key, ok: true });
    } catch {
      objects.push({ key, ok: false });
    }
  }
  if (objects.some((o) => !o.ok)) {
    return { releaseId, bucket: b, skipped: false, objects, partial: true };
  }
  return { releaseId, bucket: b, skipped: false, objects };
}

export function parseEvidenceArgs(args) {
  const positional = [];
  const flags = { "r2-bucket": undefined, "r2-prefix": "release-evidence" };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=");
      if (k === "r2-bucket") flags["r2-bucket"] = v ?? args[++i];
      else if (k === "r2-prefix") flags["r2-prefix"] = v ?? args[++i];
      else throw new Error(`unknown evidence flag: --${k}`);
    } else positional.push(a);
  }
  return { positionals: positional, ...flags };
}

export async function main(argv = process.argv.slice(2)) {
  const [sub] = argv;
  const common = gitCommonDir();
  switch (sub) {
    case "archive": {
      const { positionals } = parseEvidenceArgs(argv.slice(1));
      const releaseId = resolveReleaseId({ common, releaseId: positionals[0] ?? "latest" });
      const { archiveDir, manifest } = archiveRelease({ common, releaseId });
      console.log(
        `[evidence] archived ${manifest.count} files of ${releaseId} → ${archiveDir}; treeSha256=${manifest.treeSha256}`,
      );
      return 0;
    }
    case "list": {
      for (const id of listArchives({ common })) console.log(id);
      return 0;
    }
    case "read": {
      const { positionals } = parseEvidenceArgs(argv.slice(1));
      const releaseId = positionals[0];
      if (!releaseId) throw new Error("evidence read <releaseId>");
      const summary = readArchive({ common, releaseId });
      console.log(JSON.stringify(summary, null, 2));
      return 0;
    }
    case "sync": {
      const parsed = parseEvidenceArgs(argv.slice(1));
      const releaseId = resolveReleaseId({ common, releaseId: parsed.positionals[0] });
      const result = syncToR2({
        common,
        releaseId,
        bucket: parsed["r2-bucket"],
        prefix: parsed["r2-prefix"],
        cwd: process.cwd(),
      });
      if (result.skipped) {
        console.warn(`[evidence] ${result.releaseId} sync skipped: ${result.reason}`);
      } else {
        console.log(`[evidence] ${result.releaseId} synced ${result.objects.length} objects to ${result.bucket}`);
      }
      return 0;
    }
    default:
      throw new Error(
        `evidence 用法:\n  node ops/run.mjs evidence archive <releaseId|latest>\n  node ops/run.mjs evidence list\n  node ops/run.mjs evidence read <releaseId>\n  node ops/run.mjs evidence sync <releaseId> [--r2-bucket <name>] [--r2-prefix <prefix>]`,
      );
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error("[evidence] " + err.message);
      process.exit(2);
    },
  );
}
