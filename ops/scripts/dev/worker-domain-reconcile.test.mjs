// worker-domain-reconcile.test.mjs —— 部署后 Custom Domain 对账（#373）测试。
// ops 目录的测试统一用 node:test（不是 vitest）。
import assert from "node:assert/strict";
import { test } from "node:test";

import { missingDomains, reconcileDomains } from "./worker-domain-reconcile.mjs";

const json = (result, status = 200) =>
  new Response(JSON.stringify({ success: status < 400, result, errors: [] }), {
    status,
    headers: { "content-type": "application/json" },
  });

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined });
    return handler(String(url), init);
  };
  return { fetchImpl, calls };
}

test("missingDomains: 大小写不敏感、去重、忽略空值", () => {
  assert.deepEqual(missingDomains(["A.example.com", "b.example.com", "a.example.com"], ["a.example.com"]), [
    "b.example.com",
  ]);
  assert.deepEqual(missingDomains(["", null, "x.example.com"], []), ["x.example.com"]);
  assert.deepEqual(missingDomains(["a.example.com"], ["A.EXAMPLE.COM"]), []);
});

test("reconcileDomains: 只对缺失域发集合级 PUT，带 zone_id 与 service", async () => {
  const { fetchImpl, calls } = fakeFetch((url, init) => {
    if ((init.method ?? "GET") === "GET") return json([{ hostname: "keep.example.com" }]);
    return json({ id: "dom-1" });
  });
  const result = await reconcileDomains({
    fetchImpl,
    token: "t",
    accountId: "acct",
    rows: [
      { hostname: "keep.example.com", cf_zone_id: "zone-1" },
      { hostname: "new.example.com", cf_zone_id: "zone-2" },
    ],
  });
  assert.deepEqual(result.missing, ["new.example.com"]);
  assert.deepEqual(result.attached, ["new.example.com"]);
  const put = calls.find((call) => call.method === "PUT");
  assert.match(put.url, /\/accounts\/acct\/workers\/domains/);
  assert.equal(put.body.hostname, "new.example.com");
  assert.equal(put.body.zone_id, "zone-2");
  assert.equal(put.body.environment, "production");
});

test("reconcileDomains: 单个域失败被记录，其它域继续", async () => {
  const { fetchImpl } = fakeFetch((url, init) => {
    if ((init.method ?? "GET") === "GET") return json([]);
    const body = JSON.parse(init.body);
    if (body.hostname === "bad.example.com")
      return new Response(JSON.stringify({ success: false, errors: [{ code: 10092, message: "invalid" }] }), {
        status: 400,
      });
    return json({ id: "ok" });
  });
  const result = await reconcileDomains({
    fetchImpl,
    token: "t",
    accountId: "acct",
    rows: [{ hostname: "bad.example.com" }, { hostname: "good.example.com" }],
  });
  assert.deepEqual(result.attached, ["good.example.com"]);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].error, /10092/);
});

test("reconcileDomains: 列域失败时抛出（不静默当空）", async () => {
  const { fetchImpl } = fakeFetch(
    () =>
      new Response(JSON.stringify({ success: false, errors: [{ code: 9109, message: "denied" }] }), { status: 403 }),
  );
  await assert.rejects(() => reconcileDomains({ fetchImpl, token: "t", accountId: "acct", rows: [] }), /9109/);
});
