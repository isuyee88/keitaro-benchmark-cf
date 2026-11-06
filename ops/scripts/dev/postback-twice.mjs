// postback-twice.mjs —— T04 回传端点集成：本轮只跑「校验失败路径」（坏 key/conversionId → 4xx）。
// 同 conversion_id 第 2 次 changes=0 的 ON CONFLICT 幂等由 vitest mock-D1 层实证（M4 建表后真实复核）。
import { execFileSync } from "node:child_process";

// —— 内联 HMAC 签 ——
const SECRET = "local-click-secret-A-rand-8f3a2c1e";
const POSTBACK_KEY = "local-postback-key-rand-5c1a7b2d"; // .dev.vars
const enc = new TextEncoder();
const b64url = (bytes) => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return Buffer.from(bin, "binary").toString("base64url");
};
async function sign(payload) {
  const key = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(JSON.stringify(payload)));
  return `${b64url(new Uint8Array(sig.slice(0, 16)))}.${b64url(Buffer.from(JSON.stringify(payload)))}`;
}

const BASE = process.env.CLICK_BASE || "http://localhost:8787";

async function post(body, key) {
  const r = await fetch(`${BASE}/api/postback`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-postback-key": key },
    body: JSON.stringify(body),
  });
  return r.status;
}

async function main() {
  const clickToken = await sign({
    clickId: `pb-${Date.now()}`,
    campaignId: "camp-1",
    offerId: "offer-1",
    flowId: "flow-1",
    landingId: "landing-1",
    variant: "v1",
    issuedAt: new Date().toISOString(),
  });

  // 1) 坏 key → 401
  const s401 = await post({ clickId: clickToken, conversionId: "c1" }, "wrong-key");
  // 2) 结构缺 conversionId → 400
  const s400 = await post({ clickId: clickToken }, POSTBACK_KEY);
  // 3) 伪造 clickId → 422
  const s422 = await post({ clickId: "not-a-token", conversionId: "c1" }, POSTBACK_KEY);

  console.log(`[postback-twice] 401=${s401} 400=${s400} 422=${s422}`);
  const ok = s401 === 401 && s400 === 400 && s422 === 422;
  console.log(`[postback-twice] ${ok ? "PASS" : "FAIL"} → 校验失败路径按预期拦截`);
  process.exitCode = ok ? 0 : 1; // 同理：退出码而非 process.exit，规避 Windows libuv 断言
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
