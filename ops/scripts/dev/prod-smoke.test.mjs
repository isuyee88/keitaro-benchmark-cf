import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { encodeUuidToOutboundSubId } from "../../../src/lib/crockford-base32.ts";
const smoke = await import("./prod-smoke.mjs").catch(() => ({}));
const base = "https://tracker.example";
const fixture = { campaignId: "14", flowId: "29", offerId: "18", expectedLocationOrigin: "https://offer.example" };
const issuedClickId = "11111111-1111-4111-8111-111111111111";
const actualClickId = "a4b9bec9-2cf5-4422-bf13-8bdd456b44e9";
const shortSubId = encodeUuidToOutboundSubId(actualClickId);
function token(patch = {}) {
  const payload = JSON.stringify({
    campaignId: "14",
    flowId: "29",
    offerId: "18",
    landingId: "",
    variant: "",
    clickId: "a4b9bec9-2cf5-4422-bf13-8bdd456b44e9",
    issuedAt: new Date().toISOString(),
    ...patch,
  });
  return `${createHmac("sha256", "test-signing-key").update(payload).digest().subarray(0, 16).toString("base64url")}.${Buffer.from(payload).toString("base64url")}`;
}
function destination(clickId = actualClickId) {
  return `https://offer.example/target?subid=${encodeUuidToOutboundSubId(clickId)}`;
}
function rig(overrides = {}) {
  const calls = [];
  const request = async (path, init = {}, tries) => {
    calls.push({ path, init, tries });
    if (path === "/api/admin/offers/18")
      return new Response(
        JSON.stringify({
          ok: true,
          row: {
            id: "18",
            status: "active",
            archived_at: null,
            url: "https://offer.example/target",
            ...overrides.offer,
          },
        }),
        { status: overrides.offerStatus ?? 200 },
      );
    if (path === "/api/admin/flows/29")
      return new Response(
        JSON.stringify({
          ok: true,
          row: {
            id: "29",
            campaign_id: "14",
            offer_id: "18",
            state: "active",
            archived_at: null,
            landing_id: null,
            direct_url: null,
            action_type: null,
            landing_offer_mode: "paired",
            offer_selection: "before_click",
            schema_rows: [],
            offer_pool: [],
            landing_pool: [],
            ...overrides.flow,
          },
        }),
        { status: overrides.flowStatus ?? 200 },
      );
    if (path === "/api/admin/tracking-links")
      return new Response(
        JSON.stringify({
          ok: true,
          campaignId: "14",
          offerId: "18",
          campaignState: "active",
          url: base + "/c/" + token({ clickId: issuedClickId }),
          ...overrides.body,
        }),
        { status: overrides.preflightStatus ?? 200 },
      );
    return new Response(null, {
      status: overrides.clickStatus ?? 302,
      headers: { location: overrides.location ?? destination() },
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
  assert.equal(f.calls.length, 4);
  assert.ok(f.calls.slice(0, 3).every((call) => call.init.headers.authorization === "Bearer auth-secret"));
  assert.deepEqual(JSON.parse(f.calls[2].init.body), { campaignId: "14", flowId: "29", offerId: "18" });
  assert.equal(f.calls[3].tries, 1);
  assert.equal(f.calls[3].init.redirect, "manual");
  assert.equal(f.calls[3].init.headers.authorization, undefined);
  assert.doesNotMatch(JSON.stringify(result), /secret-token|auth-secret|sensitive/);
});
for (const [name, patch] of [
  ["missing fixture object", { preflightStatus: 404 }],
  ["inactive campaign", { body: { campaignState: "inactive" } }],
  ["different campaign", { body: { campaignId: "15" } }],
  ["cross-origin token URL", { body: { url: "https://evil.example/c/token" } }],
  ["malformed token URL", { body: { url: "not-a-url" } }],
  ["invalid issued attribution", { body: { url: base + "/c/" + token({ flowId: "30", clickId: issuedClickId }) } }],
]) {
  test(`refuses ${name} before emitting a click`, async () => {
    assert.equal(typeof smoke.verifyConfiguredClick, "function");
    const f = rig(patch);
    const result = await smoke.verifyConfiguredClick(f.options);
    assert.equal(result.ok, false);
    assert.ok(!f.calls.some((call) => call.path.startsWith("/c/")));
  });
}

for (const [name, patch] of [
  ["paused Offer", { offer: { status: "inactive" } }],
  ["archived Offer", { offer: { archived_at: "2026-01-01" } }],
  ["missing Offer", { offerStatus: 404 }],
  ["paused Flow", { flow: { state: "inactive" } }],
  ["archived Flow", { flow: { archived_at: "2026-01-01" } }],
  ["missing Flow", { flowStatus: 404 }],
  ["cross-Campaign Flow", { flow: { campaign_id: "15" } }],
  ["different top-level Offer on the same origin", { flow: { offer_id: "19" } }],
  ["missing top-level Offer", { flow: { offer_id: null } }],
  ["different schema-row Offer", { flow: { schema_rows: [{ offer_id: "19", landing_id: null, weight: 100 }] } }],
  ["ambiguous schema weights", { flow: { schema_rows: [{ offer_id: "18", weight: "invalid" }] } }],
  ["null schema row", { flow: { schema_rows: [null] } }],
  ["missing schema rows", { flow: { schema_rows: null } }],
  ["independent schema", { flow: { landing_offer_mode: "independent" } }],
  ["Offer pool", { flow: { offer_pool: [{ offer_id: "19", weight: 100 }] } }],
  ["landing pool", { flow: { landing_pool: [{ landing_id: "7", weight: 100 }] } }],
  ["landing target", { flow: { landing_id: "7" } }],
  ["schema landing target", { flow: { schema_rows: [{ offer_id: "18", landing_id: "7", weight: 100 }] } }],
  ["direct URL", { flow: { direct_url: "https://offer.example/another" } }],
  ["action schema", { flow: { action_type: "show_404" } }],
  ["delayed Offer selection", { flow: { offer_selection: "after_click" } }],
  ["destination origin mismatch", { offer: { url: "https://another.example/target" } }],
  ["custom token placeholder", { offer: { url: "https://offer.example/{click_id}" } }],
])
  test(`rejects ${name} before emitting a click`, async () => {
    const f = rig(patch);
    assert.equal((await smoke.verifyConfiguredClick(f.options)).ok, false);
    assert.ok(!f.calls.some((call) => call.path.startsWith("/c/")));
  });

test("paired rows may use the same Offer or fall back to it", async () => {
  const f = rig({
    flow: {
      schema_rows: [
        { offer_id: "18", landing_id: null, weight: 70 },
        { offer_id: null, landing_id: null, weight: 30 },
        { offer_id: "19", landing_id: null, weight: 0 },
      ],
    },
  });
  assert.equal((await smoke.verifyConfiguredClick(f.options)).ok, true);
});

for (const [name, location] of [
  ["missing click reference", "https://offer.example/target"],
  ["truncated click reference", `https://offer.example/target?subid=${shortSubId.slice(0, 25)}`],
  ["overlong click reference", `https://offer.example/target?subid=${shortSubId}0`],
  ["Crockford-excluded character in click reference", `https://offer.example/target?subid=${"U".repeat(26)}`],
  ["separator in click reference", `https://offer.example/target?subid=${"A".repeat(25)}-`],
  ["duplicate click reference", destination() + "&subid=" + shortSubId],
  ["reused link issuance ID", destination(issuedClickId)],
])
  test(`detects ${name} in the single click response`, async () => {
    const f = rig({ location });
    const result = await smoke.verifyConfiguredClick(f.options);
    assert.equal(result.ok, false);
    assert.equal(f.calls.filter((call) => call.path.startsWith("/c/")).length, 1);
    assert.ok(!JSON.stringify(result).includes(location));
  });

test("a landing fixture is refused before sending requests", async () => {
  const f = rig();
  const result = await smoke.verifyConfiguredClick({ ...f.options, fixture: { ...fixture, landingId: "7" } });
  assert.equal(result.ok, false);
  assert.equal(f.calls.length, 0);
});

test("an uncertain click is not retried and diagnostics never expose its token", async () => {
  const f = rig();
  let clicks = 0;
  const request = async (path, init, tries) => {
    if (path.startsWith("/c/")) {
      clicks++;
      assert.equal(tries, 1);
      throw new Error(`Network error ${path} auth-secret`);
    }
    return f.options.request(path, init, tries);
  };
  const result = await smoke.verifyConfiguredClick({ ...f.options, request });
  assert.equal(result.ok, false);
  assert.equal(clicks, 1);
  assert.doesNotMatch(JSON.stringify(result), /auth-secret|\/c\//);
});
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
