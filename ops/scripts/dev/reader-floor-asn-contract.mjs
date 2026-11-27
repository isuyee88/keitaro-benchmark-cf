import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { ASN_SOURCE_FILES } from "./local-reader-floor-asn-evidence.mjs";
const SHA = "3eaad254fd6957fae919115dfabd561494315144";
const TREE = "f3de711b45981749b6870f9665f67b14888a60fd";
const ACCOUNT = "d1215a30b84b673ef0367010b0e78c10";
const NAMESPACE = "6be399cf7b0944ce9304b74a346cf64c";
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
function gitBytes(cwd, ...args) {
  return execFileSync("git", args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
}
export function checkInstalledCheckout(installed) {
  const git = (...args) =>
    gitBytes(installed, ...args)
      .toString("utf8")
      .trim();
  if (git("rev-parse", "HEAD") !== SHA || git("rev-parse", "HEAD^{tree}") !== TREE || git("status", "--porcelain"))
    throw Error("Installed checkout changed");
}
export function reserveAsnDirectory(dir) {
  const path = `asn-contract-${randomUUID().replaceAll("-", "")}`;
  const output = join(dir, path);
  mkdirSync(output, { mode: 0o700 });
  return { path, output };
}
export async function collectAsnContract({ installedRoot, outputDirectory, accountId, token }) {
  if (accountId !== ACCOUNT) throw Error("Cloudflare account mismatch");
  if (!token) throw Error("Cloudflare read credential unavailable");
  const installed = resolve(installedRoot);
  const output = resolve(outputDirectory);
  checkInstalledCheckout(installed);
  const config = JSON.parse(readFileSync(join(installed, "dist/keitaro_benchmark_cf/wrangler.json"), "utf8"));
  const bindingConfig = config.kv_namespaces.filter((row) => row.binding === "IP_DB_CACHE");
  if (bindingConfig.length !== 1 || bindingConfig[0].id !== NAMESPACE) throw Error("Installed KV binding mismatch");
  const namespace = NAMESPACE;
  const account = ACCOUNT;
  const files = [];
  const calls = [];
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  async function get(key) {
    if (!/^ipdb:idx:(gen|[A-Za-z0-9_-]+:(meta|asn:(hosting|vpn)|v4:[0-9]{1,3}))$/.test(key))
      throw Error("KV read key outside contract");
    const path = `/accounts/${account}/storage/kv/namespaces/${namespace}/values/${encodeURIComponent(key)}`;
    const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    const raw = await response.text();
    if (raw.includes(token)) throw Error("Unexpected credential in KV response");
    if (![200, 404].includes(response.status)) throw Error(`KV read status ${response.status}`);
    const record = {
      observedAt: new Date().toISOString(),
      request: { method: "GET", origin: "https://api.cloudflare.com", path },
      key,
      response: { status: response.status, body: raw },
    };
    const filename = `kv-${calls.length}.json`;
    const bytes = Buffer.from(JSON.stringify(record, null, 2) + "\n");
    writeFileSync(join(output, filename), bytes, { flag: "wx", mode: 0o600 });
    files.push({ path: filename, sha256: digest(bytes), bytes: bytes.length });
    calls.push(key);
    return response.status === 404 ? null : raw;
  }
  const require = createRequire(join(installed, "package.json"));
  const lock = gitBytes(installed, "show", `${SHA}:package-lock.json`);
  if (!readFileSync(join(installed, "package-lock.json")).equals(lock))
    throw Error("Installed lock bytes differ from Git");
  const { packages } = JSON.parse(lock);
  for (const dependency of ["esbuild", "ipaddr.js", "zod"]) {
    if (require(`${dependency}/package.json`).version !== packages[`node_modules/${dependency}`]?.version)
      throw Error("Installed dependency version mismatch");
  }
  const esbuild = require("esbuild");
  const built = await esbuild.build({
    entryPoints: [join(installed, "src/lib/ip-reputation-lookup.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    metafile: true,
    absWorkingDir: installed,
    logLevel: "silent",
  });
  const inputs = Object.keys(built.metafile.inputs).map((name) =>
    relative(installed, resolve(installed, name)).replaceAll("\\", "/"),
  );
  const sourcePaths = inputs.filter((name) => !name.startsWith("node_modules/"));
  if (sourcePaths.length !== ASN_SOURCE_FILES.length || ASN_SOURCE_FILES.some((path) => !sourcePaths.includes(path)))
    throw Error("Unexpected installed source closure");
  const sources = ASN_SOURCE_FILES.map((path) => {
    const bytes = readFileSync(join(installed, path));
    if (!bytes.equals(gitBytes(installed, "show", `${SHA}:${path}`)))
      throw Error("Installed source bytes differ from Git");
    return { path, sha256: digest(bytes) };
  });
  const bundle = join(output, "asn-installed.mjs");
  writeFileSync(bundle, built.outputFiles[0].contents, { flag: "wx", mode: 0o600 });
  const { classifyClickIp } = await import(pathToFileURL(bundle).href);
  const gen = await get("ipdb:idx:gen");
  if (!gen || !/^[A-Za-z0-9_-]+$/.test(gen)) throw Error("Invalid installed KV generation");
  const hosting = JSON.parse(await get(`ipdb:idx:${gen}:asn:hosting`));
  if (!Array.isArray(hosting) || !hosting.length || hosting.some((x) => !Number.isSafeInteger(x) || x <= 0))
    throw Error("No valid real hosting ASN sample");
  const input = {
    ip: "203.0.113.1",
    asn: hosting[0],
    settings: {
      enabled: true,
      proxyClasses: ["tor", "vpn", "hosting", "abuse"],
      useTrustedLists: false,
      observeOnly: false,
    },
    bots: { enableTrustedBotList: false, trustedIpList: [], trustedAsnList: [] },
    cacheBase: "https://p.isuyee.com",
  };
  const binding = { IP_DB_CACHE: { get } };
  const before = calls.length;
  const first = await classifyClickIp(binding, input);
  const boundary = calls.length;
  const second = await classifyClickIp(binding, input);
  if (
    !first.reasons.includes("dc:asn") ||
    !second.reasons.includes("dc:asn") ||
    JSON.stringify(first) !== JSON.stringify(second)
  )
    throw Error("Installed classifier did not preserve real ASN hit");
  const asnCalls = (section) => section.filter((key) => key.endsWith(":asn:hosting") || key.endsWith(":asn:vpn"));
  if (asnCalls(calls.slice(before, boundary)).length !== 2 || asnCalls(calls.slice(boundary)).length !== 0)
    throw Error("Installed ASN memo did not avoid repeated KV reads");
  const report = {
    kind: "installed-asn-remote-kv-contract",
    collector: {
      path: "ops/scripts/dev/reader-floor-asn-contract.mjs",
      sha256: digest(readFileSync(new URL(import.meta.url))),
    },
    observedAt: new Date().toISOString(),
    source: { sha: SHA, tree: TREE, files: sources },
    target: { accountId: account, namespaceId: namespace },
    environment: "production",
    remoteBindings: true,
    mocked: false,
    execution: "original-installed-source/node/real-kv-rest-adapter",
    controlledInput: true,
    cacheApiAvailable: false,
    generation: gen,
    input,
    first: { result: first, reads: calls.slice(before, boundary) },
    second: { result: second, reads: calls.slice(boundary) },
    files,
  };
  writeFileSync(join(output, "asn-contract.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return report;
}
