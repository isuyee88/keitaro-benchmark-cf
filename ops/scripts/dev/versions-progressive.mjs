// versions-progressive.mjs —— Workers Versions 渐进式部署受审入口（A/B · TTL 变体）。
// 设计见 docs/briefs/progressive-ttl-versions-design.md。
// 用法：
//   node ops/scripts/dev/versions-progressive.mjs upload <v1|v2|v3> [--dry]
//   node ops/scripts/dev/versions-progressive.mjs list
//   node ops/scripts/dev/versions-progressive.mjs deploy <v1|v2|v3|UUID>@<pct> [...] [--dry]   // 如 v2@30 v1@70
//   node ops/scripts/dev/versions-progressive.mjs promote <v1|v2|v3> [--dry]                  // 单版本 100%
//   node ops/scripts/dev/versions-progressive.mjs rollback <UUID> [--dry]
// 说明：需要 CLOUDFLARE_API_TOKEN/CLOUDFLARE_ACCOUNT_ID（进程环境注入，不落文件不打印）；
//       upload 只上传为「待命版本」不改流量；deploy/promote 才按百分比分流；--dry 只打印将要执行的命令。
//       首次上线前须人工 review + 小比例灰度。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const WRANGLER = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const EVIDENCE = join(ROOT, ".git", "local-releases", "versions");
const USAGE =
  "usage: versions-progressive.mjs upload <v1|v2|v3>|list|deploy <spec@>pct [...]]|promote <variant>|rollback <UUID> [--dry]";

// 变体表：v1=现状(空覆盖)；v2=min60s；v3=min600s；IPDB 统一 1h。上限 ≤ 3600s（V3 的 HISTORICAL 不动）。
const VARIANTS = {
  v1: { label: "normal (current defaults)", vars: {} },
  v2: {
    label: "min 60s",
    vars: {
      CONFIG_SELECTOR_MEMO_MS: "60000",
      FLOW_CLICK_COUNT_TTL_MS: "60000",
      NOTIFICATIONS_CACHE_TTL: "60",
      IPDB_GENERATION_TTL_MS: "3600000",
      IPDB_ASN_MISSING_TTL_MS: "3600000",
    },
  },
  v3: {
    label: "min 600s",
    vars: {
      CONFIG_SELECTOR_MEMO_MS: "600000",
      FLOW_CLICK_COUNT_TTL_MS: "600000",
      NOTIFICATIONS_CACHE_TTL: "600",
      CLICK_CONFIG_CACHE_TTL: "600",
      REPORT_CACHE_TTL: "600",
      STATS_CACHE_TTL: "600",
      RANGE_LIVE_CACHE_TTL: "600",
      IPDB_GENERATION_TTL_MS: "3600000",
      IPDB_ASN_MISSING_TTL_MS: "3600000",
    },
  },
};

