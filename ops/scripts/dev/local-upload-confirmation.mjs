import assert from "node:assert/strict";
import { assertReleaseVerification } from "./release-verification-profile.mjs";

export function parseUploadConfirmationArgs(args) {
  assert.ok(
    Array.isArray(args) &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(args[0] ?? "") &&
      args.slice(1).every((flag) => ["--observe", "--yes"].includes(flag)) &&
      new Set(args).size === args.length,
    "confirmation_arguments: <original-release-uuid> [--observe] [--yes]",
  );
  return { releaseId: args[0], observe: args.includes("--observe"), yes: args.includes("--yes") };
}

/** A single forward confirmation, never a deployment or a mutation replay. */
export async function executeUploadConfirmation(input, io) {
  await io.acquireLock();
  let captureMayBeActive = false;
  let phase = "prepare";
  try {
    const context = await io.prepare(input);
    const data = { contextSha256: context.contextSha256 };
    if (input.observe) {
      const events = await io.events();
      const strict = events.find((e) => e.type === "strict-passed" && e.data.contextSha256 === context.contextSha256);
      const intent = events.find((e) => e.type === "capture-intent" && e.data.contextSha256 === context.contextSha256);
      assert.ok(context.attempted && strict && intent, "observe_evidence_incomplete");
      assertReleaseVerification({ status: "all-passed", ...strict.data.proof });
      captureMayBeActive = true;
    } else {
      assert.equal(context.attempted, false, "confirmation_already_attempted");
      await io.snapshot();
      await io.captureBefore();
      await io.append("strict-intent", data);
      phase = "strict";
      const proof = await io.verifyStrict();
      assertReleaseVerification({ status: "all-passed", ...proof });
      await io.append("strict-passed", { ...data, proof });
      await io.snapshot();
      await io.captureBefore();
      phase = "capture-intent";
      await io.append("capture-intent", data);
      captureMayBeActive = true;
      phase = "capture-insert";
      await io.insertCapture();
      await io.append("capture-acknowledged", data);
    }
    phase = "capture-readback";
    await io.captureAfter();
    await io.snapshot();
    phase = "seal";
    return await io.seal();
  } catch (error) {
    await io.append("failed", { phase, captureMayBeActive, code: "CONFIRMATION_INCOMPLETE" });
    throw error;
  } finally {
    await io.releaseLock();
  }
}
