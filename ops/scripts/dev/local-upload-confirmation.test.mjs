import test from "node:test";
import assert from "node:assert/strict";
const api = await import("./local-upload-confirmation.mjs").catch(() => ({}));
function fixture(fail) {
  const calls = [],
    events = [];
  const context = { identity: { sha: "a".repeat(40) }, contextSha256: "b".repeat(64), attempted: false };
  const io = {};
  const step =
    (name, value) =>
    async (...args) => {
      calls.push(name);
      if (fail === name) throw Error(name);
      return typeof value === "function" ? value(...args) : value;
    };
  for (const [name, value] of Object.entries({
    acquireLock: null,
    releaseLock: null,
    prepare: context,
    snapshot: { same: true },
    captureBefore: { closed: true },
    verifyStrict: { passed: 8, failed: 0, skipped: 0 },
    insertCapture: null,
    captureAfter: { active: true },
    seal: { kind: "confirmed-upload" },
  }))
    io[name] = step(name, value);
  io.append = async (type, data) => {
    calls.push(type);
    if (fail === type) throw Error(type);
    events.push({ type, data });
  };
  io.events = async () => events;
  return { io, calls, events, context };
}
test("forward confirmation journals strict and insert intents before effects with no upload capability", async () => {
  assert.equal(typeof api.executeUploadConfirmation, "function");
  const f = fixture();
  assert.equal((await api.executeUploadConfirmation({ releaseId: "original" }, f.io)).kind, "confirmed-upload");
  assert.deepEqual(f.calls, [
    "acquireLock",
    "prepare",
    "snapshot",
    "captureBefore",
    "strict-intent",
    "verifyStrict",
    "strict-passed",
    "snapshot",
    "captureBefore",
    "capture-intent",
    "insertCapture",
    "capture-acknowledged",
    "captureAfter",
    "snapshot",
    "seal",
    "releaseLock",
  ]);
});
for (const fail of [
  "prepare",
  "snapshot",
  "captureBefore",
  "strict-intent",
  "verifyStrict",
  "strict-passed",
  "capture-intent",
])
  test("failure " + fail + " cannot insert capture", async () => {
    assert.equal(typeof api.executeUploadConfirmation, "function");
    const f = fixture(fail);
    await assert.rejects(api.executeUploadConfirmation({ releaseId: "original" }, f.io));
    assert.ok(!f.calls.includes("insertCapture"));
    assert.equal(f.calls.at(-1), "releaseLock");
  });
test("unknown insert records possible active capture and never claims closure or retries", async () => {
  assert.equal(typeof api.executeUploadConfirmation, "function");
  const f = fixture("insertCapture");
  await assert.rejects(api.executeUploadConfirmation({ releaseId: "original" }, f.io));
  assert.equal(f.calls.filter((x) => x === "insertCapture").length, 1);
  assert.equal(f.events.at(-1).type, "failed");
  assert.equal(f.events.at(-1).data.captureMayBeActive, true);
  assert.ok(!f.calls.includes("seal"));
});
test("observe only reads after prior strict and durable capture intent", async () => {
  assert.equal(typeof api.executeUploadConfirmation, "function");
  const f = fixture();
  f.context.attempted = true;
  f.events.push(
    {
      type: "strict-passed",
      data: { contextSha256: f.context.contextSha256, proof: { passed: 8, failed: 0, skipped: 0 } },
    },
    { type: "capture-intent", data: { contextSha256: f.context.contextSha256 } },
  );
  assert.equal(
    (await api.executeUploadConfirmation({ releaseId: "original", observe: true }, f.io)).kind,
    "confirmed-upload",
  );
  assert.ok(!f.calls.includes("verifyStrict"));
  assert.ok(!f.calls.includes("insertCapture"));
  assert.ok(!f.calls.includes("captureBefore"));
});
for (const type of ["strict-passed", "capture-intent"])
  test("observe refuses missing " + type, async () => {
    assert.equal(typeof api.executeUploadConfirmation, "function");
    const f = fixture();
    f.context.attempted = true;
    f.events.push({
      type: type === "strict-passed" ? "capture-intent" : "strict-passed",
      data: { contextSha256: f.context.contextSha256 },
    });
    await assert.rejects(
      api.executeUploadConfirmation({ releaseId: "original", observe: true }, f.io),
      /observe_evidence/,
    );
    assert.ok(!f.calls.includes("insertCapture"));
  });
test("normal execution cannot replay a prior confirmation attempt", async () => {
  assert.equal(typeof api.executeUploadConfirmation, "function");
  const f = fixture();
  f.context.attempted = true;
  await assert.rejects(api.executeUploadConfirmation({ releaseId: "original" }, f.io), /already_attempted/);
  assert.ok(!f.calls.includes("verifyStrict"));
});
test("CLI parser accepts only one exact original UUID and explicit observe/yes switches", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  assert.equal(typeof api.parseUploadConfirmationArgs, "function");
  assert.deepEqual(api.parseUploadConfirmationArgs([id, "--observe", "--yes"]), {
    releaseId: id,
    observe: true,
    yes: true,
  });
  assert.deepEqual(api.parseUploadConfirmationArgs([id]), { releaseId: id, observe: false, yes: false });
  for (const args of [[], ["bad"], [id, "--observe", "--observe"], [id, "--yes", "--yes"], [id, "--force"], [id, id]])
    assert.throws(() => api.parseUploadConfirmationArgs(args), /confirmation_arguments/);
});
