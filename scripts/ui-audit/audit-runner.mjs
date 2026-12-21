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
const ghToken = process.env.GH_TOKEN || "";
const dataMode = process.env.DATA_MODE || "remote";
const healthSummary = process.env.HEALTH_SUMMARY || "unknown";
const runUrl = process.env.RUN_URL || "";
const branchName = process.env.BRANCH_NAME || "";
const commitSha = (process.env.COMMIT_SHA || "").slice(0, 7);

const CONTRACT_PROMPT = `
你是 keitaro-benchmark-cf 的资深前端架构师与设计系统（Design System）审查专家。
只做单次输出，零废话，不要夸奖，不要开场白，不要循环纠结。

【布局常识说明（严禁误判）】：
- 页面最左侧的深色/浅色窄竖条是“全局导航侧边栏（AppShell Sidebar）”，不是过滤栏，不要把左侧导航误判为“过滤栏在左侧”。
- 负值/亏损（如 -$3.41、-100.00%）显示为红色是【正确行为】，绝不是 P0 红绿语义反向；只有“亏损标成绿色”或“盈利标成红色”才算红绿语义反向。

【唯一审查基准】：
1. 操作位一致：弹窗/表单底部主操作按钮（确认/保存）在最右侧且为主色，取消在其左侧；列表/看板的筛选与搜索工具栏统一位于内容区顶部。
2. 浮层与交互一致：轻量确认/偏好设置用居中 Modal；复杂表单/详情用右侧 Drawer；同类操作禁止跨页混用。
3. 数据语义清晰：业绩向好/盈利/增长用绿色 + 向上箭头或正向标记；亏损/下降/异常用红色 + 向下箭头或告警标记；背景色层级与文字对比度清晰可读。
4. 基础视觉整洁：无布局错位、重叠、截断溢出、空白骨架屏未加载完或登录态拦截异常。

【严格防误报与格式规则】：
- 直接输出纯 Markdown 正文，**禁止**用 \`\`\`markdown 代码块包裹整篇报告。
- **宁缺毋滥**：没有真实违规的级别直接写“无”，严禁为了凑数把“已经符合规范的现象”强行写进 P0 或 P1；严禁输出“未发现问题”之类的占位句。
- 分级：
  - P0（阻断）：功能报错、白屏/未加载、元素严重遮挡、红绿语义真正反向。
  - P1（割裂）：跨页按钮位/浮层形式/过滤栏位置不统一、语义色或方向箭头缺失。
  - P2（微调）：间距/圆角/对齐等轻微瑕疵（最多列 2 条）。
- 若完全符合契约，直接输出 "✅ PASS: 未发现违反设计契约的问题"。
- 每条问题必须给出具体可执行的修改指令。
`.trim();

function sanitizeMarkdown(raw) {
  if (!raw) return "";
  return raw
    .trim()
    .replace(/^```(?:markdown|md)?\s*\n/i, "")
    .replace(/\n```\s*$/i, "")
    .trim();
}

async function encodeImage(localFile, width = 1280) {
  const webp = await sharp(localFile)
    .resize({ width, withoutEnlargement: true })
    .webp({ quality: 78 })
    .toBuffer();
  const jpeg = await sharp(localFile)
    .resize({ width: Math.min(width, 1024), withoutEnlargement: true })
    .jpeg({ quality: 75 })
    .toBuffer();
  return { webp, jpeg };
}

