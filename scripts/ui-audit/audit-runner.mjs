import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import sharp from "sharp";

const artifactRoot = path.resolve("artifacts/ui-audit");
const runId = process.env.RUN_ID || "local";
const runNonce = crypto.randomUUID().slice(0, 8);
const crossPage = process.env.CROSS_PAGE === "true";
const r2Bucket = process.env.R2_BUCKET || "cf-agent-patrol-logs";
const r2PublicBase = (process.env.R2_PUBLIC_BASE_URL || "").replace(/\/$/, "");
const repo = process.env.REPO || "";
const dataMode = process.env.DATA_MODE || "remote";
const healthSummary = process.env.HEALTH_SUMMARY || "unknown";
const runUrl = process.env.RUN_URL || "";
const branchName = process.env.BRANCH_NAME || "";
const commitSha = (process.env.COMMIT_SHA || "").slice(0, 7);

const emailTo = (process.env.UI_AUDIT_EMAIL_TO || "suyee88@gmail.com").trim();
const emailFrom = (process.env.UI_AUDIT_EMAIL_FROM || "vox-github@isuyee.com").trim();
const emailFromName = (process.env.UI_AUDIT_EMAIL_FROM_NAME || "Vox UI Audit").trim();

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function makeTileHeaderSvg(width, height, labelText) {
  const safe = labelText.replace(/[<>&"]/g, "");
  return Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${width}" height="${height}" fill="#18181b"/>` +
      `<text x="16" y="24" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="bold" fill="#facc15">${safe}</text>` +
      `</svg>`,
  );
}

/**
 * Stitch 1..N screenshots into a clean labeled grid (16:10 tiles matching 1440x900 viewport).
 */
async function buildLabeledGrid(entries) {
  const isSingle = entries.length === 1;
  const cellW = isSingle ? 1280 : 900;
  const imgH = isSingle ? 800 : 562;
  const headerH = 36;
  const cellH = headerH + imgH;
  const cols = isSingle ? 1 : 2;
  const rows = Math.ceil(entries.length / cols);

  const composites = [];
  for (let i = 0; i < entries.length; i++) {
    const left = (i % cols) * cellW;
    const top = Math.floor(i / cols) * cellH;
    const headerSvg = makeTileHeaderSvg(cellW, headerH, entries[i].label);
    const resized = await sharp(entries[i].file)
      .resize(cellW, imgH, { fit: "contain", background: { r: 15, g: 23, b: 42, alpha: 1 } })
      .toBuffer();

    composites.push({ input: headerSvg, left, top });
    composites.push({ input: resized, left, top: top + headerH });
  }

  const base = sharp({
    create: {
      width: cols * cellW,
      height: rows * cellH,
      channels: 4,
      background: { r: 24, g: 24, b: 27, alpha: 1 },
    },
  }).composite(composites);

  const webp = await base.clone().webp({ quality: 80 }).toBuffer();
  const jpeg = await base.clone().jpeg({ quality: 80, mozjpeg: true }).toBuffer();
  return { webp, jpeg };
}

async function encodeSingleWebp(localFile, width = 1280) {
  return sharp(localFile)
    .resize({ width, withoutEnlargement: true })
    .webp({ quality: 78 })
    .toBuffer();
}

function uploadToR2ViaWrangler(buffer, key, tempPath, contentType = "image/webp") {
  fs.writeFileSync(tempPath, buffer);
  if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) {
    return { uploaded: false, key, url: null, r2Uri: `r2://${r2Bucket}/${key}`, error: "missing CLOUDFLARE_API_TOKEN/ACCOUNT_ID" };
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
      url: r2PublicBase ? `${r2PublicBase}/${key}` : null,
      r2Uri: `r2://${r2Bucket}/${key}`,
    };
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).slice(0, 300) : String(err?.message || err);
    return { uploaded: false, key, url: null, r2Uri: `r2://${r2Bucket}/${key}`, error: stderr };
  }
}

