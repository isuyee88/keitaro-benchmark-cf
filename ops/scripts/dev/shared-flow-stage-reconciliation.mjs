import assert from "node:assert/strict";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { assertNoSymlink, canonical, digest, HASH, readSafeBytes } from "./local-upload-confirmation-evidence.mjs";

export const RUN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const SHA = /^[a-f0-9]{40}$/;
export const RECONCILIATION = "create-flow-f.reconciliation.json";
export const RECONCILIATION_RAW = "create-flow-f.reconciliation-raw.json";
const STEP = "create-flow-f";
const ORIGINALS = [
  "run.json",
  "create-offer.pending.json",
  "create-offer.done.json",
  "create-campaign-a.pending.json",
  "create-campaign-a.done.json",
  "create-campaign-b.pending.json",
  "create-campaign-b.done.json",
  `${STEP}.pending.json`,
];
const OPERATOR = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const id = (value) => /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value));
const timestamp = (value) =>
  typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{1,3}Z$/.test(value) ? Date.parse(value) : NaN;
const same = (a, b) => canonical(a) === canonical(b);
const parse = (bytes) => JSON.parse(bytes.toString("utf8"));

export function readObservation(path) {
  assertNoSymlink(path);
  const stat = lstatSync(path);
  assert.ok(stat.isFile() && stat.size <= 1024 * 1024, "reconciliation_file");
  return readSafeBytes(path);
}

function exactQueries(name, flow, campaign, other, offer) {
  // These are matched as evidence text and never executed by the reconciliation command.
  return [
    `SELECT id,name,campaign_id,state,offer_id,schema_revision,runtime_revision FROM flows WHERE name='${name}'`,
    `SELECT campaign_id,flow_id,weight,position,is_default,state,collect_clicks FROM campaign_flows WHERE flow_id='${flow}'`,
    `SELECT flow_id,landing_id,offer_id,weight,position FROM flow_schema_rows WHERE flow_id=${flow}`,
    `SELECT flow_id,offer_id,weight,position FROM flow_offer_pool WHERE flow_id=${flow}`,
    `SELECT flow_id,landing_id,weight,position FROM flow_landing_pool WHERE flow_id=${flow}`,
    `SELECT request_id,flow_id,created_at,json_extract(response_json,'$.ok') AS response_ok,json_extract(response_json,'$.row.id') AS response_id,json_extract(response_json,'$.row.name') AS response_name,json_extract(response_json,'$.row.offer_id') AS response_offer_id FROM flow_creation_receipts WHERE flow_id=${flow}`,
    `SELECT id,name,state FROM campaigns WHERE id IN (${campaign},${other})`,
    `SELECT id,name FROM offers WHERE id=${offer}`,
    `SELECT campaign_id,generation,published_generation,suppressed,published_at FROM flow_campaign_publications WHERE campaign_id IN ('${campaign}','${other}')`,
  ];
}

