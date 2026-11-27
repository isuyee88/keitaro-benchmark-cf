import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as asn from "./reader-floor-asn-contract.mjs";

test("ASN runs reserve distinct directories and preserve historical evidence", () => {
  const dir = mkdtempSync(join(tmpdir(), "reader-asn-"));
  const history = join(dir, "asn-contract");
  mkdirSync(history);
  writeFileSync(join(history, "asn-contract.json"), "historic");
  const first = asn.reserveAsnDirectory(dir);
  const second = asn.reserveAsnDirectory(dir);
  assert.match(first.path, /^asn-contract-[A-Za-z0-9]+$/);
  assert.notEqual(first.path, second.path);
  assert.equal(first.output, join(dir, first.path));
  assert.equal(readFileSync(join(history, "asn-contract.json"), "utf8"), "historic");
});

test("ASN collector rejects a different well-formed account before reading installed source or KV", async () => {
  const outputDirectory = mkdtempSync(join(tmpdir(), "reader-asn-"));
  await assert.rejects(
    () => asn.collectAsnContract({ installedRoot: outputDirectory, outputDirectory, accountId: "a".repeat(32) }),
    /account mismatch/i,
  );
});