async function sendAuditEmail({ subject, text, html, attachments }) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) {
    return { sent: false, reason: "missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN" };
  }
  if (!emailTo) {
    return { sent: false, reason: "UI_AUDIT_EMAIL_TO is empty" };
  }

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/email/sending/send`;
  const basePayload = {
    to: emailTo,
    from: { address: emailFrom, name: emailFromName },
    subject,
    text,
    html,
    headers: {
      "X-Vox-Source": "ui-audit",
      "X-Vox-Run-Id": String(runId),
      "X-Vox-Repo": repo || "keitaro-benchmark-cf",
    },
  };

  async function postEmail(payload) {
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
      // keep raw
    }
    return { ok: res.ok && parsed?.success !== false, status: res.status, body: parsed || raw.slice(0, 400) };
  }

  // Attempt 1: send with JPEG collage attachments so user can copy/paste directly into Gemini Web
  if (attachments.length > 0) {
    const withAtt = await postEmail({ ...basePayload, attachments });
    if (withAtt.ok) {
      return { sent: true, withAttachments: true, attachmentCount: attachments.length, to: emailTo, response: withAtt.body };
    }
    console.warn("[ui-audit] Email with attachments failed, retrying without attachments:", withAtt.status, JSON.stringify(withAtt.body));
  }

  // Attempt 2: fallback without attachments (links to GitHub Actions Artifacts & R2 remain in body)
  const fallbackNote = "\n\n(注：图片附件因发送接口限制未内嵌，请直接从上方 GitHub Actions Artifacts 或 R2 目录下载拼图后粘贴至网页版 Gemini。)";
  const withoutAtt = await postEmail({
    ...basePayload,
    text: text + fallbackNote,
    html: html + `<p style="color:#b45309;font-size:12px;">注：图片附件因发送接口限制未内嵌，请直接从上方 GitHub Actions Artifacts 或 R2 目录下载拼图后粘贴至网页版 Gemini。</p>`,
  });
  return {
    sent: withoutAtt.ok,
    withAttachments: false,
    attachmentCount: 0,
    to: emailTo,
    status: withoutAtt.status,
    response: withoutAtt.body,
  };
}

if (!fs.existsSync(artifactRoot)) {
  console.log("No screenshots generated, exiting.");
  process.exit(0);
}

const modules = fs
  .readdirSync(artifactRoot)
  .filter((d) => fs.statSync(path.join(artifactRoot, d)).isDirectory())
  .sort();

const initialShotsForCross = [];
const emailAttachments = [];
const r2BasePrefix = `ui-audit/keitaro-benchmark-cf/${runId}-${runNonce}`;

const runSummary = {
  mode: "gemini-web-handoff",
  runId,
  runNonce,
  repo,
  branchName,
  commitSha,
  runUrl,
  dataMode,
  healthSummary,
  r2Bucket,
  r2Prefix: `r2://${r2Bucket}/${r2BasePrefix}/`,
  modules: [],
  crossPage: null,
  email: null,
};

for (const mod of modules) {
  const modDir = path.join(artifactRoot, mod);
  const pngs = fs.readdirSync(modDir).filter((f) => f.endsWith(".png")).sort();
  if (pngs.length === 0) continue;

  const stepEntries = [];
  const stepUploads = [];

  for (let i = 0; i < pngs.length; i++) {
    const file = pngs[i];
    const fullPath = path.join(modDir, file);
    if (file === "01_initial.png") {
      initialShotsForCross.push({ mod, file: fullPath, label: `[Tile ${initialShotsForCross.length + 1}] Module: ${mod}` });
    }
    const stepLabel = `[Step ${i + 1}] ${mod} / ${file.replace(/\.png$/, "")}`;
    stepEntries.push({ file: fullPath, label: stepLabel });

    const webpBuf = await encodeSingleWebp(fullPath);
    const webpName = file.replace(/\.png$/, ".webp");
    const r2Key = `${r2BasePrefix}/${mod}/${webpName}`;
    const up = uploadToR2ViaWrangler(webpBuf, r2Key, path.join(modDir, webpName), "image/webp");
    stepUploads.push({ file: webpName, ...up });
  }

  // Build single-module multi-step strip (WebP for R2 + JPEG for Gmail attachment)
  const strip = await buildLabeledGrid(stepEntries);
  const stripWebpPath = path.join(artifactRoot, `${mod}-strip.webp`);
  const stripJpgPath = path.join(artifactRoot, `${mod}-strip.jpg`);
  fs.writeFileSync(stripJpgPath, strip.jpeg);

  const stripUpload = uploadToR2ViaWrangler(
    strip.webp,
    `${r2BasePrefix}/${mod}/${mod}-strip.webp`,
    stripWebpPath,
    "image/webp",
  );

  emailAttachments.push({
    filename: `${mod}-strip.jpg`,
    type: "image/jpeg",
    content: strip.jpeg.toString("base64"),
    disposition: "attachment",
  });

  const telemetryPath = path.join(modDir, "telemetry.json");
  const telemetry = fs.existsSync(telemetryPath)
    ? JSON.parse(fs.readFileSync(telemetryPath, "utf8"))
    : { consoleErrors: [], pageErrors: [], failedApiRequests: [], steps: [] };

  runSummary.modules.push({
    module: mod,
    screenshots: stepUploads.length,
    r2Uploaded: stepUploads.filter((u) => u.uploaded).length,
    r2Folder: `r2://${r2Bucket}/${r2BasePrefix}/${mod}/`,
    stripFile: `${mod}-strip.jpg`,
    stripBytes: strip.jpeg.length,
    stripR2Uri: stripUpload.r2Uri,
    stripPublicUrl: stripUpload.url,
    steps: (telemetry.steps || []).map((s) => s.name),
    consoleErrorCount: (telemetry.consoleErrors || []).length,
    pageErrorCount: (telemetry.pageErrors || []).length,
    failedApiCount: (telemetry.failedApiRequests || []).length,
    telemetry,
  });
}

