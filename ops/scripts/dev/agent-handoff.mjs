import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";

const version = 1;
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const digest = /^[a-f0-9]{64}$/;
const repositoryName = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const commands = {
  capture: ["handoff-id", "repo", "issue", "base-ref", "output", "git-executable"],
  verify: ["handoff-id", "run-id", "candidate-id", "manifest", "receipt", "git-executable"],
};
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
// A shell-provided alternate index or Git directory must not change the observed checkout.
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));

function rev(git, cwd, ...args) {
  return utf8.decode(git(cwd, "rev-parse", ...args)).replace(/\r?\n$/, "");
}

function nulEntries(buffer) {
  return utf8.decode(buffer).split("\0").slice(0, -1);
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function repoFromOrigin(git, cwd) {
  let remote;
  try {
    remote = utf8.decode(git(cwd, "config", "--get", "remote.origin.url")).trim();
  } catch {
    throw new Error("Repository must have an origin URL");
  }
  // The configured origin can use an SSH host alias. Match its owner/repository path without logging credentials.
  const urlPath = remote.includes("://") ? URL.parse(remote)?.pathname : /^[^/\\]+:(.+)$/.exec(remote)?.[1];
  return urlPath?.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
}

function isInside(parent, item) {
  const relative = path.relative(parent, item);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function findCheckoutRoot(cwd) {
  for (let directory = await realpath(cwd); ; directory = path.dirname(directory)) {
    // A linked worktree has a .git file rather than a directory.
    try {
      await lstat(path.join(directory, ".git"));
      return directory;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (path.dirname(directory) === directory) throw new Error("Current directory is not in a Git checkout");
  }
}

async function openGit(cwd, rawExecutable) {
  // A drive-relative or drive-rooted Windows path does not identify a fixed executable.
  if (!path.isAbsolute(rawExecutable) || (process.platform === "win32" && path.parse(rawExecutable).root.length < 2)) {
    throw new Error("--git-executable must be an absolute path");
  }
  const root = await findCheckoutRoot(cwd);
  const supplied = path.normalize(rawExecutable);
  const outsideCheckout = "--git-executable must be outside the candidate checkout";
  if (isInside(root, supplied)) throw new Error(outsideCheckout);
  const executable = await realpath(supplied);
  if (isInside(root, executable)) throw new Error(outsideCheckout);
  if (!(await lstat(executable)).isFile()) throw new Error("--git-executable must name a file");
  const git = (directory, ...args) =>
    execFileSync(executable, ["-C", directory, ...args], {
      cwd: path.dirname(executable),
      env: { ...gitEnv, GIT_OPTIONAL_LOCKS: "0" },
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  return { git, root };
}

async function checkoutIdentity(git, root) {
  const gitRoot = await realpath(rev(git, root, "--show-toplevel"));
  if (path.relative(root, gitRoot) !== "") throw new Error("Detected directory differs from the Git checkout");
  const gitDir = await realpath(rev(git, root, "--absolute-git-dir"));
  const commonDir = await realpath(rev(git, root, "--path-format=absolute", "--git-common-dir"));
  const head = rev(git, root, "--verify", "HEAD^{commit}");
  const tree = rev(git, root, "--verify", `${head}^{tree}`);
  return { root, gitDir, commonDir, head, tree };
}

function sourceName(name) {
  return name !== "" && name.split("/").every((part) => part && part !== "." && part !== "..");
}

async function fileIdentity(root, name, directories) {
  if (!sourceName(name)) throw new Error(`Unsupported source entry: ${JSON.stringify(name)}`);
  const absolute = path.resolve(root, name);
  if (!isInside(root, absolute)) throw new Error(`Source entry resolves outside checkout: ${JSON.stringify(name)}`);
  const parent = path.dirname(absolute);
  if (!directories.has(parent)) {
    // Check the nearest existing ancestor for vanished directories as well as for links.
    let ancestor = parent;
    while (true) {
      try {
        const resolved = await realpath(ancestor);
        if (path.relative(ancestor, resolved) !== "") {
          throw new Error(`Source directory resolves through a link: ${JSON.stringify(name)}`);
        }
        break;
      } catch (error) {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
        ancestor = path.dirname(ancestor);
      }
    }
    directories.add(parent);
  }
  let info;
  try {
    info = await lstat(absolute);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [name, "missing"];
    throw error;
  }
  if (info.isSymbolicLink()) throw new Error(`Source entry is a symbolic link: ${JSON.stringify(name)}`);
  if (info.isDirectory()) return [name, "directory"];
  if (!info.isFile()) throw new Error(`Unsupported source file type: ${JSON.stringify(name)}`);
  return [name, "file", info.mode & 0o111, sha256(await readFile(absolute))];
}

async function fingerprint(git, root) {
  const index = git(root, "ls-files", "--cached", "--stage", "-z");
  const files = new Set();
  for (const entry of nulEntries(index)) {
    const tab = entry.indexOf("\t");
    const [mode, , stage] = entry.slice(0, tab).split(" ");
    const name = entry.slice(tab + 1);
    if (mode === "120000") throw new Error(`Source index entry is a symbolic link: ${JSON.stringify(name)}`);
    if (mode === "160000" || stage !== "0") throw new Error("Handoff requires a resolved index without submodules");
    files.add(name);
  }
  const untracked = git(root, "ls-files", "--others", "--exclude-standard", "-z");
  for (const name of nulEntries(untracked)) files.add(name);

  const directories = new Set();
  const hash = createHash("sha256");
  hash.update(`${sha256(index)}\n${sha256(untracked)}\n`);
  // Hash raw checkout bytes separately from the index (including files with Git clean filters).
  for (const name of [...files].sort()) {
    hash.update(`${JSON.stringify(await fileIdentity(root, name, directories))}\n`);
  }
  if (
    !index.equals(git(root, "ls-files", "--cached", "--stage", "-z")) ||
    !untracked.equals(git(root, "ls-files", "--others", "--exclude-standard", "-z"))
  ) {
    throw new Error("Checkout index or file list changed while fingerprinting; freeze editing and retry");
  }
  return hash.digest("hex");
}

function candidate(handoffId, repository, issue, checkout, sourceFingerprint) {
  const data = { schemaVersion: version, handoffId, repository, issue, checkout, sourceFingerprint };
  return { ...data, candidateId: sha256(JSON.stringify(data)) };
}

async function outputPath(raw, cwd, checkout) {
  const output = path.resolve(cwd, raw);
  const parent = await realpath(path.dirname(output));
  const target = path.join(parent, path.basename(output));
  if ([checkout.root, checkout.gitDir, checkout.commonDir].some((root) => isInside(root, target))) {
    throw new Error("Manifest output must be outside the checkout and Git metadata");
  }
  return target;
}

function parseArgs([command, ...args]) {
  if (!Object.hasOwn(commands, command)) throw new Error(`Expected command: ${Object.keys(commands).join(" or ")}`);
  const allowed = commands[command];
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i].startsWith("--") ? args[i].slice(2) : "";
    const value = args[i + 1];
    if (!allowed.includes(name) || options.has(name) || !value?.trim() || value.startsWith("--")) {
      throw new Error(`Invalid, repeated or missing option: ${args[i]}`);
    }
    options.set(name, value);
  }
  for (const name of allowed) {
    if (!options.has(name)) throw new Error(`Missing option --${name}`);
  }
  if (!identifier.test(options.get("handoff-id"))) throw new Error("Invalid handoff identifier");
  return { command, options };
}

async function capture(cwd, options) {
  const repository = options.get("repo");
  const issue = Number(options.get("issue"));
  if (!repositoryName.test(repository) || !Number.isSafeInteger(issue) || !/^[1-9][0-9]*$/.test(options.get("issue"))) {
    throw new Error("Expected --repo OWNER/REPO and a positive --issue number");
  }
  const { git, root } = await openGit(cwd, options.get("git-executable"));
  const checkout = await checkoutIdentity(git, root);
  if (repoFromOrigin(git, root)?.toLowerCase() !== repository.toLowerCase()) {
    throw new Error("Expected repository does not match the checkout origin");
  }
  const output = await outputPath(options.get("output"), cwd, checkout);
  const base = rev(git, root, "--verify", "--end-of-options", `${options.get("base-ref")}^{commit}`);
  const sourceFingerprint = await fingerprint(git, root);
  if (checkout.head !== rev(git, root, "--verify", "HEAD^{commit}")) {
    throw new Error("Checkout HEAD changed while fingerprinting; freeze editing and retry");
  }
  const manifest = candidate(options.get("handoff-id"), repository, issue, { ...checkout, base }, sourceFingerprint);
  try {
    await writeFile(output, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error("Manifest output already exists; choose a fresh output path", { cause: error });
    throw error;
  }
  return { manifest: output, candidateId: manifest.candidateId };
}

function validManifest(manifest) {
  const checkout = manifest?.checkout;
  return (
    manifest?.schemaVersion === version &&
    typeof manifest.handoffId === "string" &&
    identifier.test(manifest.handoffId) &&
    typeof manifest.repository === "string" &&
    repositoryName.test(manifest.repository) &&
    Number.isSafeInteger(manifest.issue) &&
    manifest.issue > 0 &&
    [checkout?.root, checkout?.gitDir, checkout?.commonDir].every(
      (item) => typeof item === "string" && path.isAbsolute(item),
    ) &&
    [checkout?.head, checkout?.tree, checkout?.base].every((item) => typeof item === "string" && oid.test(item)) &&
    typeof manifest.sourceFingerprint === "string" &&
    digest.test(manifest.sourceFingerprint) &&
    typeof manifest.candidateId === "string" &&
    digest.test(manifest.candidateId)
  );
}

async function verify(cwd, options) {
  const manifest = JSON.parse(await readFile(path.resolve(cwd, options.get("manifest")), "utf8"));
  const receipt = JSON.parse(await readFile(path.resolve(cwd, options.get("receipt")), "utf8"));
  const handoffId = options.get("handoff-id");
  const runId = options.get("run-id");
  const candidateId = options.get("candidate-id");
  if (!identifier.test(runId)) throw new Error("Invalid run identifier");
  if (!digest.test(candidateId)) throw new Error("Invalid candidate identifier");
  if (!validManifest(manifest)) throw new Error("Invalid candidate manifest");
  if (receipt?.schemaVersion !== version) throw new Error("Invalid observed receipt schema");
  if (manifest.handoffId !== handoffId || receipt.handoffId !== handoffId)
    throw new Error("Handoff identifier mismatch");
  if (receipt.runId !== runId) throw new Error("Observed run identifier mismatch");
  if (receipt.status !== "completed") throw new Error("Observed run must be completed");
  if (manifest.candidateId !== candidateId || receipt.candidateId !== candidateId) {
    throw new Error("Observed run or manifest candidate identifier mismatch");
  }
  const { git, root } = await openGit(cwd, options.get("git-executable"));
  const checkout = await checkoutIdentity(git, root);
  if (Object.keys(checkout).some((key) => checkout[key] !== manifest.checkout[key])) {
    throw new Error("Checkout identity differs from the captured candidate");
  }
  if (repoFromOrigin(git, root)?.toLowerCase() !== manifest.repository.toLowerCase()) {
    throw new Error("Checkout origin differs from the captured repository");
  }
  const base = rev(git, root, "--verify", `${manifest.checkout.base}^{commit}`);
  const sourceFingerprint = await fingerprint(git, root);
  if (checkout.head !== rev(git, root, "--verify", "HEAD^{commit}")) {
    throw new Error("Checkout HEAD changed while fingerprinting; freeze editing and retry");
  }
  if (sourceFingerprint !== manifest.sourceFingerprint)
    throw new Error("Source fingerprint differs from the captured candidate");
  const current = candidate(handoffId, manifest.repository, manifest.issue, { ...checkout, base }, sourceFingerprint);
  if (current.candidateId !== manifest.candidateId)
    throw new Error("Candidate identity differs from the captured manifest");
  return { handoffId, runId, candidateId: current.candidateId, status: "verified" };
}

try {
  const { command, options } = parseArgs(process.argv.slice(2));
  const result = await (command === "capture" ? capture : verify)(process.cwd(), options);
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(`agent-handoff: ${error.message}`);
  process.exitCode = 1;
}
