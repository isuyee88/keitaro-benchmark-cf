import test from "node:test";
import assert from "node:assert/strict";
const module = await import("./shared-flow-stage-transport.mjs").catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND") return {};
  throw error;
});
const base = "http://127.0.0.1:8816";
const write = { method: "PUT", path: "/api/admin/campaigns/51", body: '{"state":"active"}' };
function fixture() {
  const calls = [];
  const transport = module.createJourneyTransport(base, async (...args) => {
    calls.push(args);
    return new Response("{}");
  });
  return { calls, transport };
}
test("Node transport denies every unjournaled mutation including a tracked GET", async () => {
  for (const [path, method] of [
    ["/api/admin/offers", "POST"],
    ["/api/admin/flows/62", "DELETE"],
    ["/c/44", "GET"],
    ["/api/postback", "GET"],
  ]) {
    const { calls, transport } = fixture();
    await assert.rejects(transport.request(base + path, { method }), /journey_request_scope/);
    assert.equal(calls.length, 0);
    assert.throws(() => transport.assertClean(), /journey_request_scope/);
  }
});
test("Node write permission is exact and single use before awaiting transport", async () => {
  const { calls, transport } = fixture();
  await transport.withWrite(write, () => transport.request(base + write.path, write));
  assert.equal(calls.length, 1);
  transport.assertClean();
  await assert.rejects(
    transport.withWrite(write, async () => {
      await transport.request(base + write.path, write);
      await transport.request(base + write.path, write);
    }),
    /journey_request_scope/,
  );
  assert.equal(calls.length, 2);
});
test("Node transport rejects scope, payload, origin and redirect changes before network I/O", async () => {
  for (const [url, options] of [
    [base + "/api/admin/campaigns/43", write],
    [base + write.path + "?extra=1", write],
    ["https://elsewhere.test" + write.path, write],
    [base + write.path, { ...write, body: '{"state":"inactive"}' }],
    [base + write.path, { ...write, redirect: "follow" }],
  ]) {
    const { calls, transport } = fixture();
    await assert.rejects(
      transport.withWrite(write, () => transport.request(url, options)),
      /journey_request_scope/,
    );
    assert.equal(calls.length, 0);
  }
});
test("Readback remains available and failed scopes cannot leak permission", async () => {
  const { calls, transport } = fixture();
  await transport.request(base + "/api/admin/clicks?campaign_id=51");
  await assert.rejects(
    transport.withWrite(write, async () => {
      throw Error("interrupted");
    }),
    /interrupted/,
  );
  await assert.rejects(transport.request(base + write.path, write), /journey_request_scope/);
  assert.equal(calls.length, 1);
});
