// smoke-click-flow.mjs —— 云端 flow 加权轮换冒烟（#11 关闭证据）。
// 向 prod /c/:token 发 N 次合成点击（无 flowId 绑定 → 走加权抽签），
// 按 302 Location 的 host 前缀统计两分支分配比例，断言 75% 份额偏差 ≤ 6%。
// 前置：prod KV 已 seed `flows:<campaignId>`（75/25 两 flow）+ 两分支 offer 键。
// 用法：node ops/scripts/dev/smoke-click-flow.mjs  （CLICK_SECRET 取自 .dev.vars；走代理）
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { ProxyAgent } from "undici";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../../..");

function loadClickSecret() {
  const dev = readFileSync(resolve(ROOT, ".dev.vars"), "utf8");
  const m = dev.match(/^CLICK_TOKEN_SECRET=([^\r\n]+)/m);
  if (!m) throw new Error(".dev.vars 无 CLICK_TOKEN_SECRET");
  return m[1];
}

const BASE = process.env.CLICK_BASE || "https://p.isuyee.com";
const SECRET = process.env.CLICK_SECRET || loadClickSecret();
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const N = Number(process.env.N || 400);
const CONC = Number(process.env.CONC || 40);
const CAMPAIGN = process.env.CAMPAIGN || "22c85cb0-7d92-48a3-a0f3-3866a2a9d71e"; // P2 Smoke Campaign（prod D1 已存在）
const TOKEN_OFFER = process.env.TOKEN_OFFER || "cb6af085-1b6b-4e51-add4-372ca1454321"; // P2 Smoke Offer
const BRANCH_A_PREFIX = process.env.BRANCH_A_PREFIX || "https://probe-a.example";
const BRANCH_B_PREFIX = process.env.BRANCH_B_PREFIX || "https://probe-b.example";

const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

const enc = new TextEncoder();
function b64url(bytes) {
  let b = "";
  for (const x of bytes) b += String.fromCharCode(x);
  return Buffer.from(b, "binary").toString("base64url");
}
async function hmacTrunc(secret, payload) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return new Uint8Array(sig.slice(0, 16));
}
async function signToken(payload, secret) {
  const canonical = JSON.stringify(
    Object.keys(payload)
      .sort()
      .reduce((o, k) => ((o[k] = payload[k]), o), {}),
  );
  const sig = await hmacTrunc(secret, canonical);
  return `${b64url(sig)}.${b64url(Buffer.from(canonical))}`;
}

async function main() {
  const h = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(15000), ...TXT });
  const hb = await h.json();
  console.log(`[smoke] health ${BASE} → ${h.status} env=${hb?.environment} db=${hb?.db}`);
  if (h.status !== 200) {
    process.exitCode = 1;
    return;
  }

  // 单个探针：先确认本地密钥能签出合法 token 且 /c 走通（2xx/3xx）→ 若 422 即密钥不符。
  const probePayload = {
    clickId: `smoke-probe-${Date.now()}`,
    campaignId: CAMPAIGN,
    offerId: TOKEN_OFFER,
    variant: "v1",
    issuedAt: new Date().toISOString(), // 无 flowId → 加权抽签
  };
  const probeToken = await signToken(probePayload, SECRET);
  const probe = await fetch(`${BASE}/c/${probeToken}`, {
    redirect: "manual",
    signal: AbortSignal.timeout(15000),
    headers: { "user-agent": "smoke-flow-bench" },
    ...TXT,
  });
  console.log(`[smoke] probe /c → ${probe.status} loc=${(probe.headers.get("location") || "-").slice(0, 40)}`);
  if (probe.status === 422) {
    console.error("[smoke] 422 → 本地密钥≠prod 密钥，无法签名冒烟，中止");
    process.exitCode = 2;
    return;
  }
  if (probe.status !== 302) {
    console.error(`[smoke] 非 302（${probe.status}）→ flow/offer 未连通，中止`);
    process.exitCode = 1;
    return;
  }

  // 正式采样
  let a = 0,
    b = 0,
    other = 0;
  const tokens = []; // 预生成 N 个不同 clickId token，避免同 clickId 指纹/DO 干扰
  for (let i = 0; i < N; i++) {
    tokens.push(
      await signToken(
        { ...probePayload, clickId: `smoke-${i}-${Date.now()}`, issuedAt: new Date().toISOString() },
        SECRET,
      ),
    );
  }
  let done = 0;
  const workers = Array.from({ length: Math.min(CONC, N) }, () =>
    (async () => {
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens.pop();
        if (!t || done >= N) break;
        try {
          const r = await fetch(`${BASE}/c/${t}`, {
            redirect: "manual",
            signal: AbortSignal.timeout(15000),
            headers: { "user-agent": "smoke-flow-bench" },
            ...TXT,
          });
          const loc = r.headers.get("location") || "";
          if (loc.startsWith(BRANCH_A_PREFIX)) a++;
          else if (loc.startsWith(BRANCH_B_PREFIX)) b++;
          else other++;
        } catch (e) {
          other++;
        }
        done++;
      }
    })(),
  );
  await Promise.all(workers);

  const fired = done,
    totalDecided = a + b;
  const shareA = totalDecided ? a / totalDecided : 0;
  const shareB = totalDecided ? b / totalDecided : 0;
  const ratio = process.env.SHARE_B_PCT === "75" ? shareB : shareA;
  const dev = Math.abs(ratio - 0.75);
  const ok = fired >= N && totalDecided >= N * 0.9 && dev <= 0.06;
  console.log(
    `[smoke] 分支A(75)=${a}/fired ${fired ? ((a / fired) * 100).toFixed(1) : "-"}%  分支B(25)=${b}  其他=${other}`,
  );
  console.log(
    `[smoke] weighted-share=${ratio.toFixed(3)}  |share-0.75|=${dev.toFixed(3)}  判据≤0.06 → ${ok ? "PASS" : "FAIL"}`,
  );
  console.log(`[smoke] n=${fired}/${N}  totalDecided=${totalDecided}`);
  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => {
  console.error("[smoke] fatal", e.message);
  process.exit(2);
});
