import test from "node:test";
import assert from "node:assert/strict";
const smoke = await import("./prod-smoke.mjs").catch(() => ({}));
const base = "https://tracker.example";
const fixture = { campaignId: "14", flowId: "29", offerId: "18", expectedLocationOrigin: "https://offer.example" };
function rig(overrides = {}) {
  const calls = [];
  const request = async (path, init = {}, tries) => {
    calls.push({ path, init, tries });
    if (path === "/api/admin/tracking-links")
      return new Response(
        JSON.stringify({
          ok: true,
          campaignId: "14",
          offerId: "18",
          campaignState: "active",
          url: base + "/c/secret-token",
          ...overrides.body,
        }),
        { status: overrides.preflightStatus ?? 200 },
      );
    return new Response(null, {
      status: overrides.clickStatus ?? 302,
      headers: { location: overrides.location ?? "https://offer.example/landing?secret=sensitive" },
    });
  };
  return { calls, options: { base, fixture, adminToken: "auth-secret", request } };
}
test("missing or malformed smoke fixture is explicit prerequisite failure", () => {
  assert.equal(typeof smoke.parseSmokeFixture, "function");
  for (const input of [
    null,
    {},
    { ...fixture, campaignId: "" },
    { ...fixture, expectedLocationOrigin: "https://user:password@offer.example" },
    { ...fixture, expectedLocationOrigin: "file:///etc/passwd" },
  ])
    assert.throws(() => smoke.parseSmokeFixture(input), /fixture/i);
  assert.deepEqual(smoke.parseSmokeFixture(fixture), fixture);
});
test("configured fixture obtains a real server-issued token then makes one click", async () => {
  assert.equal(typeof smoke.verifyConfiguredClick, "function");
  const f = rig();
  const result = await smoke.verifyConfiguredClick(f.options);
  assert.equal(result.ok, true);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { campaignId: "14", flowId: "29", offerId: "18" });
  assert.equal(f.calls[1].tries, 1);
  assert.equal(f.calls[1].init.redirect, "manual");
  assert.equal(f.calls[1].init.headers.authorization, undefined);
  assert.doesNotMatch(JSON.stringify(result), /secret-token|auth-secret|sensitive/);
});
for (const [name, patch] of [
  ["missing fixture object", { preflightStatus: 404 }],
  ["inactive campaign", { body: { campaignState: "inactive" } }],
  ["different campaign", { body: { campaignId: "15" } }],
  ["cross-origin token URL", { body: { url: "https://evil.example/c/token" } }],
]) {
  test(`refuses ${name} before emitting a click`, async () => {
    assert.equal(typeof smoke.verifyConfiguredClick, "function");
    const f = rig(patch);
    const result = await smoke.verifyConfiguredClick(f.options);
    assert.equal(result.ok, false);
    assert.equal(f.calls.length, 1);
  });
}
test("genuine routing errors and wrong destinations remain failures", async () => {
  assert.equal(typeof smoke.verifyConfiguredClick, "function");
  for (const patch of [{ clickStatus: 404 }, { location: "https://wrong.example" }])
    assert.equal((await smoke.verifyConfiguredClick(rig(patch).options)).ok, false);
});
test("missing authentication cannot be counted as a click pass", async () => {
  assert.equal(typeof smoke.verifyConfiguredClick, "function");
  const f = rig();
  const result = await smoke.verifyConfiguredClick({ ...f.options, adminToken: undefined });
  assert.equal(result.ok, false);
  assert.equal(f.calls.length, 0);
});
test("summary distinguishes all checks passed from partial verification", () => {
  assert.equal(typeof smoke.summarizeVerification, "function");
  assert.deepEqual(smoke.summarizeVerification([{ status: "pass" }, { status: "skip" }]), {
    status: "partial",
    passed: 1,
    failed: 0,
    skipped: 1,
  });
  assert.equal(smoke.summarizeVerification([{ status: "pass" }, { status: "fail" }]).status, "fail");
});
