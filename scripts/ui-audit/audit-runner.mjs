import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import sharp from "sharp";

const artifactRoot = path.resolve("artifacts/ui-audit");
const runId = process.env.RUN_ID || "local";
const runNonce = crypto.randomUUID().slice(0, 8);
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function summarizeStepProbe(step) {
  const p = step.domProbe || {};
  const flags = [];
  if ((p.docOverflowX || 0) > 2) flags.push(`docOverflowX=${p.docOverflowX}px`);
  if ((p.clippedCellsCount || 0) > 0) flags.push(`clippedCells=${p.clippedCellsCount}`);
  if ((p.clippedButtonsCount || 0) > 0) flags.push(`clippedBtns=${p.clippedButtonsCount}`);
  const badDialogs = (p.dialogs || []).filter((d) => d.overflowViewport);
  if (badDialogs.length > 0) flags.push(`dialogOverflow=${badDialogs.length}`);
  if ((step.consoleErrorsDelta || []).length > 0) flags.push(`consoleErr=${step.consoleErrorsDelta.length}`);
  if ((step.pageErrorsDelta || []).length > 0) flags.push(`pageErr=${step.pageErrorsDelta.length}`);
  if ((step.failedApiDelta || []).length > 0) flags.push(`apiErr=${step.failedApiDelta.length}`);
  return {
    ok: flags.length === 0,
    badge: flags.length === 0 ? "DOM: OK" : `DOM: WARN (${flags.join(", ")})`,
    flags,
  };
}

