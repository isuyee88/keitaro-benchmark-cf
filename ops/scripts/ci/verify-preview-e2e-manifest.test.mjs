import assert from "node:assert/strict";
import test from "node:test";
import { validatePreviewManifest } from "./verify-preview-e2e-manifest.mjs";

const required = ["object-fields.spec.ts", "object-line.spec.ts", "parity/states.spec.ts", "parity/user-tasks.spec.ts"];

function report(files) {
  return { suites: files.map((file) => ({ file, suites: [] })) };
}

test("accepts the complete Preview E2E manifest without Windows visual snapshots", () => {
  const result = validatePreviewManifest(report([...required, "crud.spec.ts"]));
  assert.deepEqual(result.files, [...required, "crud.spec.ts"].sort());
});

test("rejects a Playwright manifest that omits a nested parity suite", () => {
  assert.throws(
    () => validatePreviewManifest(report(required.filter((file) => file !== "parity/user-tasks.spec.ts"))),
    /parity\/user-tasks\.spec\.ts/,
  );
});

test("rejects Windows-only visual snapshots in the Preview manifest", () => {
  assert.throws(
    () => validatePreviewManifest(report([...required, "parity/visual.spec.ts"])),
    /parity\/visual\.spec\.ts/,
  );
});

test("rejects malformed Playwright reporter output", () => {
  assert.throws(() => validatePreviewManifest({}), /Playwright reporter manifest/);
});
