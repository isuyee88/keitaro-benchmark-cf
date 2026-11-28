import test from "node:test";
import assert from "node:assert/strict";
import { validateFixture, verifyHistory } from "./conversion-history-stage.mjs";

const fixture = {
  campaignId: "1",
  flowId: "2",
  offerId: "3",
  expectedLocationOrigin: "https://example.test",
  tokenParam: "subid",
};
test("fixture requires exact positive identities and a credential-free HTTPS target", () => {
  assert.deepEqual(validateFixture(fixture), fixture);
  for (const change of [
    { campaignId: "0" },
    { offerId: "x" },
    { expectedLocationOrigin: "https://user:secret@example.test" },
    { expectedLocationOrigin: "https://example.test/path" },
    { tokenParam: "a&key=oops" },
  ])
    assert.throws(() => validateFixture({ ...fixture, ...change }));
});
const observation = (id, from, to, source = "postback") => ({
  id,
  fromStatus: from === null ? null : "approved",
  fromConversionType: from,
  fromStatusRaw: from,
  toStatus: "approved",
  toConversionType: to,
  toStatusRaw: to,
  source,
  observedAt: "2026-11-28T00:00:00Z",
});
const history = {
  ok: true,
  conversionId: "tid",
  rows: [observation(2, "lead", "sale"), observation(1, null, "lead")],
  nextBeforeId: null,
};
test("history proves the exact transaction and ordered accepted transitions", () => {
  assert.equal(verifyHistory(history, "tid"), true);
});
test("wrong transaction or duplicate replay observation cannot pass", () => {
  assert.throws(() => verifyHistory({ ...history, conversionId: "other" }, "tid"));
  assert.throws(() => verifyHistory({ ...history, rows: [...history.rows, history.rows[1]] }, "tid"));
});
test("wrong source, missing timestamp or wrong prior state cannot pass", () => {
  for (const change of [{ source: "import" }, { observedAt: "invalid" }, { fromConversionType: "sale" }])
    assert.throws(() =>
      verifyHistory({ ...history, rows: [{ ...history.rows[0], ...change }, history.rows[1]] }, "tid"),
    );
});