function makeTopBannerSvg(width, height, text, isWarn) {
  const safe = text.replace(/[<>&"]/g, "");
  const bg = isWarn ? "#7f1d1d" : "#18181b";
  const fg = isWarn ? "#fecaca" : "#facc15";
  return Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${width}" height="${height}" fill="${bg}"/>` +
      `<text x="14" y="21" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="bold" fill="${fg}">${safe}</text>` +
      `</svg>`,
  );
}

/**
 * Stamp a 32px top metadata bar onto an individual screenshot without cropping the page content.
 */
async function encodeLabeledSingle(localFile, bannerText, isWarn) {
  const resized = await sharp(localFile)
    .resize({ width: 1280, withoutEnlargement: true })
    .toBuffer({ resolveWithObject: true });

  const imgW = resized.info.width;
  const imgH = resized.info.height;
  const headerH = 32;
  const banner = makeTopBannerSvg(imgW, headerH, bannerText, isWarn);

  const composed = sharp({
    create: {
      width: imgW,
      height: imgH + headerH,
      channels: 4,
      background: { r: 24, g: 24, b: 27, alpha: 1 },
    },
  }).composite([
    { input: banner, left: 0, top: 0 },
    { input: resized.data, left: 0, top: headerH },
  ]);

  const webp = await composed.clone().webp({ quality: 80 }).toBuffer();
  const jpeg = await composed.clone().jpeg({ quality: 80, mozjpeg: true }).toBuffer();
  return { webp, jpeg, width: imgW, height: imgH + headerH };
}

function uploadToR2ViaWrangler(buffer, key, tempPath, contentType = "image/webp") {
  fs.writeFileSync(tempPath, buffer);
  if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) {
    return {
      uploaded: false,
      key,
      url: null,
      r2Uri: `r2://${r2Bucket}/${key}`,
      error: "missing CLOUDFLARE_API_TOKEN/ACCOUNT_ID",
    };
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

async function sendPartEmail({ mod, partIndex, totalParts, subject, text, html, attachments }) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) {
    return { sent: false, reason: "missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN" };
  }
  if (!emailTo) {
    return { sent: false, reason: "UI_AUDIT_EMAIL_TO is empty" };
  }

  const senderDomain = emailFrom.includes("@") ? emailFrom.split("@")[1] : "isuyee.com";
  const threadId = `<ui-audit-${mod}-${runId}@${senderDomain}>`;
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/email/sending/send`;

  const basePayload = {
    to: emailTo,
    from: { address: emailFrom, name: emailFromName },
    subject,
    text,
    html,
    headers: {
      "In-Reply-To": threadId,
      References: threadId,
      "X-Vox-Source": "ui-audit",
      "X-Vox-Module": mod,
      "X-Vox-Part": `${partIndex}/${totalParts}`,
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

  if (attachments.length > 0) {
    const withAtt = await postEmail({ ...basePayload, attachments });
    if (withAtt.ok) {
      return {
        sent: true,
        withAttachments: true,
        attachmentCount: attachments.length,
        totalBytes: attachments.reduce((acc, a) => acc + Math.round((a.content.length * 3) / 4), 0),
        to: emailTo,
        messageId: withAtt.body?.result?.message_id || null,
      };
    }
    console.warn(
      `[ui-audit] Part ${partIndex}/${totalParts} email with attachments failed (${withAtt.status}), retrying without attachments:`,
      JSON.stringify(withAtt.body),
    );
  }

  const fallbackNote =
    "\n\n(注：本分卷图片附件因发送接口限制未内嵌，请直接从 GitHub Actions Artifacts 或 R2 目录下载本分卷高清图后粘贴至网页版 Gemini。)";
  const withoutAtt = await postEmail({
    ...basePayload,
    text: text + fallbackNote,
    html: html + `<p style="color:#b45309;font-size:12px;">注：本分卷图片附件因发送接口限制未内嵌，请直接从 GitHub Actions Artifacts 或 R2 目录下载本分卷高清图后粘贴至网页版 Gemini。</p>`,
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

const moduleDirs = fs
  .readdirSync(artifactRoot)
  .filter((d) => fs.statSync(path.join(artifactRoot, d)).isDirectory())
  .sort();

const runSummary = {
  mode: "gemini-web-multipart-handoff",
  runId,
  runNonce,
  repo,
  branchName,
  commitSha,
  runUrl,
  dataMode,
  healthSummary,
  r2Bucket,
  modules: [],
};

for (const mod of moduleDirs) {
  const modDir = path.join(artifactRoot, mod);
  const manifestPath = path.join(modDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) continue;

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const parts = Array.isArray(manifest.parts) ? manifest.parts : [];
  const totalParts = parts.length;
  const r2ModPrefix = `ui-audit/keitaro-benchmark-cf/${mod}/${runId}-${runNonce}`;

  const modResult = {
    module: mod,
    totalParts,
    totalScreenshots: 0,
    totalR2Uploaded: 0,
    r2Prefix: `r2://${r2Bucket}/${r2ModPrefix}/`,
    consoleErrorCount: (manifest.consoleErrors || []).length,
    pageErrorCount: (manifest.pageErrors || []).length,
    failedApiCount: (manifest.failedApiRequests || []).length,
    parts: [],
  };

  for (const part of parts) {
    const partDir = path.join(modDir, part.partId);
    const steps = Array.isArray(part.steps) ? part.steps : [];
    const attachments = [];
    const stepReports = [];
    let partR2Uploaded = 0;

    for (const step of steps) {
      const pngPath = path.join(partDir, step.file);
      if (!fs.existsSync(pngPath)) continue;

      const probeSummary = summarizeStepProbe(step);
      const vp = step.domProbe?.viewport ? `${step.domProbe.viewport.width}x${step.domProbe.viewport.height}` : "";
      const bannerText = `[${mod} | Part ${part.partIndex}/${totalParts} | ${step.file.replace(/\.png$/, "")} | ${vp} | ${probeSummary.badge}]`;

      const encoded = await encodeLabeledSingle(pngPath, bannerText, !probeSummary.ok);
      const webpName = step.file.replace(/\.png$/, ".webp");
      const jpgName = `p${part.partIndex}_${step.file.replace(/\.png$/, ".jpg")}`;

      const webpLocalPath = path.join(partDir, webpName);
      const jpgLocalPath = path.join(partDir, jpgName);
      fs.writeFileSync(jpgLocalPath, encoded.jpeg);

      const r2Key = `${r2ModPrefix}/${part.partId}/${webpName}`;
      const up = uploadToR2ViaWrangler(encoded.webp, r2Key, webpLocalPath, "image/webp");
      if (up.uploaded) partR2Uploaded += 1;

      attachments.push({
        filename: jpgName,
        type: "image/jpeg",
        content: encoded.jpeg.toString("base64"),
        disposition: "attachment",
      });

      stepReports.push({
        file: jpgName,
        name: step.name,
        note: step.note || "",
        bytes: encoded.jpeg.length,
        r2Uri: up.r2Uri,
        r2Uploaded: up.uploaded,
        probeOk: probeSummary.ok,
        probeBadge: probeSummary.badge,
        domProbe: step.domProbe,
      });
    }

    modResult.totalScreenshots += stepReports.length;
    modResult.totalR2Uploaded += partR2Uploaded;

    const warnCount = stepReports.filter((s) => !s.probeOk).length;
    const statusTag = warnCount > 0 ? `⚠️ DOM告警 ${warnCount}` : "✅ DOM正常";
    const subject = `[UI-AUDIT][${mod}][Part ${part.partIndex}/${totalParts}] Run #${runId} — ${part.partTitle} (${stepReports.length}图 | ${statusTag})`;
    const geminiPromptLine = `请按设计契约评审模块 ${mod} 的 Part ${part.partIndex}/${totalParts}（${part.partTitle}，Run ${runId}，分支 ${branchName || "feat/ui-audit-demo"} @ ${commitSha || "n/a"}，共 ${stepReports.length} 张图），结合 DOM 探针输出 P0/P1/P2 评审意见；等我审完所有 Part 后统一通过 Modal Gemini MCP 汇总写回模块 Issue。`;

    const textLines = [
      `模块 ${mod} — Part ${part.partIndex}/${totalParts}：${part.partTitle}`,
      `审查焦点：${part.focus}`,
      `环境：${dataMode} (/api/health: ${healthSummary}) | 分支：${branchName} @ ${commitSha}`,
      `R2 分卷目录：r2://${r2Bucket}/${r2ModPrefix}/${part.partId}/`,
      `Actions Run：${runUrl}`,
      ``,
      `=== 本分卷截图与 DOM 几何探针 (${stepReports.length} 张) ===`,
      ...stepReports.map(
        (s) =>
          `- ${s.file} (${Math.round(s.bytes / 1024)}KB) | ${s.probeBadge} | ${s.note}`,
      ),
      ``,
      `=== 粘贴给网页版 Gemini 的提示词（附本邮件 ${stepReports.length} 张图）===`,
      geminiPromptLine,
    ];

    const rowsHtml = stepReports
      .map((s) => {
        const badgeColor = s.probeOk ? "#15803d" : "#b91c1c";
        const extra =
          !s.probeOk && s.domProbe
            ? `<br/><span style="color:#991b1b;font-size:11px;">overflowX=${s.domProbe.docOverflowX}, clippedCells=${s.domProbe.clippedCellsCount}, clippedBtns=${s.domProbe.clippedButtonsCount}</span>`
            : "";
        return (
          `<tr>` +
          `<td style="padding:6px 8px;border:1px solid #e2e8f0;"><code>${escapeHtml(s.file)}</code> (${Math.round(s.bytes / 1024)}KB)</td>` +
          `<td style="padding:6px 8px;border:1px solid #e2e8f0;">${escapeHtml(s.note)}</td>` +
          `<td style="padding:6px 8px;border:1px solid #e2e8f0;color:${badgeColor};font-weight:600;">${escapeHtml(s.probeBadge)}${extra}</td>` +
          `</tr>`
        );
      })
      .join("");

    const htmlBody = `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:760px;margin:0 auto;color:#0f172a;">
  <div style="background:#0f172a;color:#f8fafc;padding:14px 18px;border-radius:8px 8px 0 0;">
    <div style="font-size:12px;color:#94a3b8;">UI Audit 独立模块分卷 &bull; ${escapeHtml(mod)} &bull; Part ${part.partIndex}/${totalParts}</div>
    <h2 style="margin:6px 0 0;font-size:17px;">${escapeHtml(part.partTitle)}（${stepReports.length} 张高清独立图）</h2>
  </div>
  <div style="border:1px solid #cbd5e1;border-top:0;padding:16px 18px;border-radius:0 0 8px 8px;">
    <p style="margin:0 0 10px;font-size:13px;color:#334155;"><strong>审查焦点：</strong>${escapeHtml(part.focus)}</p>
    <ul style="font-size:12px;line-height:1.65;padding-left:18px;margin:0 0 12px;color:#475569;">
      <li><strong>分支 / 提交</strong>：<code>${escapeHtml(branchName)}</code> @ <code>${escapeHtml(commitSha)}</code></li>
      <li><strong>环境 / Health</strong>：<code>${escapeHtml(dataMode)}</code> (<code>${escapeHtml(healthSummary)}</code>)</li>
      <li><strong>R2 分卷归档</strong>：<code>r2://${escapeHtml(r2Bucket)}/${escapeHtml(r2ModPrefix)}/${escapeHtml(part.partId)}/</code></li>
      <li><strong>Actions Run</strong>：<a href="${escapeHtml(runUrl)}">${escapeHtml(runUrl)}</a></li>
    </ul>
    <table style="width:100%;border-collapse:collapse;font-size:12px;margin:10px 0;">
      <thead>
        <tr style="background:#f8fafc;">
          <th style="padding:6px 8px;border:1px solid #e2e8f0;text-align:left;">附件图片</th>
          <th style="padding:6px 8px;border:1px solid #e2e8f0;text-align:left;">交互步骤说明</th>
          <th style="padding:6px 8px;border:1px solid #e2e8f0;text-align:left;">DOM 几何探针</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;padding:10px 12px;font-size:12px;margin-top:12px;">
      <strong>复制粘贴到网页版 Gemini 的指令（拖入本邮件全部 ${stepReports.length} 张附件图）：</strong>
      <pre style="white-space:pre-wrap;margin:6px 0 0;font-family:monospace;color:#1e3a8a;">${escapeHtml(geminiPromptLine)}</pre>
    </div>
  </div>
</div>
`.trim();

    const emailRes = await sendPartEmail({
      mod,
      partIndex: part.partIndex,
      totalParts,
      subject,
      text: textLines.join("\n"),
      html: htmlBody,
      attachments,
    });

    modResult.parts.push({
      partId: part.partId,
      partIndex: part.partIndex,
      partTitle: part.partTitle,
      screenshots: stepReports.length,
      r2Uploaded: partR2Uploaded,
      domWarnings: warnCount,
      email: emailRes,
    });

    // Brief pause between part emails to keep Gmail threading & Cloudflare Email Sending smooth
    if (part.partIndex < totalParts) {
      await sleep(1500);
    }
  }

  uploadToR2ViaWrangler(
    Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
    `${r2ModPrefix}/manifest.json`,
    path.join(modDir, "manifest.json"),
    "application/json",
  );

  runSummary.modules.push(modResult);
}

const summaryPath = path.join(artifactRoot, "summary.json");
fs.writeFileSync(summaryPath, JSON.stringify(runSummary, null, 2));
console.log("[ui-audit] summary:", JSON.stringify(runSummary, null, 2));
