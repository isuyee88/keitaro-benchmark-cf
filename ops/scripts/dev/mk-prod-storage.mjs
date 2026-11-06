// mk-prod-storage.mjs —— 用真实 prod 管理员凭据签发浏览器会话（写入 tmp/prod-storage.json）。
// 用法：node ops/scripts/dev/mk-prod-storage.mjs
// 只从 .dev.vars 读 ADMIN_USERNAME/ADMIN_PASSWORD，向 https://p.isuyee.com 登录取短期 token，
// 不打印任何 secret 值；产物专供 e2e/prod-review.spec.ts 巡检真实 prod。
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { ProxyAgent } from "undici";

const BASE = "https://p.isuyee.com";
const PROXY = "http://127.0.0.1:7897";
const dispatcher = new ProxyAgent(PROXY);

const vars = {};
for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) vars[m[1]] = m[2];
}
if (!vars.ADMIN_USERNAME || !vars.ADMIN_PASSWORD) {
  console.error("[mk-prod-storage] 缺 ADMIN_USERNAME/ADMIN_PASSWORD（.dev.vars）");
  process.exit(2);
}

for (let i = 0; i < 3; i++) {
  try {
    const r = await fetch(`${BASE}/api/admin/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: vars.ADMIN_USERNAME, password: vars.ADMIN_PASSWORD }),
      dispatcher,
    });
    const b = await r.json().catch(() => null);
    const token = b?.token || b?.data?.token;
    if (!token) {
      console.error(`[mk-prod-storage] login ${r.status}`);
      process.exit(2);
    }
    mkdirSync("tmp", { recursive: true });
    writeFileSync(
      "tmp/prod-storage.json",
      JSON.stringify(
        { cookies: [], origins: [{ origin: BASE, localStorage: [{ name: "admin.token", value: token }] }] },
        null,
        2,
      ),
    );
    console.log(`[mk-prod-storage] OK token_len=${token.length} -> tmp/prod-storage.json`);
    process.exit(0);
  } catch (e) {
    if (i === 2) {
      console.error("[mk-prod-storage] fatal", e.message);
      process.exit(2);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}
