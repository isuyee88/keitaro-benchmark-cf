// deploy-retry.mjs —— 出站网络抖动期的部署重试护栏（2026-11-15 三次实战验证后转正入库）。
// 背景：TUN/代理双栈下 gh/Cloudflare API 间歇 EOF/fetch failed，pre-upload 失败与
// upload 结果不明必须区别对待——后者绝不盲目重发（runbook §6「没有证据时不得盲目重发」）。
//
// 安全边界：
//   - failedStep=upload 或归档含 upload 尝试（结果不明）→ 立即停止，转 confirm-upload 人工流程；
//   - pre-upload 网络失败（证据读取/migrate/snapshot/lifecycle-prepare 等）→ 安全重试；
//   - 「Local release failed before upload」且归档无 upload 痕迹 → 重试（失败无副作用）。
//
// 用法：node ops/scripts/dev/deploy-retry.mjs [maxAttempts=8]（间隔 120s，单次超时 30 分钟）。
// 需 CLOUDFLARE_API_TOKEN；PROXY_URL="" 可在 TUN 全局下切直连（see local-release.md）。
import { spawnSync } from "node:child_process";

const MAX = Number(process.argv[2] ?? 8);
const GAP_MS = 120_000;
if (!Number.isSafeInteger(MAX) || MAX < 1 || MAX > 12) throw new Error("maxAttempts must be 1..12");

for (let attempt = 1; attempt <= MAX; attempt++) {
  console.log(`[deploy-retry] attempt ${attempt}/${MAX} at ${new Date().toISOString()}`);
  const r = spawnSync("node", ["ops/run.mjs", "deploy", "prod", "--yes"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    windowsHide: true,
    timeout: 30 * 60_000,
  });
  const out = String(r.stdout ?? "") + String(r.stderr ?? "");
  console.log(out.split("\n").slice(-4).join("\n"));
  if (r.status === 0) {
    console.log("[deploy-retry] SUCCESS");
    break;
  }
  // 归档里 uploadAttempted=true（或 failedStep=upload）＝上传已尝试、结果不明 → 停止转人工。
  // 注意「Local release failed before upload」本身说明未尝试上传，属安全重试。
  const uploadAttempted = /"uploadAttempted":\s*true/.test(out) || /failedStep.{1,20}upload(?!"|,)/.test(out);
  const failedBeforeUpload = /failed before upload/.test(out);
  if (uploadAttempted && !failedBeforeUpload) {
    console.log("[deploy-retry] UPLOAD-ATTEMPTED with unproven result; STOP for confirm-upload flow");
    process.exit(2);
  }
  console.log("[deploy-retry] pre-upload failure (no side effects); retrying after gap");
  if (attempt < MAX) await new Promise((d) => setTimeout(d, GAP_MS));
}