function uploadToR2ViaWrangler(buffer, key, tempPath) {
  fs.writeFileSync(tempPath, buffer);
  if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) {
    return { uploaded: false, key, url: null, error: "missing CLOUDFLARE_API_TOKEN/ACCOUNT_ID" };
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
        "image/webp",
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

async function reviewWithGemini(promptText, webpBuffers) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const endpoint = process.env.AI_GATEWAY_URL
    ? `${process.env.AI_GATEWAY_URL.replace(/\/$/, "")}/v1beta/models/gemini-2.5-flash:generateContent`
    : `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;

  const parts = [
    { text: promptText },
    ...webpBuffers.map((buf) => ({
      inlineData: {
        mimeType: "image/webp",
        data: buf.toString("base64"),
      },
    })),
  ];

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(process.env.AI_GATEWAY_URL ? { "x-goog-api-key": apiKey } : {}),
    },
    body: JSON.stringify({ contents: [{ role: "user", parts }] }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { provider: "gemini-2.5-flash", ok: false, text: `⚠️ Gemini API 请求失败 (${res.status}): ${errText.slice(0, 300)}` };
  }

  const data = await res.json();
  const text = sanitizeMarkdown(data?.candidates?.[0]?.content?.parts?.[0]?.text || "");
  return { provider: "gemini-2.5-flash", ok: Boolean(text), text: text || "⚠️ Gemini 返回为空" };
}

async function reviewWithWorkersAI(promptText, jpegBuffers) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) return null;

  const models = [
    "@cf/mistralai/mistral-small-3.1-24b-instruct",
    "@cf/google/gemma-3-12b-it",
  ];

  const content = [
    { type: "text", text: promptText },
    ...jpegBuffers.slice(0, 3).map((buf) => ({
      type: "image_url",
      image_url: { url: `data:image/jpeg;base64,${buf.toString("base64")}` },
    })),
  ];

  let lastError = "";
  for (const model of models) {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messages: [{ role: "user", content }],
          max_tokens: 1200,
          temperature: 0.15,
        }),
      },
    );
    const bodyText = await res.text();
    if (res.ok) {
      try {
        const data = JSON.parse(bodyText);
        const text = sanitizeMarkdown(
          data?.result?.response ||
            data?.result?.choices?.[0]?.message?.content ||
            "",
        );
        if (text) return { provider: `workers-ai:${model}`, ok: true, text };
      } catch {
        // fall through to next model
      }
    }
    lastError = `${model} (${res.status}): ${bodyText.slice(0, 260)}`;
  }

  return { provider: "workers-ai", ok: false, text: `⚠️ Cloudflare Workers AI 视觉评审失败: ${lastError}` };
}

async function runVisualReview(promptText, encodedList) {
  const gem = await reviewWithGemini(promptText, encodedList.map((e) => e.webp));
  if (gem) return gem;
  const cf = await reviewWithWorkersAI(promptText, encodedList.map((e) => e.jpeg));
  if (cf) return cf;
  return { provider: "none", ok: false, text: "⚠️ 未配置 GEMINI_API_KEY 或 CLOUDFLARE_API_TOKEN，跳过 AI 评审。" };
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

async function buildCrossPageCollage(entries) {
  const cellW = 800;
  const headerH = 36;
  const imgH = 500;
  const cellH = headerH + imgH;
  const cols = Math.min(2, entries.length);
  const rows = Math.ceil(entries.length / cols);

  const composites = [];
  for (let i = 0; i < entries.length; i++) {
    const left = (i % cols) * cellW;
    const top = Math.floor(i / cols) * cellH;
    const headerSvg = makeTileHeaderSvg(cellW, headerH, `[Tile ${i + 1}] Module: ${entries[i].mod}`);
    const resized = await sharp(entries[i].file)
      .resize(cellW, imgH, { fit: "cover", position: "top" })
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

  const webp = await base.clone().webp({ quality: 78 }).toBuffer();
  const jpeg = await base.clone().jpeg({ quality: 75 }).toBuffer();
  return { webp, jpeg };
}

async function ensureLabelExists(label, headers) {
  await fetch(`https://api.github.com/repos/${repo}/labels`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: label,
      color: "1d76db",
      description: `Automated E2E UI Audit reports for ${label}`,
    }),
  }).catch(() => {});
}