// Build cross-page consistency collage when 2+ modules captured
if ((crossPage || initialShotsForCross.length >= 2) && initialShotsForCross.length >= 2) {
  const collage = await buildLabeledGrid(initialShotsForCross);
  const collageWebpPath = path.join(artifactRoot, "cross-page-collage.webp");
  const collageJpgPath = path.join(artifactRoot, "cross-page-collage.jpg");
  fs.writeFileSync(collageJpgPath, collage.jpeg);

  const collageUpload = uploadToR2ViaWrangler(
    collage.webp,
    `${r2BasePrefix}/cross/cross-page-collage.webp`,
    collageWebpPath,
    "image/webp",
  );

  emailAttachments.push({
    filename: "cross-page-collage.jpg",
    type: "image/jpeg",
    content: collage.jpeg.toString("base64"),
    disposition: "attachment",
  });

  runSummary.crossPage = {
    modules: initialShotsForCross.map((e) => e.mod),
    collageFile: "cross-page-collage.jpg",
    collageBytes: collage.jpeg.length,
    r2Uploaded: collageUpload.uploaded,
    r2Uri: collageUpload.r2Uri,
    publicUrl: collageUpload.url,
  };
}

// Compose concise handoff email for Gemini Web visual review
const modNames = runSummary.modules.map((m) => m.module).join(", ") || "none";
const subject = `[UI-AUDIT] ${repo || "keitaro-benchmark-cf"} Run #${runId} (${modNames}) — 待网页版 Gemini 评审`;

const geminiPromptLine = `请按设计契约评审这些 UI Audit 拼图（Run ${runId}，分支 ${branchName || "feat/ui-audit-demo"} @ ${commitSha || "n/a"}），并通过 Modal Gemini MCP 读取该 Run 遥测后把评审报告分别写回对应模块 Issue。`;

const textLines = [
  `UI Audit 截图采集已完成（零 Workers AI，待网页版 Gemini 视觉评审）`,
  ``,
  `=== RUN SUMMARY ===`,
  `Repo: ${repo}`,
  `Branch / Commit: ${branchName} @ ${commitSha}`,
  `Run ID: ${runId}`,
  `Data Mode: ${dataMode} (/api/health: ${healthSummary})`,
  `Actions Run & Artifacts: ${runUrl}`,
  `R2 Archive Prefix: ${runSummary.r2Prefix}`,
  ``,
  `=== MODULE STRIPS (${runSummary.modules.length}) ===`,
  ...runSummary.modules.map(
    (m) =>
      `- ${m.module}: ${m.screenshots} steps (${m.steps.join(", ")}) | consoleErr=${m.consoleErrorCount}, pageErr=${m.pageErrorCount}, apiErr=${m.failedApiCount} | file=${m.stripFile} (${Math.round(m.stripBytes / 1024)}KB) | R2=${m.stripR2Uri}`,
  ),
  ...(runSummary.crossPage
    ? [
        ``,
        `=== CROSS-PAGE COLLAGE ===`,
        `- modules: ${runSummary.crossPage.modules.join(" vs ")} | file=${runSummary.crossPage.collageFile} (${Math.round(runSummary.crossPage.collageBytes / 1024)}KB) | R2=${runSummary.crossPage.r2Uri}`,
      ]
    : []),
  ``,
  `=== 下一步（3 秒交给网页版 Gemini）===`,
  `1. 复制或下载本邮件附件中的拼图（${emailAttachments.map((a) => a.filename).join(", ")}）`,
  `2. 粘贴到网页版 Gemini 对话框并发送下面这句提示词：`,
  geminiPromptLine,
];

