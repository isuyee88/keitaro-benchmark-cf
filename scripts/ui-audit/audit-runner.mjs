import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import sharp from "sharp";

const auditModule = (process.env.AUDIT_MODULE || "dashboard").trim().toLowerCase();
const artifactRoot = path.resolve("artifacts/ui-audit", auditModule);
const runId = process.env.RUN_ID || "local";
const runNonce = crypto.randomUUID().slice(0, 8);
const r2Bucket = process.env.R2_BUCKET || "cf-agent-patrol-logs";
const r2ProxyWorker = (process.env.UI_AUDIT_R2_PROXY_WORKER || "ui-audit-r2-proxy").trim();
const r2PublicBase = (process.env.R2_PUBLIC_BASE_URL || "https://ui-audit-r2-proxy.suyee88.workers.dev").replace(
  /\/$/,
  "",
);
const repo = process.env.REPO || "isuyee88/keitaro-benchmark-cf";
const dataMode = process.env.DATA_MODE || "remote";
const healthSummary = process.env.HEALTH_SUMMARY || "unknown";
const runUrl = process.env.RUN_URL || "";
const branchName = process.env.BRANCH_NAME || "";
const commitSha = (process.env.COMMIT_SHA || "").slice(0, 7);

const emailTo = (process.env.UI_AUDIT_EMAIL_TO || "liujiandan2019@gmail.com").trim();
const emailFrom = (process.env.UI_AUDIT_EMAIL_FROM || "vox-github@isuyee.com").trim();
const emailFromName = (process.env.UI_AUDIT_EMAIL_FROM_NAME || "Vox UI Audit").trim();

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function readLighthouseSummary() {
  const lhPath = path.join(artifactRoot, "lighthouse.json");
  if (!fs.existsSync(lhPath)) return null;
  try {
    const lh = JSON.parse(fs.readFileSync(lhPath, "utf8"));
    const score = (cat) =>
      typeof lh?.categories?.[cat]?.score === "number" ? Math.round(lh.categories[cat].score * 100) : null;
    const lcpMs = lh?.audits?.["largest-contentful-paint"]?.numericValue;
    const cls = lh?.audits?.["cumulative-layout-shift"]?.numericValue;
    return {
      performance: score("performance"),
      accessibility: score("accessibility"),
      bestPractices: score("best-practices"),
      lcpMs: typeof lcpMs === "number" ? Math.round(lcpMs) : null,
      cls: typeof cls === "number" ? Number(cls.toFixed(3)) : null,
    };
  } catch {
    return null;
  }
}

