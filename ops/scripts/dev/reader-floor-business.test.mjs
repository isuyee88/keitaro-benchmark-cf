import test from "node:test";
import assert from "node:assert/strict";
import { sanitize, clickIdentity, cacheSources } from "./reader-floor-business.mjs";
test("secrets are recursively redacted while evidence IDs remain exact", () => {
  assert.deepEqual(
    sanitize({ token: "secret", nested: { authorization: "Bearer secret", key: "secret", clickId: "id" } }),
    { token: "[redacted]", nested: { authorization: "[redacted]", key: "[redacted]", clickId: "id" } },
  );
});
test("short reference decodes and destination must stay at the synthetic offer", () => {
  const good = "https://example.com/reader-floor?subid=4VG8Y5XHQZ8D0AEYKG2JKC26FR";
  assert.equal(clickIdentity(good).clickId, "9b823c5e-c6ff-4340-a77a-7014a6c119f8");
  for (const bad of [
    good + "&subid=duplicate",
    good.replace("example.com", "evil.example"),
    good.replace("4VG8Y5XHQZ8D0AEYKG2JKC26FR", "ZZZZZZZZZZZZZZZZZZZZZZZZZZ"),
  ])
    assert.throws(() => clickIdentity(bad));
});
test("cache source evidence distinguishes D1 from valid warm states", () => {
  assert.deepEqual(cacheSources("worker;dur=1, cfg-src:cache;dur=0, cap-src:d1;dur=0"), {
    config: "cache",
    capacity: "d1",
    d1From: "cap-src:d1",
  });
  assert.deepEqual(cacheSources("cfg-src:d1;dur=0, cap-src:none;dur=0"), {
    config: "d1",
    capacity: "none",
    d1From: "cfg-src:d1",
  });
  assert.throws(() => cacheSources("worker;dur=1"));
  assert.throws(() => cacheSources("cfg-src:cache;dur=0, cfg-src:kv;dur=0, cap-src:d1;dur=0"));
});
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as business from "./reader-floor-business.mjs";

test("credential failure releases the acquired lock and an existing lock is preserved", async () => {
  const dir = mkdtempSync(join(tmpdir(), "reader-business-"));
  const options = { output: dir, credentialsFile: join(dir, "missing"), installedRoot: dir };
  const lock = join(dir, "collector.lock");
  await assert.rejects(() => business.collect(options), /credential file/i);
  assert.equal(existsSync(lock), false);
  writeFileSync(lock, "owned");
  await assert.rejects(() => business.collect(options), /EEXIST/);
  assert.equal(readFileSync(lock, "utf8"), "owned");
});

const original = {
  method: "POST",
  origin: "https://p.isuyee.com",
  path: "/api/admin/offers",
  body: { name: "rf-case-offer", payout: 0 },
};
const observedAt = "2026-11-27T07:06:46.820Z";
function legacyEvidence(dir, request = original) {
  const filename = "create-offers.json";
  const bytes = Buffer.from(
    JSON.stringify({ request, observedAt, response: { status: 201, body: { row: { id: "124" } } } }),
  );
  writeFileSync(join(dir, filename), bytes);
  return {
    status: "complete",
    path: filename,
    file: filename,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}
test("legacy journal reuse binds raw method, origin, path, body and filename and preserves original time", () => {
  const dir = mkdtempSync(join(tmpdir(), "reader-legacy-"));
  const prior = legacyEvidence(dir);
  const before = readFileSync(join(dir, prior.file));
  const reused = business.reuseObservation(dir, "create-offers", prior, original);
  assert.equal(reused.observedAt, observedAt);
  assert.equal(reused.response.body.row.id, "124");
  assert.deepEqual(readFileSync(join(dir, prior.file)), before);
  for (const changed of [
    { method: "GET" },
    { origin: "https://invalid.example" },
    { path: "/api/admin/campaigns" },
    { body: { name: "rf-other-offer", payout: 0 } },
    { body: undefined },
  ]) {
    assert.throws(
      () => business.reuseObservation(dir, "create-offers", prior, { ...original, ...changed }),
      /request mismatch/i,
    );
  }
  assert.throws(
    () => business.reuseObservation(dir, "create-offers", { ...prior, file: "../create-offers.json" }, original),
    /manifest/i,
  );
  assert.throws(
    () => business.reuseObservation(dir, "create-offers", { ...prior, requestHash: "0".repeat(64) }, original),
    /request mismatch/i,
  );
});

test("pending or modified raw writes cannot be resumed", () => {
  const dir = mkdtempSync(join(tmpdir(), "reader-uncertain-"));
  assert.throws(() => business.reuseObservation(dir, "create-offers", { status: "pending" }, original), /reconcile/i);
  const prior = legacyEvidence(dir);
  for (const altered of [
    { ...prior, bytes: prior.bytes + 1 },
    { ...prior, sha256: "a".repeat(64) },
  ]) {
    assert.throws(() => business.reuseObservation(dir, "create-offers", altered, original), /hash mismatch/i);
  }
});

test("collector pins the account before requests and leaves no stale lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "reader-account-"));
  const credentialsFile = join(dir, "credentials");
  writeFileSync(credentialsFile, "ADMIN_USERNAME=test\nADMIN_PASSWORD=password-test\nPOSTBACK_KEY=postback-test\n");
  await assert.rejects(
    () => business.collect({ output: dir, credentialsFile, installedRoot: dir, accountId: "a".repeat(32) }),
    /account mismatch/i,
  );
  assert.equal(existsSync(join(dir, "collector.lock")), false);
});

test("new raw is exclusive and omits credentials and arbitrary redirect locations", () => {
  const dir = mkdtempSync(join(tmpdir(), "reader-raw-"));
  const record = {
    headers: {
      location: "https://arbitrary.example/?token=sensitive-value",
      authorization: "sensitive-value",
      cookie: "sensitive-value",
    },
    body: { apiToken: "sensitive-value", postback_key: "sensitive-value", clickId: "id" },
  };
  const bytes = business.writeObservation(join(dir, "raw.json"), business.sanitize(record, ["sensitive-value"]));
  assert.doesNotMatch(bytes.toString(), /sensitive-value|arbitrary\.example/);
  assert.match(bytes.toString(), /"clickId": "id"/);
  if (process.platform !== "win32") assert.equal(statSync(join(dir, "raw.json")).mode & 0o777, 0o600);
  assert.throws(() => business.writeObservation(join(dir, "raw.json"), {}), /EEXIST/);
});

test("synthetic click location permits only one subid and at most one cost=0", () => {
  const good = "https://example.com/reader-floor?subid=4VG8Y5XHQZ8D0AEYKG2JKC26FR";
  assert.deepEqual(clickIdentity(good + "&cost=0"), clickIdentity(good));
  for (const suffix of ["&cost=1", "&cost=0&cost=0", "&cost=", "&token=unexpected", "&x=1"])
    assert.throws(() => clickIdentity(good + suffix));
});