const moduleRowsHtml = runSummary.modules
  .map(
    (m) =>
      `<tr>` +
      `<td style="padding:6px 8px;border:1px solid #e2e8f0;"><strong>${escapeHtml(m.module)}</strong></td>` +
      `<td style="padding:6px 8px;border:1px solid #e2e8f0;">${escapeHtml(m.steps.join(", "))}</td>` +
      `<td style="padding:6px 8px;border:1px solid #e2e8f0;">console:${m.consoleErrorCount} / page:${m.pageErrorCount} / api:${m.failedApiCount}</td>` +
      `<td style="padding:6px 8px;border:1px solid #e2e8f0;"><code>${escapeHtml(m.stripFile)}</code> (${Math.round(m.stripBytes / 1024)}KB)</td>` +
      `</tr>`,
  )
  .join("");

const htmlBody = `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:720px;margin:0 auto;color:#0f172a;">
  <div style="background:#0f172a;color:#f8fafc;padding:16px 20px;border-radius:8px 8px 0 0;">
    <div style="font-size:12px;color:#94a3b8;">UI Audit Handoff &bull; Zero-API-Key Mode (Gemini Web)</div>
    <h2 style="margin:6px 0 0;font-size:18px;">Run #${escapeHtml(runId)} — 模块：${escapeHtml(modNames)}</h2>
  </div>
  <div style="border:1px solid #cbd5e1;border-top:0;padding:18px 20px;border-radius:0 0 8px 8px;">
    <ul style="font-size:13px;line-height:1.7;padding-left:18px;margin-top:0;">
      <li><strong>分支 / 提交</strong>：<code>${escapeHtml(branchName)}</code> @ <code>${escapeHtml(commitSha)}</code></li>
      <li><strong>环境 / Health</strong>：<code>${escapeHtml(dataMode)}</code> (<code>${escapeHtml(healthSummary)}</code>)</li>
      <li><strong>R2 归档目录</strong>：<code>${escapeHtml(runSummary.r2Prefix)}</code></li>
      <li><strong>Actions Run</strong>：<a href="${escapeHtml(runUrl)}">${escapeHtml(runUrl)}</a></li>
    </ul>
    <table style="width:100%;border-collapse:collapse;font-size:13px;margin:14px 0;">
      <thead>
        <tr style="background:#f8fafc;">
          <th style="padding:6px 8px;border:1px solid #e2e8f0;text-align:left;">模块</th>
          <th style="padding:6px 8px;border:1px solid #e2e8f0;text-align:left;">交互步骤</th>
          <th style="padding:6px 8px;border:1px solid #e2e8f0;text-align:left;">遥测异常</th>
          <th style="padding:6px 8px;border:1px solid #e2e8f0;text-align:left;">附件拼图</th>
        </tr>
      </thead>
      <tbody>${moduleRowsHtml}</tbody>
    </table>
    ${
      runSummary.crossPage
        ? `<p style="font-size:13px;"><strong>跨页一致性拼图</strong>：<code>${escapeHtml(runSummary.crossPage.collageFile)}</code>（${escapeHtml(runSummary.crossPage.modules.join(" vs "))}，${Math.round(runSummary.crossPage.collageBytes / 1024)}KB）</p>`
        : ""
    }
    <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;padding:12px 14px;font-size:13px;margin-top:14px;">
      <strong>复制粘贴到网页版 Gemini 的指令（附本邮件拼图）：</strong><br/>
      <pre style="white-space:pre-wrap;margin:8px 0 0;font-family:monospace;color:#1e3a8a;">${escapeHtml(geminiPromptLine)}</pre>
    </div>
  </div>
</div>
`.trim();

runSummary.email = await sendAuditEmail({
  subject,
  text: textLines.join("\n"),
  html: htmlBody,
  attachments: emailAttachments,
});

const summaryPath = path.join(artifactRoot, "summary.json");
fs.writeFileSync(summaryPath, JSON.stringify(runSummary, null, 2));
uploadToR2ViaWrangler(
  Buffer.from(JSON.stringify(runSummary, null, 2), "utf8"),
  `${r2BasePrefix}/summary.json`,
  summaryPath,
  "application/json",
);

console.log("[ui-audit] summary:", JSON.stringify({ ...runSummary, modules: runSummary.modules.map(({ telemetry: _t, ...rest }) => rest) }, null, 2));
