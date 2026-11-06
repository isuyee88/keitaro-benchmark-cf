// rollup-verify.mjs —— M5 云端验收：触发汇总 → 看运行记录 → 历史范围读 D1。
// 用法：node ops/scripts/dev/rollup-verify.mjs [base]
//  - base 默认 https://p.isuyee.com；走代理（PROXY_URL 默认 127.0.0.1:7897）。
//  - 从 .dev.vars 读 ADMIN_USERNAME/ADMIN_PASSWORD（不打印值）。
// 动作：
//   1) 汇总最近 6 个完整小时 + 当前小时（当前小时只为造出可核对的数据；下一轮 Cron 会覆盖）；
//   2) GET /api/admin/rollup/status；
//   3) GET /api/report/range 读「昨天一整天」(UTC+8 日界) → 应 source=d1。
// 只读 + 汇总写 D1（幂等），不发 postback。
import { readFileSync } from "node:fs";
import { ProxyAgent } from "undici";

const BASE = process.argv[2] || process.env.CLICK_BASE || "https://p.isuyee.com";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

function loadVars() {
  const out = {};
  for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

async function req(path, init = {}, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      return await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(60000), ...init, ...TXT });
    } catch (e) {
      if (i === tries - 1) throw e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

const HOUR_MS = 3600_000;

function reportDayStart(ms) {
  const local = ms + 8 * HOUR_MS;
  return Math.floor(local / 86_400_000) * 86_400_000 - 8 * HOUR_MS;
}

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  console.log(`[rollup-verify] ${ok ? "✅" : "❌"} ${name} — ${detail}`);
}

async function main() {
  const vars = loadVars();
  if (!vars.ADMIN_USERNAME || !vars.ADMIN_PASSWORD) throw new Error(".dev.vars 缺 ADMIN_USERNAME/ADMIN_PASSWORD");

  const login = await req("/api/admin/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: vars.ADMIN_USERNAME, password: vars.ADMIN_PASSWORD }),
  });
  const lb = await login.json().catch(() => null);
  if (!lb?.token) throw new Error(`login failed: ${login.status}`);
  const AUTH = { authorization: `Bearer ${lb.token}` };
  console.log("[rollup-verify] login ok");

  // 1) 昨天一整天（UTC+8 日界）：24 个小时回填 → 用于随后的 D1 范围读
  const dayStart = reportDayStart(Date.now());
  const from = new Date(dayStart - 86_400_000).toISOString();
  const until = new Date(dayStart).toISOString();
  const back = await req(`/api/admin/rollup?hours=24&from_iso=${encodeURIComponent(from)}`, {
    method: "POST",
    headers: AUTH,
  });
  const bb = await back.json().catch(() => null);
  check(
    "backfill-yesterday",
    back.status === 200 && bb?.ok === true,
    `${from} → rows=${bb?.rows} failed=${bb?.failed}`,
  );

  // 2) 最近 6 个完整小时（今天 + 昨晚）
  const hist = await req("/api/admin/rollup?hours=6", { method: "POST", headers: AUTH });
  const hb = await hist.json().catch(() => null);
  check("rollup-6h", hist.status === 200 && hb?.ok === true, `rows=${hb?.rows} failed=${hb?.failed}`);

  // 3) 运行记录（24 + 6，去重后 ≥24）
  const st = await req("/api/admin/rollup/status", { headers: AUTH });
  const sb = await st.json().catch(() => null);
  const runs = sb?.runs ?? [];
  check(
    "rollup-status",
    st.status === 200 && runs.length >= 24 && runs.every((r) => r.ok),
    `runs=${runs.length} ok=${runs.filter((r) => r.ok).length}`,
  );

  // 4) 昨天一整天（UTC+8 日界）→ D1
  const r = await req(
    `/api/report/range?dim=country&since_iso=${encodeURIComponent(from)}&until_iso=${encodeURIComponent(until)}`,
    { headers: AUTH },
  );
  const rb = await r.json().catch(() => null);
  check(
    "range-d1-yesterday",
    r.status === 200 && rb?.source === "d1" && rb?.coverage?.complete === true,
    `source=${rb?.source} coverage=${JSON.stringify(rb?.coverage)} rows=${rb?.rows?.length}`,
  );

  const pass = results.every(Boolean);
  console.log(`[rollup-verify] ${pass ? "PASS" : "FAIL"} — ${results.filter(Boolean).length}/${results.length}`);
  process.exitCode = pass ? 0 : 1;
}

main().catch((e) => {
  console.error("[rollup-verify] fatal", e.message);
  process.exit(2);
});