async function upsertModuleIssue(labelSuffix, title, body) {
  if (!repo || !ghToken) {
    console.log(`[DRY-RUN] Issue ui-audit:${labelSuffix}\n${body}`);
    return { issueNumber: null, dryRun: true };
  }

  const label = `ui-audit:${labelSuffix}`;
  const headers = {
    Authorization: `Bearer ${ghToken}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
  };

  await ensureLabelExists(label, headers);

  const searchRes = await fetch(
    `https://api.github.com/repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}`,
    { headers },
  );
  const issues = await searchRes.json();
  let issueNumber = Array.isArray(issues) ? issues[0]?.number : undefined;

  if (!issueNumber) {
    const createRes = await fetch(`https://api.github.com/repos/${repo}/issues`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        title,
        labels: [label],
        body: `该 Issue 聚合 \`${labelSuffix}\` 模块的自动化端到端交互验证与 AI 视觉审查记录（R2 存图目录按 Run 归档）。`,
      }),
    });
    const created = await createRes.json();
    issueNumber = created.number;
  }

  const commentRes = await fetch(
    `https://api.github.com/repos/${repo}/issues/${issueNumber}/comments`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ body }),
    },
  );
  const commentData = await commentRes.json();
  return { issueNumber, commentUrl: commentData?.html_url || null };
}

if (!fs.existsSync(artifactRoot)) {
  console.log("No screenshots generated, exiting.");
  process.exit(0);
}

const modules = fs
  .readdirSync(artifactRoot)
  .filter((d) => fs.statSync(path.join(artifactRoot, d)).isDirectory());

const initialShotsForCross = [];
const runSummary = {
  runId,
  runNonce,
  dataMode,
  healthSummary,
  r2Bucket,
  modules: [],
  crossPage: null,
};

for (const mod of modules) {
  const modDir = path.join(artifactRoot, mod);
  const pngs = fs.readdirSync(modDir).filter((f) => f.endsWith(".png")).sort();
  if (pngs.length === 0) continue;

  const encodedList = [];
  const uploads = [];

  for (const file of pngs) {
    const fullPath = path.join(modDir, file);
    if (file === "01_initial.png") {
      initialShotsForCross.push({ mod, file: fullPath });
    }
    const encoded = await encodeImage(fullPath);
    const webpName = file.replace(/\.png$/, ".webp");
    const r2Key = `ui-audit/keitaro-benchmark-cf/${runId}-${runNonce}/${mod}/${webpName}`;
    const uploadResult = uploadToR2ViaWrangler(encoded.webp, r2Key, path.join(modDir, webpName));
    encodedList.push(encoded);
    uploads.push({ file: webpName, ...uploadResult });
  }

  const telemetryPath = path.join(modDir, "telemetry.json");
  const telemetry = fs.existsSync(telemetryPath)
    ? JSON.parse(fs.readFileSync(telemetryPath, "utf8"))
    : { consoleErrors: [], pageErrors: [], failedApiRequests: [], steps: [] };

  const telemetryText = [
    `数据模式: ${dataMode} | Health: ${healthSummary}`,
    `交互步骤: ${(telemetry.steps || []).map((s) => `${s.name}(${s.ok ? "ok" : "fail"})`).join(", ") || "无"}`,
    `Console Errors: ${(telemetry.consoleErrors || []).join(" | ") || "无"}`,
    `Page Errors: ${(telemetry.pageErrors || []).join(" | ") || "无"}`,
    `Failed API (>=400): ${(telemetry.failedApiRequests || []).map((r) => `${r.status} ${r.url}`).join(" | ") || "无"}`,
  ].join("\n");

  const prompt = `${CONTRACT_PROMPT}\n\n当前审查模块：${mod}\n运行遥测：\n${telemetryText}\n\n共附 ${encodedList.length} 张按交互顺序截取的页面图，请输出结构化 Markdown 评审报告。`;
  const review = await runVisualReview(prompt, encodedList);

  const r2Folder = `r2://${r2Bucket}/ui-audit/keitaro-benchmark-cf/${runId}-${runNonce}/${mod}/`;
  const assetLines = uploads
    .map((u, idx) => {
      if (u.url) return `![${mod}-step-${idx + 1}](${u.url})\n- \`${u.file}\` → \`${u.r2Uri}\``;
      const status = u.uploaded ? "✅ 已上传 R2" : `⚠️ R2 上传失败 (${u.error})`;
      return `- \`${u.file}\` → \`${u.r2Uri}\` (${status})`;
    })
    .join("\n");

  const comment = [
    `### UI Audit Run \`${runId}\` — 模块 \`${mod}\``,
    `- **分支 / 提交**：\`${branchName || "local"}\` @ \`${commitSha || "n/a"}\``,
    `- **环境与数据模式**：\`${dataMode}\`（\`/api/health\`: \`${healthSummary}\`）`,
    `- **AI 评审引擎**：\`${review.provider}\``,
    `- **R2 图片归档目录**：\`${r2Folder}\`${runUrl ? ` | [Actions Run & Artifacts](${runUrl})` : ""}`,
    `#### 截图清单与遥测\n${assetLines}\n\n\`\`\`text\n${telemetryText}\n\`\`\``,
    `#### AI 评审报告\n${review.text}`,
  ].join("\n\n");

  const issueResult = await upsertModuleIssue(mod, `[UI Audit] ${mod}`, comment);
  runSummary.modules.push({
    module: mod,
    screenshots: uploads.length,
    r2Uploaded: uploads.filter((u) => u.uploaded).length,
    aiProvider: review.provider,
    aiOk: review.ok,
    issueNumber: issueResult.issueNumber,
    commentUrl: issueResult.commentUrl,
  });
}

