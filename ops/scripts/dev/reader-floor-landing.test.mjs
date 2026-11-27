import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  captureSql,
  eventsSql,
  checkedCta,
  assertLandingEvidence,
  landingEvidenceReady,
  checkBrowserJournal,
} from "./reader-floor-landing.mjs";

test("only emitted independent v1 CTA at the fixed tracker is accepted", () => {
  const link = "https://p.isuyee.com/cta/cta1.abc.def";
  assert.equal(checkedCta(link), link);
  for (const bad of [
    link.replace("p.isuyee.com", "evil.example"),
    link + "?x=1",
    link + "#a",
    link.replace("cta1", "cta2"),
    "https://u:p@p.isuyee.com/cta/cta1.abc.def",
  ])
    assert.throws(() => checkedCta(bad));
});
test("scope SQL is fixed and event interpolation rejects non-identifiers", () => {
  assert.match(captureSql, /^SELECT /);
  assert.equal((captureSql.match(/\?/g) || []).length, 2);
  const scope = {
    campaignId: "43",
    flowId: "60",
    clickId: "79f18931-f2ea-42d6-afb3-78cb1d71f540",
    generation: "business:79f18931-f2ea-42d6-afb3-78cb1d71f540",
  };
  assert.match(eventsSql(scope), /FROM keitaro_progression_events/);
  for (const [key, value] of [
    ["campaignId", "43' OR 1=1"],
    ["flowId", "1;DELETE"],
    ["clickId", "oops"],
    ["generation", "probe:anything"],
  ])
    assert.throws(() => eventsSql({ ...scope, [key]: value }));
});
test("Landing evidence requires both raw events and matching attribution, not aggregate success", () => {
  const scope = {
    campaignId: "44",
    flowId: "61",
    offerId: "125",
    landingId: "17",
    clickId: "79f18931-f2ea-42d6-afb3-78cb1d71f540",
    generation: "business:79f18931-f2ea-42d6-afb3-78cb1d71f540",
    schemaRevision: "aaa",
  };
  const event = {
    schema: "progression.v1",
    campaignId: "44",
    flowId: "61",
    landingId: "17",
    clickId: scope.clickId,
    captureGeneration: scope.generation,
    flowSchemaRevision: "aaa",
    count: 1,
  };
  const events = [
    { ...event, kind: "landing_view", actualOfferId: "", fromLanding: 0, responseKind: "html" },
    { ...event, kind: "offer_visit", actualOfferId: "125", fromLanding: 1, responseKind: "http302" },
  ];
  const click = {
    campaignId: "44",
    flowId: "61",
    landingId: "17",
    offerId: "125",
    clickId: scope.clickId,
    context: { workerVersion: "08cf8f61-8845-44d9-a1cc-1bb5e7bb0fbc" },
  };
  const summary = {
    scope: { campaignId: "44", flowId: "61" },
    capture: { state: "available", generation: scope.generation },
    coverage: { complete: true },
    queryState: "ready",
    source: "ae",
    metrics: Object.fromEntries(
      ["lpViews", "lpClicks", "offerVisits"].map((k) => [k, { state: "available", value: 1 }]),
    ),
  };
  const observations = { scope, events, click, conversion: click, summary };
  assert.equal(landingEvidenceReady(observations), true);
  // Raw AE can already contain both events while the preceding summary only has the click.
  for (const key of ["lpViews", "offerVisits"]) {
    const intermediate = { ...summary, metrics: { ...summary.metrics, [key]: { state: "available", value: 0 } } };
    assert.equal(landingEvidenceReady({ ...observations, summary: intermediate }), false);
  }
  assert.doesNotThrow(() => assertLandingEvidence({ scope, events, click, conversion: click, summary }));
  assert.throws(() => assertLandingEvidence({ scope, events: events.slice(0, 1), click, conversion: click, summary }));
  assert.throws(() =>
    assertLandingEvidence({ scope, events, click, conversion: { ...click, landingId: "99" }, summary }),
  );
  assert.throws(() =>
    assertLandingEvidence({
      scope,
      events: events.map((e) => ({ ...e, captureGeneration: "probe:wrong" })),
      click,
      conversion: click,
      summary,
    }),
  );
});

test("a pending browser journey and unjournaled raw both require reconciliation", () => {
  const dir = mkdtempSync(join(tmpdir(), "reader-landing-"));
  assert.equal(checkBrowserJournal(dir), undefined);
  writeFileSync(join(dir, "landing-entry.json"), "{}");
  assert.throws(() => checkBrowserJournal(dir), /unjournaled.*reconcile/i);
  writeFileSync(join(dir, "landing-browser-journal.json"), '{"status":"pending"}');
  assert.throws(() => checkBrowserJournal(dir), /uncertain.*reconcile/i);
});