function makeBannerSvg(width, height, leftText, rightText, hasWarn) {
  const safeLeft = leftText.replace(/[<>&"]/g, "");
  const safeRight = rightText.replace(/[<>&"]/g, "");
  const bg = hasWarn ? "#450a0a" : "#0f172a";
  const accent = hasWarn ? "#fca5a5" : "#facc15";
  return Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${width}" height="${height}" fill="${bg}"/>` +
      `<text x="14" y="21" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="bold" fill="${accent}">${safeLeft}</text>` +
      `<text x="${width - 14}" y="21" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" fill="#cbd5e1">${safeRight}</text>` +
      `</svg>`,
  );
}

/**
 * Add a 32px self-identifying header bar and encode crisp full-width WebP (no downscale blur).
 */
async function stampAndEncodeWebp(localPngPath, { leftText, rightText, hasWarn }) {
  const meta = await sharp(localPngPath).metadata();
  const width = meta.width || 1440;
  const height = meta.height || 900;
  const bannerH = 32;
  const bannerSvg = makeBannerSvg(width, bannerH, leftText, rightText, hasWarn);
  const rawImg = await sharp(localPngPath).toBuffer();

  return sharp({
    create: {
      width,
      height: height + bannerH,
      channels: 4,
      background: { r: 15, g: 23, b: 42, alpha: 1 },
    },
  })
    .composite([
      { input: bannerSvg, left: 0, top: 0 },
      { input: rawImg, left: 0, top: bannerH },
    ])
    .webp({ quality: 82 })
    .toBuffer();
}

async function ensureR2ProxyReachable() {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const healthUrl = `${r2PublicBase}/health`;

  async function checkHealth() {
    try {
      const res = await fetch(healthUrl, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const json = await res.json().catch(() => null);
        if (json?.ok === true) return { ok: true, status: res.status };
      }
      return { ok: false, status: res.status };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  let status = await checkHealth();
  if (status.ok) return { ...status, enabledNow: false };

  // Enable workers.dev subdomain automatically if using *.workers.dev
  if (accountId && token && r2PublicBase.includes(".workers.dev")) {
    try {
      const subRes = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${r2ProxyWorker}/subdomain`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ enabled: true }),
        },
      );
      console.log(`[ui-audit] Enabled workers.dev subdomain for ${r2ProxyWorker}: HTTP ${subRes.status}`);
      await new Promise((r) => setTimeout(r, 2500));
      status = await checkHealth();
      return { ...status, enabledNow: true };
    } catch (err) {
      return { ok: false, enabledNow: false, error: String(err?.message || err) };
    }
  }
  return { ...status, enabledNow: false };
}

function uploadToR2ViaWrangler(buffer, key, tempPath, contentType = "image/webp") {
  fs.writeFileSync(tempPath, buffer);
  if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) {
    return { uploaded: false, key, url: null, r2Uri: `r2://${r2Bucket}/${key}`, error: "missing CF credentials" };
  }
  try {
    execFileSync(
      "npx",
      [
        "wrangler",
        "r2",
        "object",
        "put",
        `${r2Bucket}/${key}`,
        "--file",
        tempPath,
        "--content-type",
        contentType,
        "--remote",
      ],
      { stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 },
    );
    return {
      uploaded: true,
      key,
      url: `${r2PublicBase}/${key}`,
      r2Uri: `r2://${r2Bucket}/${key}`,
    };
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).slice(0, 300) : String(err?.message || err);
    return { uploaded: false, key, url: null, r2Uri: `r2://${r2Bucket}/${key}`, error: stderr };
  }
}

async function sendThreadedLinkEmail({ subject, text, html, threadId, partNumber, totalParts }) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) {
    return { sent: false, reason: "missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN" };
  }

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/email/sending/send`;
  const payload = {
    to: emailTo,
    from: { address: emailFrom, name: emailFromName },
    subject,
    text,
    html,
    headers: {
      "In-Reply-To": threadId,
      References: threadId,
      "X-Vox-Source": "ui-audit",
      "X-Vox-Module": auditModule,
      "X-Vox-Part": `${partNumber}/${totalParts}`,
      "X-Vox-Run-Id": String(runId),
    },
  };

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const raw = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // raw fallback
  }
  return {
    sent: res.ok && parsed?.success !== false,
    status: res.status,
    to: emailTo,
    messageId: parsed?.result?.message_id || null,
    response: parsed || raw.slice(0, 300),
  };
}

if (!fs.existsSync(artifactRoot)) {
  console.log(`No artifacts found under ${artifactRoot}, exiting.`);
  process.exit(0);
}

const proxyHealth = await ensureR2ProxyReachable();
console.log("[ui-audit] R2 proxy health:", JSON.stringify(proxyHealth));

const lighthouseSummary = readLighthouseSummary();
if (lighthouseSummary) {
  console.log("[ui-audit] Lighthouse summary:", JSON.stringify(lighthouseSummary));
}

const partDirs = fs
  .readdirSync(artifactRoot)
  .filter((d) => d.startsWith("part-") && fs.statSync(path.join(artifactRoot, d)).isDirectory())
  .sort();

const r2BasePrefix = `ui-audit/keitaro-benchmark-cf/${auditModule}/${runId}-${runNonce}`;
const threadId = `<ui-audit-${auditModule}-${runId}@isuyee.com>`;

const runSummary = {
  mode: "pure-link-multipart-email",
  module: auditModule,
  runId,
  runNonce,
  repo,
  branchName,
  commitSha,
  runUrl,
  dataMode,
  healthSummary,
  lighthouse: lighthouseSummary,
  r2Bucket,
  r2PublicBase,
  r2ProxyHealth: proxyHealth,
  r2Prefix: `r2://${r2Bucket}/${r2BasePrefix}/`,
  totalParts: partDirs.length,
  totalScreenshots: 0,
  totalWarnings: 0,
  totalA11yViolations: 0,
  parts: [],
};

for (const partDirName of partDirs) {
  const partDir = path.join(artifactRoot, partDirName);
  const manifestPath = path.join(partDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) continue;

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const partNum = manifest.partNumber;
  const totalParts = manifest.totalParts || partDirs.length;
  const uploadedSteps = [];

  for (const step of manifest.steps || []) {
    const pngPath = path.join(partDir, step.file);
    if (!fs.existsSync(pngPath)) continue;

    const a11yCount = step.probe?.a11yViolations?.length || 0;
    const warnCount =
      (step.probe?.warnings?.length || 0) +
      (step.consoleErrors?.length || 0) +
      (step.pageErrors?.length || 0) +
      (step.failedApiRequests?.length || 0);

    const vp = step.probe?.viewport ? `${step.probe.viewport.width}x${step.probe.viewport.height}` : "1440x900";
    const leftText = `[${auditModule} | Part ${partNum}/${totalParts} | #${String(step.index).padStart(2, "0")}] ${step.slug}`;
    const rightText = `${vp} | y=${step.probe?.scrollY ?? 0} | ${warnCount > 0 ? `WARN:${warnCount}` : "DOM:OK"}`;

    const webpBuf = await stampAndEncodeWebp(pngPath, {
      leftText,
      rightText,
      hasWarn: warnCount > 0,
    });
    const webpFile = step.file.replace(/\.png$/, ".webp");
    const r2Key = `${r2BasePrefix}/${partDirName}/${webpFile}`;
    const uploadRes = uploadToR2ViaWrangler(webpBuf, r2Key, path.join(partDir, webpFile), "image/webp");

    uploadedSteps.push({
      ...step,
      webpFile,
      bytes: webpBuf.length,
      url: uploadRes.url,
      r2Uri: uploadRes.r2Uri,
      uploaded: uploadRes.uploaded,
      warnCount,
      a11yCount,
    });
    runSummary.totalScreenshots += 1;
    runSummary.totalWarnings += warnCount;
    runSummary.totalA11yViolations += a11yCount;
  }

  const partWarnings = uploadedSteps.reduce((acc, s) => acc + s.warnCount, 0);
  const statusBadge = partWarnings === 0 ? "PASS" : `WARN(${partWarnings})`;
  const subject = `[UI-AUDIT][${auditModule}][Part ${partNum}/${totalParts}][${statusBadge}] ${manifest.partTitle} (Run #${runId})`;

  const lhText = lighthouseSummary
    ? `Lighthouse: Perf=${lighthouseSummary.performance ?? "n/a"}, A11y=${lighthouseSummary.accessibility ?? "n/a"}, BP=${lighthouseSummary.bestPractices ?? "n/a"}, LCP=${lighthouseSummary.lcpMs ?? "n/a"}ms, CLS=${lighthouseSummary.cls ?? "n/a"}`
    : null;

  const geminiPrompt = [
    `请按设计契约评审模块 ${auditModule} Part ${partNum}/${totalParts}（${manifest.partTitle}，Run ${runId}，共 ${uploadedSteps.length} 张图）：`,
    `1. 反假绿灯核验：逐图核对 theme/lang/scrollY/侧栏状态是否真实生效，明确区分「产品 UI 缺陷」与「审计脚本缺陷」。`,
    `2. 历史高频回归核查：重点检查暗黑模式刺眼白斑（#1676）、移动端 <24px 触控热区与横向溢出（#1541）、浮层/下拉裁切（#1545）、中英文混排（#1549）、数值列排序与侧栏互斥（#1651）、以及表单/编辑器动作闭环（如保存/取消/破坏性二次确认 #1836）。`,
    `3. 结合 WCAG AA 探针与 Lighthouse 指标，输出 P0–P3 分级清单与 web/src 具体文件修改点，并通过 Modal Gemini MCP 回写到模块 Issue（ui-audit:${auditModule}）。`,
  ].join("\n");

  const textLines = [
    `模块 ${auditModule} — Part ${partNum}/${totalParts}：${manifest.partTitle}`,
    `审查焦点：${manifest.focus}`,
    ``,
    `=== RUN METADATA ===`,
    `Repo: ${repo} | Branch: ${branchName} @ ${commitSha}`,
    `Data Mode: ${dataMode} (/api/health: ${healthSummary})`,
    ...(lhText ? [lhText] : []),
    `DOM/WCAG/Console/API Warnings in this Part: ${partWarnings}`,
    `R2 Directory: r2://${r2Bucket}/${r2BasePrefix}/${partDirName}/`,
    `Actions Run: ${runUrl}`,
    ``,
    `=== SCREENSHOT LINKS (${uploadedSteps.length}) ===`,
    ...uploadedSteps.map((s) => {
      const p = s.probe || {};
      const warnStr =
        s.warnCount > 0
          ? ` ⚠️ [${[
              ...(p.warnings || []),
              ...(s.consoleErrors || []).map((e) => `console:${e.slice(0, 80)}`),
              ...(s.pageErrors || []).map((e) => `pageerror:${e.slice(0, 80)}`),
              ...(s.failedApiRequests || []).map((r) => `api:${r.status}`),
            ].join("; ")}]`
          : " ✅ DOM/WCAG/Console/API OK";
      return `${String(s.index).padStart(2, "0")}. ${s.title} (${p.viewport?.width || 1440}x${p.viewport?.height || 900}, y=${p.scrollY ?? 0}, theme=${p.theme || "?"}, lang=${p.lang || "?"}, a11y=${s.a11yCount})${warnStr}\n    URL: ${s.url || s.r2Uri}`;
    }),
    ``,
    `=== GEMINI WEB REVIEW PROMPT ===`,
    geminiPrompt,
  ];

  const cardsHtml = uploadedSteps
    .map((s) => {
      const p = s.probe || {};
      const badgeColor = s.warnCount > 0 ? "#dc2626" : "#16a34a";
      const badgeText = s.warnCount > 0 ? `WARN (${s.warnCount})` : "DOM OK";
      const warningsHtml =
        s.warnCount > 0
          ? `<div style="margin-top:6px;padding:6px 8px;background:#fef2f2;border:1px solid #fecaca;border-radius:4px;color:#991b1b;font-size:12px;">${escapeHtml(
              [
                ...(p.warnings || []),
                ...(s.consoleErrors || []).map((e) => `console: ${e.slice(0, 120)}`),
                ...(s.pageErrors || []).map((e) => `pageerror: ${e.slice(0, 120)}`),
                ...(s.failedApiRequests || []).map((r) => `API ${r.status}: ${r.url}`),
              ].join(" | "),
            )}</div>`
          : "";
      const imgBlock = s.url
        ? `<a href="${escapeHtml(s.url)}" target="_blank" style="display:block;margin-top:8px;"><img src="${escapeHtml(s.url)}" alt="${escapeHtml(s.slug)}" style="max-width:100%;height:auto;border:1px solid #cbd5e1;border-radius:6px;display:block;"/></a>`
        : "";
      return `
        <div style="border:1px solid #e2e8f0;border-radius:8px;padding:12px;margin-bottom:14px;background:#ffffff;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong style="font-size:14px;color:#0f172a;">#${String(s.index).padStart(2, "0")} ${escapeHtml(s.title)}</strong>
            <span style="background:${badgeColor};color:#fff;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;">${badgeText}</span>
          </div>
          <div style="font-size:12px;color:#475569;margin-top:4px;">
            视口: ${p.viewport?.width || 1440}x${p.viewport?.height || 900} &bull;
            滚动: y=${p.scrollY ?? 0} &bull;
            主题/语言: ${escapeHtml(p.theme || "?")} / ${escapeHtml(p.lang || "?")} &bull;
            表格: ${p.visibleTables ?? 0} (可横滚 ${p.scrollableTables ?? 0}) &bull;
            溢出: ${p.pageHorizontalOverflowPx ?? 0}px &bull;
            WCAG: ${s.a11yCount} &bull;
            大小: ${Math.round(s.bytes / 1024)}KB
          </div>
          <div style="font-size:12px;margin-top:4px;word-break:break-all;">
            直链：<a href="${escapeHtml(s.url || "")}">${escapeHtml(s.url || s.r2Uri)}</a>
          </div>
          ${warningsHtml}
          ${imgBlock}
        </div>
      `;
    })
    .join("\n");

  const lhHtml = lhText
    ? `<div style="font-size:12px;color:#334155;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:6px;padding:6px 10px;margin-bottom:12px;">${escapeHtml(lhText)}</div>`
    : "";

  const htmlBody = `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:760px;margin:0 auto;color:#0f172a;">
  <div style="background:#0f172a;color:#f8fafc;padding:16px 20px;border-radius:8px 8px 0 0;">
    <div style="font-size:12px;color:#94a3b8;">UI Audit Pure-Link Report &bull; Module: ${escapeHtml(auditModule)} &bull; Part ${partNum}/${totalParts}</div>
    <h2 style="margin:6px 0 0;font-size:18px;">${escapeHtml(manifest.partTitle)} (${uploadedSteps.length} 张高清图)</h2>
  </div>
  <div style="border:1px solid #cbd5e1;border-top:0;padding:16px 20px;border-radius:0 0 8px 8px;background:#f8fafc;">
    <p style="margin:0 0 10px;font-size:13px;color:#334155;"><strong>审查焦点：</strong>${escapeHtml(manifest.focus)}</p>
    <div style="font-size:12px;color:#475569;margin-bottom:12px;">
      分支：<code>${escapeHtml(branchName)}@${escapeHtml(commitSha)}</code> &bull;
      环境：<code>${escapeHtml(dataMode)}</code> (<code>${escapeHtml(healthSummary)}</code>) &bull;
      <a href="${escapeHtml(runUrl)}">Actions Run #${escapeHtml(runId)}</a>
    </div>
    ${lhHtml}
    ${cardsHtml}
    <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;padding:12px 14px;font-size:12px;">
      <strong>交给网页版 Gemini 评审指令：</strong>
      <pre style="white-space:pre-wrap;margin:6px 0 0;font-family:monospace;color:#1e3a8a;">${escapeHtml(geminiPrompt)}</pre>
    </div>
  </div>
</div>
`.trim();

  const emailRes = await sendThreadedLinkEmail({
    subject,
    text: textLines.join("\n"),
    html: htmlBody,
    threadId,
    partNumber: partNum,
    totalParts,
  });

  runSummary.parts.push({
    partKey: partDirName,
    partNumber: partNum,
    partTitle: manifest.partTitle,
    screenshots: uploadedSteps.length,
    r2Uploaded: uploadedSteps.filter((s) => s.uploaded).length,
    warnings: partWarnings,
    a11yViolations: uploadedSteps.reduce((acc, s) => acc + s.a11yCount, 0),
    emailSent: emailRes.sent,
    emailMessageId: emailRes.messageId,
    steps: uploadedSteps.map((s) => ({
      index: s.index,
      slug: s.slug,
      title: s.title,
      url: s.url,
      warnCount: s.warnCount,
      a11yCount: s.a11yCount,
      warnings: s.probe?.warnings || [],
    })),
  });

  // Slight pause between emails to preserve Gmail thread ordering
  await new Promise((r) => setTimeout(r, 800));
}

const summaryPath = path.join(artifactRoot, "summary.json");
const summaryJson = JSON.stringify(runSummary, null, 2);
fs.writeFileSync(summaryPath, summaryJson);
const summaryUp = uploadToR2ViaWrangler(
  Buffer.from(summaryJson, "utf8"),
  `${r2BasePrefix}/summary.json`,
  summaryPath,
  "application/json",
);
runSummary.summaryUrl = summaryUp.url;
fs.writeFileSync(summaryPath, JSON.stringify(runSummary, null, 2));

console.log(
  "[ui-audit] summary:",
  JSON.stringify(
    {
      ...runSummary,
      parts: runSummary.parts.map(({ steps: _s, ...rest }) => rest),
    },
    null,
    2,
  ),
);
