import assert from "node:assert/strict";
import { test } from "node:test";
import { executeQaStage, validQaBusiness, createQaStageIo } from "./landing-qa-stage.mjs";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

const identity = { head: "a".repeat(40), tree: "b".repeat(40) };
const report = () => ({
  kind: "landing-qa-local",
  environment: "local-workerd",
  remoteBindings: false,
  mocked: false,
  sourceTree: identity.tree,
  trackerChainTested: false,
  checks: [
    { name: "workerd-sqlite", status: 0 },
    { name: "browser-navigation", status: 0 },
  ],
});
function adapterFixture(build) {
  const root = mkdtempSync(join(tmpdir(), "landing-qa-stage-safety-"));
  const put = (path, bytes) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return file;
  };
  put("node_modules/wrangler/package.json", JSON.stringify({ name: "wrangler", version: "4.157.0" }));
  put("qa/landing-receiver/verify-local.mjs", "// fixed verifier\n");
  put(
    "qa/landing-receiver/wrangler.jsonc",
    readFileSync(new URL("../../../qa/landing-receiver/wrangler.jsonc", import.meta.url)),
  );
  const calls = [];
  const invoke = (command, args) => {
    calls.push({ command, args });
    if (command === "git") return { status: 0, stdout: ".git" };
    const outdir = args[args.indexOf("--outdir") + 1];
    if (build) return build({ outdir, put, root });
    writeFileSync(join(outdir, "worker.js"), "export class LandingQaJournal {}\nexport default {fetch(){}};\n");
    return { status: 0, stdout: "dry-run stdout", stderr: "dry-run stderr" };
  };
  return { root, put, calls, invoke };
}
function fixture(failure) {
  const calls = [];
  const io = {};
  for (const name of ["assertSource", "assertPreflight", "reuse", "build", "verify", "archive"])
    io[name] = async (...args) => {
      calls.push({ name, args });
      if (name === failure) throw new Error(name);
      if (name === "reuse") return false;
      if (name === "build") return "f".repeat(64);
      if (name === "verify") return report();
    };
  return { calls, io };
}
test("QA stage runs real local acceptance then archives only an unchanged source", async () => {
  const f = fixture();
  const result = await executeQaStage(identity, f.io);
  assert.equal(result.reused, false);
  assert.deepEqual(
    f.calls.map((x) => x.name),
    ["assertSource", "assertPreflight", "reuse", "build", "verify", "assertSource", "archive"],
  );
});
test("unchanged valid QA evidence is reused without rebuilding or repeated browser visits", async () => {
  const f = fixture();
  f.io.reuse = async () => true;
  assert.equal((await executeQaStage(identity, f.io)).reused, true);
  assert.equal(
    f.calls.some((x) => ["build", "verify", "archive"].includes(x.name)),
    false,
  );
});
for (const field of ["environment", "remoteBindings", "mocked", "sourceTree", "trackerChainTested"]) {
  test(`QA report cannot misrepresent ${field}`, async () => {
    assert.equal(validQaBusiness({ ...report(), [field]: "invalid" }, identity.tree), false);
  });
}
test("QA report requires both executed workerd and browser checks without duplicates", () => {
  assert.equal(validQaBusiness(report(), identity.tree), true);
  for (const checks of [
    [],
    [{ name: "workerd-sqlite", status: 0 }],
    [...report().checks, report().checks[0]],
    report().checks.map((x) => ({ ...x, status: 1 })),
  ]) {
    assert.equal(validQaBusiness({ ...report(), checks }, identity.tree), false);
  }
});
for (const failure of ["assertSource", "assertPreflight", "build", "verify"]) {
  test(`failed ${failure} cannot produce a QA stage receipt`, async () => {
    const f = fixture(failure);
    await assert.rejects(executeQaStage(identity, f.io));
    assert.equal(
      f.calls.some((x) => x.name === "archive"),
      false,
    );
  });
}

test("real stage adapter accepts reviewed JSONC and builds JavaScript using outdir, never multipart outfile", async () => {
  const root = mkdtempSync(join(tmpdir(), "landing-qa-stage-"));
  const put = (path, bytes) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  };
  put("node_modules/wrangler/package.json", JSON.stringify({ name: "wrangler", version: "4.157.0" }));
  put("qa/landing-receiver/verify-local.mjs", "// fixed verifier\n");
  put(
    "qa/landing-receiver/wrangler.jsonc",
    readFileSync(new URL("../../../qa/landing-receiver/wrangler.jsonc", import.meta.url)),
  );
  const calls = [];
  const invoke = (command, args) => {
    calls.push({ command, args });
    if (command === "git") return { status: 0, stdout: ".git" };
    const outdir = args[args.indexOf("--outdir") + 1];
    assert.ok(args.includes("--outdir"));
    assert.equal(args.includes("--outfile"), false);
    writeFileSync(join(outdir, "worker.js"), "export class LandingQaJournal {}\nexport default {fetch(){}};\n");
    return { status: 0, stdout: "dry-run only" };
  };
  const io = await createQaStageIo(identity, { root, invoke, env: {} });
  assert.match(await io.build(), /^[a-f0-9]{64}$/);
  const config = JSON.parse(readFileSync(join(root, ".gstack/landing-qa-artifact/wrangler.json"), "utf8"));
  assert.equal(config.main, "worker.js");
  assert.equal(calls.filter((call) => call.args.includes("deploy")).length, 1);
});