if ((crossPage || initialShotsForCross.length >= 2) && initialShotsForCross.length >= 2) {
  const collage = await buildCrossPageCollage(initialShotsForCross);
  const collageKey = `ui-audit/keitaro-benchmark-cf/${runId}-${runNonce}/cross/collage.webp`;
  const collageUpload = uploadToR2ViaWrangler(
    collage.webp,
    collageKey,
    path.join(artifactRoot, "cross-page-collage.webp"),
  );

  const modOrder = initialShotsForCross.map((e, idx) => `[Tile ${idx + 1}] ${e.mod}`).join("；");
  const crossPrompt = `${CONTRACT_PROMPT}\n\n这是一张跨页面风格一致性对比拼图（每格顶部已有黄色标签标明模块名：${modOrder}）。请严格基于图片中实际可见的差异，重点审查各页面之间的按钮位置、过滤栏位置、卡片/表格样式与红绿数据语义是否一致。`;
  const crossReview = await runVisualReview(crossPrompt, [collage]);

  const assetBlock = collageUpload.url
    ? `![cross-page-collage](${collageUpload.url})\n- \`collage.webp\` → \`${collageUpload.r2Uri}\``
    : `- \`collage.webp\` → \`${collageUpload.r2Uri}\` (${collageUpload.uploaded ? "✅ 已上传 R2" : `⚠️ ${collageUpload.error}`})`;

  const crossComment = [
    `### UI Audit Run \`${runId}\` — 跨页风格一致性对比`,
    `- **拼图顺序**：${modOrder}`,
    `- **环境与数据模式**：\`${dataMode}\`（\`/api/health\`: \`${healthSummary}\`）`,
    `- **AI 评审引擎**：\`${crossReview.provider}\``,
    `- **R2 图片归档目录**：\`r2://${r2Bucket}/ui-audit/keitaro-benchmark-cf/${runId}-${runNonce}/cross/\`${runUrl ? ` | [Actions Run & Artifacts](${runUrl})` : ""}`,
    assetBlock,
    `#### AI 跨页一致性评审报告\n${crossReview.text}`,
  ].join("\n\n");

  const crossIssue = await upsertModuleIssue(
    "cross-page-consistency",
    "[UI Audit] Cross-Page Consistency",
    crossComment,
  );

  runSummary.crossPage = {
    modules: initialShotsForCross.map((e) => e.mod),
    r2Uploaded: collageUpload.uploaded,
    aiProvider: crossReview.provider,
    aiOk: crossReview.ok,
    issueNumber: crossIssue.issueNumber,
    commentUrl: crossIssue.commentUrl,
  };
}

fs.writeFileSync(path.join(artifactRoot, "summary.json"), JSON.stringify(runSummary, null, 2));
console.log("[ui-audit] summary:", JSON.stringify(runSummary, null, 2));