export function verifyObservation(
  directory,
  { runId, bytes, expectedEvidenceSha256, confirmedBy, confirmedAt, verifyTree },
) {
  assert.ok(
    RUN.test(runId) && OPERATOR.test(confirmedBy) && HASH.test(expectedEvidenceSha256),
    "reconciliation_inputs",
  );
  assert.ok(bytes.length <= 1024 * 1024 && digest(bytes) === expectedEvidenceSha256, "reconciliation_digest");
  const names = readdirSync(directory);
  assert.ok(
    names.filter((name) => /\.(pending|done)\.json$/.test(name)).every((name) => ORIGINALS.includes(name)),
    "reconciliation_journal_shape",
  );
  const files = Object.fromEntries(ORIGINALS.map((name) => [name, readObservation(join(directory, name))]));
  const originalFiles = Object.fromEntries(Object.entries(files).map(([name, data]) => [name, digest(data)]));
  const run = parse(files["run.json"]);
  const pending = parse(files[`${STEP}.pending.json`]);
  const raw = parse(bytes);
  assert.ok(
    run.runId === runId && SHA.test(run.head) && SHA.test(run.tree) && verifyTree(run.head) === run.tree,
    "reconciliation_source",
  );
  const observed = timestamp(raw.observedAt);
  const started = timestamp(pending.startedAt);
  assert.ok(
    timestamp(run.startedAt) <= started && started <= observed && observed <= timestamp(confirmedAt),
    "reconciliation_timing",
  );
  assert.ok(
    raw.version === 1 &&
      raw.kind === "read-only-interrupted-stage-observation" &&
      raw.runId === runId &&
      raw.sourceHead === run.head &&
      same(raw.originalFiles, originalFiles),
    "reconciliation_originals",
  );
  const prefix = `B2b-stage-${runId}`;
  const [offer, campaign, other] = [
    ["offer", "O"],
    ["campaign-a", "A"],
    ["campaign-b", "B"],
  ].map(([type, label]) => {
    const before = parse(files[`create-${type}.pending.json`]);
    const done = parse(files[`create-${type}.done.json`]);
    assert.ok(
      before.name === `${prefix} ${label}` &&
        timestamp(run.startedAt) <= timestamp(before.startedAt) &&
        timestamp(before.startedAt) <= started &&
        typeof done.id === "string" &&
        id(done.id),
      "reconciliation_predecessor",
    );
    return done.id;
  });
  const name = `${prefix} F`;
  assert.ok(
    campaign !== other && pending.name === name && pending.campaignId === campaign && pending.offerId === offer,
    "reconciliation_pending",
  );
  assert.ok(
    Array.isArray(raw.results) &&
      raw.results.length === 9 &&
      raw.results.every(
        (r) =>
          r?.success === true && r.meta?.changed_db === false && r.meta?.rows_written === 0 && Array.isArray(r.results),
      ),
    "reconciliation_read_only",
  );
  const [flows, links, schema, offerPool, landingPool, receipts, campaigns, offers, publications] = raw.results.map(
    (r) => r.results,
  );
  const row = flows[0];
  const flow = String(row?.id);
  assert.ok(
    flows.length === 1 &&
      id(flow) &&
      row.name === name &&
      row.campaign_id === campaign &&
      row.offer_id === offer &&
      row.state === "active" &&
      RUN.test(row.schema_revision) &&
      /^[a-f0-9]{32}$/.test(row.runtime_revision),
    "reconciliation_flow",
  );
  assert.ok(same(raw.queries, exactQueries(name, flow, campaign, other, offer)), "reconciliation_queries");
  assert.ok(
    same(links, [
      {
        campaign_id: campaign,
        flow_id: flow,
        weight: 100,
        position: 0,
        is_default: 0,
        state: "active",
        collect_clicks: 1,
      },
    ]) &&
      !schema.length &&
      !offerPool.length &&
      !landingPool.length,
    "reconciliation_direct_offer",
  );
  const receipt = receipts[0];
  const created = timestamp(receipt?.created_at);
  assert.ok(
    receipts.length === 1 &&
      RUN.test(receipt.request_id) &&
      String(receipt.flow_id) === flow &&
      receipt.response_ok === 1 &&
      receipt.response_id === flow &&
      receipt.response_name === name &&
      receipt.response_offer_id === offer &&
      started <= created &&
      created <= observed,
    "reconciliation_creation_receipt",
  );
  assert.ok(
    campaigns.length === 2 &&
      [
        [campaign, "A"],
        [other, "B"],
      ].every(([id, label]) =>
        campaigns.some((row) => String(row.id) === id && row.name === `${prefix} ${label}` && row.state === "inactive"),
      ) &&
      offers.length === 1 &&
      String(offers[0].id) === offer &&
      offers[0].name === `${prefix} O`,
    "reconciliation_synthetic_scope",
  );
  assert.ok(
    publications.length === 2 &&
      [campaign, other].every((id) =>
        publications.some((row) => {
          const published = timestamp(row.published_at);
          return (
            row.campaign_id === id &&
            Number.isSafeInteger(row.generation) &&
            row.generation > 0 &&
            row.generation === row.published_generation &&
            row.suppressed === 0 &&
            (id === campaign ? created : timestamp(run.startedAt)) <= published &&
            published <= observed
          );
        }),
      ),
    "reconciliation_publication",
  );
  return {
    version: 1,
    kind: "shared-flow-create-flow-reconciliation",
    runId,
    head: run.head,
    tree: run.tree,
    step: STEP,
    disposition: "committed-run-failed",
    runSha256: originalFiles["run.json"],
    pendingSha256: originalFiles[`${STEP}.pending.json`],
    evidenceSha256: expectedEvidenceSha256,
    flowId: flow,
    observedAt: raw.observedAt,
    confirmedAt,
    confirmedBy,
  };
}

export function hasValidObservation(directory, runId, verifyTree) {
  const seal = parse(readObservation(join(directory, RECONCILIATION)));
  const expected = verifyObservation(directory, {
    runId,
    bytes: readObservation(join(directory, RECONCILIATION_RAW)),
    expectedEvidenceSha256: seal.evidenceSha256,
    confirmedAt: seal.confirmedAt,
    confirmedBy: seal.confirmedBy,
    verifyTree,
  });
  return same(seal, expected);
}