for (const target of [
  ".gstack",
  ".gstack/landing-qa-stage",
  `.gstack/landing-qa-stage/${identity.head}`,
  ".gstack/landing-qa-artifact",
]) {
  test(`stage rejects linked output directory ${target} before building or touching its target`, async () => {
    const f = adapterFixture();
    const destination = join(f.root, "retained-target");
    mkdirSync(destination);
    writeFileSync(join(destination, "sentinel"), "preserve me");
    const link = join(f.root, target);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(destination, link, "junction");
    const io = await createQaStageIo(identity, { root: f.root, invoke: f.invoke, env: {} });
    await assert.rejects(io.build(), /directory|link|regular/i);
    assert.deepEqual(readdirSync(destination), ["sentinel"]);
    assert.equal(readFileSync(join(destination, "sentinel"), "utf8"), "preserve me");
    assert.equal(
      f.calls.some((call) => call.args.includes("deploy")),
      false,
    );
  });
}

for (const name of ["worker.js", "wrangler.json"]) {
  for (const kind of ["link", "directory"]) {
    test(`stage refuses existing ${kind} at artifact ${name} before overwriting`, async () => {
      const f = adapterFixture();
      const target = f.put("preserved.txt", "unchanged bytes");
      const output = join(f.root, ".gstack/landing-qa-artifact", name);
      mkdirSync(dirname(output), { recursive: true });
      if (kind === "link") {
        const directory = join(f.root, "retained-link-target");
        mkdirSync(directory);
        writeFileSync(join(directory, "sentinel"), "unchanged bytes");
        symlinkSync(directory, output, "junction");
      } else mkdirSync(output);
      const io = await createQaStageIo(identity, { root: f.root, invoke: f.invoke, env: {} });
      await assert.rejects(io.build(), /file|link|regular/i);
      assert.equal(readFileSync(target, "utf8"), "unchanged bytes");
      if (kind === "link") {
        const directory = join(f.root, "retained-link-target");
        assert.deepEqual(readdirSync(directory), ["sentinel"]);
        assert.equal(readFileSync(join(directory, "sentinel"), "utf8"), "unchanged bytes");
      }
      assert.equal(
        f.calls.some((call) => call.args.includes("deploy")),
        false,
      );
    });
  }
}

test("stage rejects a linked build result without copying it into the artifact", async () => {
  const f = adapterFixture(({ outdir, root }) => {
    const target = join(root, "retained-build-target");
    mkdirSync(target);
    writeFileSync(join(target, "sentinel"), "preserve build target");
    symlinkSync(target, join(outdir, "worker.js"), "junction");
    return { status: 0, stdout: "built" };
  });
  const io = await createQaStageIo(identity, { root: f.root, invoke: f.invoke, env: {} });
  await assert.rejects(io.build(), /file|link|regular/i);
  assert.equal(existsSync(join(f.root, ".gstack/landing-qa-artifact/worker.js")), false);
  assert.deepEqual(readdirSync(join(f.root, "retained-build-target")), ["sentinel"]);
  assert.equal(readFileSync(join(f.root, "retained-build-target/sentinel"), "utf8"), "preserve build target");
});

test("failed dry-run retains both output streams before rejecting and cannot create a stage receipt", async () => {
  const f = adapterFixture(() => ({ status: 1, stdout: "compiler stdout\n", stderr: "compiler stderr\n" }));
  const io = await createQaStageIo(identity, { root: f.root, invoke: f.invoke, env: {} });
  await assert.rejects(io.build(), /failed/i);
  const evidenceParent = join(f.root, ".gstack/landing-qa-stage", identity.head);
  const attempts = readdirSync(evidenceParent);
  assert.equal(attempts.length, 1);
  const log = readFileSync(join(evidenceParent, attempts[0], "build.log"), "utf8");
  assert.match(log, /compiler stdout/);
  assert.match(log, /compiler stderr/);
  assert.equal(existsSync(join(f.root, ".git/local-qa-release-evidence", identity.head, "stage.json")), false);
  assert.equal(existsSync(join(f.root, ".gstack/landing-qa-artifact/worker.js")), false);
  assert.equal(f.calls.filter((call) => call.command !== "git").length, 1);
});