function sh(args) {
  return execFileSync(process.execPath, [WRANGLER].concat(args), {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 20_000_000,
  }).trim();
}
function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
}
function sha() {
  return git(["rev-parse", "--short", "HEAD"]);
}
function readEvidence(variant) {
  const file = join(EVIDENCE, sha() + "-" + variant + ".json");
  return exists(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}
function exists(p) {
  try {
    return !!readFileSync(p);
  } catch {
    return false;
  }
}
function writeEvidence(variant, data) {
  mkdirSync(EVIDENCE, { recursive: true });
  writeFileSync(join(EVIDENCE, sha() + "-" + variant + ".json"), JSON.stringify(data, null, 2), "utf8");
}
function uuid() {
  return /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
}

async function uploadVariant(variant, dry) {
  if (!VARIANTS[variant]) throw new Error("unknown variant: " + variant + " (v1|v2|v3)");
  const tag = "gh-" + sha() + "-" + variant;
  const args = [
    "versions",
    "upload",
    "--tag",
    tag,
    "--message",
    "TTL variant " + variant + " (" + VARIANTS[variant].label + ")",
  ];
  for (const [k, v] of Object.entries(VARIANTS[variant].vars)) args.push("--var", k + ":" + v);
  console.log("[versions] " + args.join(" "));
  if (dry) {
    console.log("[dry] no-op");
    return;
  }
  const out = sh(args);
  const m = out.match(uuid());
  const versionId = m ? m[0] : await listNewestByTag(tag);
  if (!versionId) throw new Error("unable to resolve uploaded version id:\n" + out.slice(0, 800));
  writeEvidence(variant, {
    sha: sha(),
    variant,
    tag,
    versionId,
    vars: VARIANTS[variant].vars,
    uploadedAt: new Date().toISOString(),
  });
  console.log("[versions] uploaded", variant, "->", versionId, "(" + tag + ")");
}
async function listNewestByTag(tag) {
  try {
    const out = sh(["versions", "list", "--json"]);
    const data = JSON.parse(out);
    const v = (data.versions || data || [])
      .filter((x) => x.tag === tag)
      .sort((a, b) => (b.created_on || "").localeCompare(a.created_on || ""))[0];
    return v ? v.id : null;
  } catch {
    return null;
  }
}
function resolveVersionId(spec, evidence) {
  const [name, pct] = spec.split("@");
  if (!evidence[name]) throw new Error("no evidence for variant " + name + " (run upload first: " + sha() + ")");
  return { id: evidence[name].versionId, pct: pct || "0" };
}
async function deploy(specs, dry) {
  const evidence = Object.fromEntries(Object.keys(VARIANTS).map((v) => [v, readEvidence(v)]));
  const args = ["versions", "deploy"];
  for (const spec of specs) {
    if (/^[0-9a-f]{8}-/.test(spec)) args.push(spec + (spec.includes("@") ? "" : "@100"));
    else {
      const r = resolveVersionId(spec, evidence);
      args.push(r.id + "@" + r.pct);
    }
  }
  console.log("[versions] " + args.join(" "));
  if (dry) {
    console.log("[dry] no-op");
    return;
  }
  const out = sh(args);
  console.log(out.slice(-1200));
  await verifyHealth(evidence);
}
async function verifyHealth(evidence) {
  // 渐进式部署期间，线上可能短暂由父版本/旧版本服务（版本 skew），健康版本的允许集必须用
  // 有界重试等到命中（与 #1099 部署校验同款），超时才判定为真失败；完整保留健康与回滚语义。
  const allowed = Object.values(evidence || {})
    .filter(Boolean)
    .map((e) => e.versionId);
  const deadline = Date.now() + 60_000;
  const INTERVAL_MS = 5_000;
  let last = null;
  for (;;) {
    const h = await fetch("https://p.isuyee.com/api/health", { signal: AbortSignal.timeout(20000) })
      .then((r) => r.json())
      .catch((e) => ({ fetchError: String((e && e.message) || e) }));
    if (
      h &&
      !h.fetchError &&
      h.status === "ok" &&
      (!allowed.length || allowed.includes(h.cloudflareVersion && h.cloudflareVersion.id))
    ) {
      console.log(
        "[versions] health ok; version=" + (h.cloudflareVersion && (h.cloudflareVersion.tag || h.cloudflareVersion.id)),
      );
      return;
    }
    if (Date.now() >= deadline) break;
    last = h && h.cloudflareVersion ? { id: h.cloudflareVersion.id, tag: h.cloudflareVersion.tag, st: h.status } : h;
    await new Promise((resolveSleep) => setTimeout(resolveSleep, INTERVAL_MS));
  }
  throw new Error(
    "health not ok / version not in allowed set within 60s: " +
      JSON.stringify(last).slice(0, 300) +
      " allowed=" +
      allowed.join(","),
  );
}

const [cmd, a, b] = process.argv.slice(2);
const dry = process.argv.includes("--dry");
const main = async () => {
  if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) {
    console.error(
      "[versions] require CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID (inject via env, do not pass as argv)",
    );
    process.exit(2);
  }
  if (cmd === "upload") await uploadVariant(a, dry);
  else if (cmd === "list") console.log(sh(["versions", "list", "--json"]).slice(0, 2000));
  else if (cmd === "deploy") await deploy([a, b].filter(Boolean), dry);
  else if (cmd === "promote") await deploy([a + "@100"], dry);
  else if (cmd === "rollback") await deploy([a + "@100"], dry);
  else {
    console.error(USAGE);
    process.exit(1);
  }
};
main().catch((e) => {
  console.error("[versions] " + String(e.message || e));
  process.exit(1);
});
