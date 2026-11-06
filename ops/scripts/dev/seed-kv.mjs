// seed-kv.mjs：向 LOCAL wrangler dev 的 KV 预置 offer 配置（M2 集成测试前置）。
// 用法：node ops/scripts/dev/seed-kv.mjs
// 依赖：先 `npx wrangler dev --local --port 8788`；本地 KV 走 `wrangler kv key put --local --binding`。
// offer-1 → alias `o1` → 目标 URL（仅服务端映射，token 只携 offerId 引用）。
// 注意：值必须经 `--path <file>` 落盘——若走 argv 传 JSON.stringify，shell 会剥掉双引号，
//       KV 里存成非合法 JSON（{offerId:offer-1,...}），worker JSON.parse 失败 → /c/* 全 404。
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const BINDING = "DOMAIN_CONFIG_CACHE";
// Windows 下 .cmd shim 不能经 execFileSync 直接 pass（EINVAL）；用 shell:true 走 .cmd
const WRANGLER = resolve("node_modules/.bin/wrangler.cmd");
const offer = {
  offerId: "offer-1",
  alias: "o1",
  url: "https://example.com/landing?src=", // 目标页（M4 接 real offer）
  campaignId: "camp-1",
};

function put(key, value) {
  // 值写临时 JSON 文件，`--path` 传文件路径（不带引号）→ 避免 shell 干扰内容。
  const dir = mkdtempSync(resolve(tmpdir(), "seed-kv-"));
  const file = resolve(dir, "value.json");
  writeFileSync(file, JSON.stringify(value), "utf8");
  try {
    execFileSync(
      WRANGLER,
      ["kv", "key", "put", "--local", "--binding", BINDING, key, "--path", file],
      { stdio: ["pipe", "pipe", "pipe"], encoding: "utf8", shell: true }, // Windows .cmd 需 shell
    );
    console.log(`[seed] put ok: ${key}`);
  } catch (e) {
    const msg = e?.stderr || e?.message || "";
    console.error(`[seed] FAILED: ${key} — ${msg}`);
    process.exit(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

put(`offer:${offer.offerId}`, offer);
console.log("[seed] done");
