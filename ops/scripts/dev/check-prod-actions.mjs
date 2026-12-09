#!/usr/bin/env node
// check-prod-actions.mjs —— 本机一键核验产线与 Actions 状态（#1098 阻塞自检）。
// 用法（PowerShell）： $env:HTTPS_PROXY='socks5h://127.0.0.1:7897'; node ops/scripts/dev/check-prod-actions.mjs
// 需要已登录 gh（keyring token）与 .dev.vars（ADMIN 凭据）。
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const root = process.cwd();
const gh = (a, jq) =>
  JSON.parse(
    execFileSync("gh", a.concat(jq ? ["--json", "all"] : []), {
      encoding: "utf8",
      maxBuffer: 20_000_000,
      shell: true,
    }).trim(),
  );
function run(cmd) {
  try {
    return execFileSync(cmd, { encoding: "utf8", shell: true, maxBuffer: 20_000_000 }).trim();
  } catch (e) {
    return "ERR";
  }
}
(async () => {
  // 1) Actions 最新 run 时间（阻塞判据）
  const runs = run('gh run list --limit 1 --json databaseId,createdAt,workflowName --jq ".[0]"');
  console.log("[Actions] newest run:", runs);
  // 2) #1099
  const pr = run('gh pr view 1099 --json state,mergeStateStatus --jq "{st:.state,mss:.mergeStateStatus}"');
  console.log("[PR 1099 ]", pr);
  // 3) 产线版本 + d7/clicks/s2s（需 .dev.vars admin 凭据）
  const vars = {};
  for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) vars[m[1]] = m[2];
  }
  const h = await fetch("https://p.isuyee.com/api/health", { signal: AbortSignal.timeout(20000) }).then((r) =>
    r.json(),
  );
  console.log(
    "[prod   ]",
    h.cloudflareVersion?.id.slice(0, 8),
    h.cloudflareVersion?.tag.slice(0, 16),
    h.cloudflareVersion?.timestamp,
  );
  const login = await fetch("https://p.isuyee.com/api/admin/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: vars.ADMIN_USERNAME, password: vars.ADMIN_PASSWORD }),
    signal: AbortSignal.timeout(25000),
  }).then((r) => r.json());
  const auth = { authorization: "Bearer " + login.token };
  const mm = await fetch("https://p.isuyee.com/api/admin/metrics/cache-hit", {
    headers: auth,
    signal: AbortSignal.timeout(30000),
  }).then((r) => r.json());
  console.log("[d7Zero ]", mm.d7Zero ? JSON.stringify(mm.d7Zero) : "(absent)");
  const c = await fetch("https://p.isuyee.com/api/admin/clicks?limit=40", {
    headers: auth,
    signal: AbortSignal.timeout(30000),
  }).then((r) => r.json());
  const wm = (c.rows || []).map((x) => x.workerMs);
  console.log(
    "[clicks ] n=",
    wm.length,
    "0=",
    wm.filter((x) => x === 0).length,
    "null=",
    wm.filter((x) => x == null).length,
    ">0=",
    wm.filter((x) => x > 0).length,
  );
  const s = await fetch("https://p.isuyee.com/api/admin/logs/s2s?limit=3", {
    headers: auth,
    signal: AbortSignal.timeout(30000),
  }).then((r) => r.json());
  console.log(
    "[s2s    ]",
    (s.rows || []).map((x) => (x.createdAt || "").slice(11, 19) + ":" + x.status + "/" + x.state).join(" | "),
  );
})();
