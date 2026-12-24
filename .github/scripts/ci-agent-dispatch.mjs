import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

const MAX_EXCERPT_PER_JOB = 1800;
const MAX_TOTAL_EXCERPT = 6000;

/**
 * Strip ANSI escape sequences and GitHub Actions RFC3339 timestamps.
 */
export function cleanLogLine(line) {
  return line
    .replace(new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*[A-Za-z]`, "g"), "")
    .replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s+/, "");
}

/**
 * Redact common token/secret patterns before posting logs to PR comments or webhooks.
 */
export function redactSecrets(text) {
  return text
    .replace(/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{12,}\b/g, "$1_***")
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{12,}/gi, "$1***")
    .replace(/((?:token|secret|password|api[_-]?key)\s*[:=]\s*["']?)([^\s"',;]{8,})/gi, "$1***");
}

/**
 * Resolve agent origin from PR body, commit message, or title/branch hints.
 */
export function parseAgentOrigin({ prBody = "", commitMessage = "", prTitle = "", headBranch = "" } = {}) {
  const sources = [prBody, commitMessage];
  for (const src of sources) {
    if (!src) continue;
    const htmlMatch = src.match(/<!--\s*agent-origin:\s*([a-z0-9_-]+)\s*-->/i);
    if (htmlMatch) return htmlMatch[1].toLowerCase();
    const trailerMatch = src.match(/^\s*Agent-Origin:\s*([a-z0-9_-]+)/im);
    if (trailerMatch) return trailerMatch[1].toLowerCase();
  }
  const combined = `${prBody}\n${commitMessage}\n${prTitle}\n${headBranch}`;
  if (/\bco-authored-by:[^\n]*\bgemini\b/i.test(combined) || /^\[?gemini\]?[:/\-\s]/i.test(prTitle)) {
    return "gemini";
  }
  if (/\bco-authored-by:[^\n]*\bdsh\b/i.test(combined) || /^\[?dsh\]?[:/\-\s]/i.test(prTitle)) {
    return "dsh";
  }
  return "unknown";
}

/**
 * Resolve logical agent session key from workflow_dispatch inputs, PR body, or commit message markers.
 */
export function parseAgentSession({ inputSession = "", prBody = "", commitMessage = "" } = {}) {
  const trimmedInput = String(inputSession || "").trim();
  if (/^[a-z0-9._:-]{1,64}$/i.test(trimmedInput)) return trimmedInput.toLowerCase();
  const sources = [prBody, commitMessage];
  for (const src of sources) {
    if (!src) continue;
    const htmlMatch = src.match(/<!--\s*agent-session:\s*([a-z0-9._:-]{1,64})\s*-->/i);
    if (htmlMatch) return htmlMatch[1].toLowerCase();
    const trailerMatch = src.match(/^\s*Agent-Session:\s*([a-z0-9._:-]{1,64})/im);
    if (trailerMatch) return trailerMatch[1].toLowerCase();
  }
  return "";
}

/**
 * Resolve reply-to agent email from workflow_dispatch inputs, PR body, or commit message markers.
 */
export function parseAgentEmail({ inputEmail = "", prBody = "", commitMessage = "" } = {}) {
  const emailRe = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
  const trimmedInput = String(inputEmail || "").trim();
  if (emailRe.test(trimmedInput)) return trimmedInput.toLowerCase();
  const sources = [prBody, commitMessage];
  for (const src of sources) {
    if (!src) continue;
    const htmlMatch = src.match(/<!--\s*agent-email:\s*([^\s>]+)\s*-->/i);
    if (htmlMatch && emailRe.test(htmlMatch[1])) return htmlMatch[1].toLowerCase();
    const trailerMatch = src.match(/^\s*Agent-Email:\s*([^\s]+)/im);
    if (trailerMatch && emailRe.test(trailerMatch[1])) return trailerMatch[1].toLowerCase();
  }
  return "";
}

/**
 * Resolve report ID from workflow_dispatch inputs, PR body / commit message markers, or synthesize `rep_<runId>_<runAttempt>`.
 */
export function parseReportId({ inputReportId = "", prBody = "", commitMessage = "", runId = "", runAttempt = "1" } = {}) {
  const trimmedInput = String(inputReportId || "").trim();
  if (/^[a-z0-9._:-]{1,64}$/i.test(trimmedInput)) return trimmedInput;
  const sources = [prBody, commitMessage];
  for (const src of sources) {
    if (!src) continue;
    const htmlMatch = src.match(/<!--\s*agent-report-id:\s*([a-z0-9._:-]{1,64})\s*-->/i);
    if (htmlMatch) return htmlMatch[1];
    const trailerMatch = src.match(/^\s*(?:Agent-Report-Id|Report-Id):\s*([a-z0-9._:-]{1,64})/im);
    if (trailerMatch) return trailerMatch[1];
  }
  return runId ? `rep_${runId}_${runAttempt || "1"}` : "";
}

/**
 * Extract high-signal error lines (Playwright, Vitest, TypeScript, ESLint, etc.) from raw job logs.
 */
export function extractFailureExcerpt(rawLog, maxChars = MAX_EXCERPT_PER_JOB) {
  if (!rawLog) return "";
  const rawLines = rawLog.split(/\r?\n/).map(cleanLogLine);
  const stopIdx = rawLines.findIndex(
    (l) => l.startsWith("##[group]Post ") || l.startsWith("##[group]Complete job") || l.includes("Cleaning up orphan"),
  );
  const lines = (stopIdx > 0 ? rawLines.slice(0, stopIdx) : rawLines).filter((l) => l.trim() !== "");

  const errorPattern =
    /(^|\s)(FAIL|Error:|AssertionError|TypeError|ReferenceError|SyntaxError|Expected:|Received:|Timeout\b|error TS\d+:|::error::|✖|\d+\)\s+\[)/;

  const hitIndices = [];
  for (let i = 0; i < lines.length; i++) {
    if (errorPattern.test(lines[i])) hitIndices.push(i);
  }

  let selected;
  if (hitIndices.length > 0) {
    const start = Math.max(0, hitIndices[0] - 3);
    const tailSlice = lines.slice(start);
    selected = tailSlice.length > 65 ? tailSlice.slice(-65) : tailSlice;
  } else {
    selected = lines.slice(-45);
  }

  const joined = redactSecrets(selected.join("\n"));
  if (joined.length <= maxChars) return joined;
  return `…(truncated)\n${joined.slice(-maxChars)}`;
}

/**
 * Build a Markdown PR comment body for Gemini to diagnose CI failures directly.
 */
export function buildErrorCommentBody({
  workflowName,
  runId,
  runUrl,
  headBranch,
  headSha,
  agentOrigin,
  agentEmail = "",
  agentSession = "",
  reportId = "",
  failedJobs,
}) {
  const shortSha = (headSha || "").slice(0, 8);
  const sessionSuffix = agentSession ? ` | **Session**: \`${agentSession}\`` : "";
  const reportSuffix = reportId ? ` | **Report**: \`${reportId}\`` : "";
  const lines = [
    "<!-- agent-ci-error-log -->",
    ...(agentEmail ? [`<!-- agent-email: ${agentEmail} -->`] : []),
    ...(agentSession ? [`<!-- agent-session: ${agentSession} -->`] : []),
    ...(reportId ? [`<!-- agent-report-id: ${reportId} -->`] : []),
    `### CI 失败诊断日志（Origin: \`${agentOrigin}\`${agentSession ? `, Session: \`${agentSession}\`` : ""}）`,
    "",
    `- **Workflow**: \`${workflowName}\` | **Branch**: \`${headBranch}\` | **SHA**: \`${shortSha}\`${sessionSuffix}${reportSuffix}`,
    `- **Run**: [#${runId}](${runUrl})`,
    "",
  ];

  for (const job of failedJobs) {
    const steps = job.failedSteps.length > 0 ? job.failedSteps.join(", ") : "unknown step";
    lines.push(`#### ❌ ${job.name}（失败步骤：\`${steps}\`）`);
    if (job.excerpt) {
      lines.push("```text");
      lines.push(job.excerpt);
      lines.push("```");
    } else {
      lines.push(`未提取到日志文本，请查看 [Job 日志](${job.htmlUrl})。`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

async function ghFetch(url, token, options = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "keitaro-ci-agent-dispatch",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };
  return fetch(url, { ...options, headers });
}

async function resolvePrNumber({ repo, token, prNumInput, headSha }) {
  const parsed = Number(prNumInput);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  if (!headSha || !token) return 0;
  try {
    const res = await ghFetch(`https://api.github.com/repos/${repo}/commits/${headSha}/pulls`, token);
    if (!res.ok) return 0;
    const pulls = await res.json();
    if (Array.isArray(pulls) && pulls.length > 0 && pulls[0]?.number) {
      return Number(pulls[0].number);
    }
  } catch {
    // Non-fatal fallback
  }
  return 0;
}

async function fetchOriginContext({ repo, token, prNum, headSha }) {
  let prBody = "";
  let prTitle = "";
  let commitMessage = "";

  if (prNum > 0 && token) {
    try {
      const res = await ghFetch(`https://api.github.com/repos/${repo}/pulls/${prNum}`, token);
      if (res.ok) {
        const pr = await res.json();
        prBody = pr.body || "";
        prTitle = pr.title || "";
      }
    } catch {
      // ignore
    }
  }

  if (headSha && token) {
    try {
      const res = await ghFetch(`https://api.github.com/repos/${repo}/commits/${headSha}`, token);
      if (res.ok) {
        const commit = await res.json();
        commitMessage = commit?.commit?.message || "";
      }
    } catch {
      // ignore
    }
  }

  return { prBody, prTitle, commitMessage };
}

/**
 * Detect ghost workflow failures that never executed any job (e.g., action_required
 * runs triggered by bot merge-base updates and later closed as failure on PR merge).
 */
export function isGhostEmptyFailure({ conclusion, totalJobs, fetched = true } = {}) {
  return conclusion !== "success" && fetched === true && totalJobs === 0;
}

async function collectRunJobSummary({ repo, token, runId }) {
  if (!token || !runId) return { fetched: false, totalJobs: 0, failedJobs: [] };
  try {
    const res = await ghFetch(`https://api.github.com/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`, token);
    if (!res.ok) return { fetched: false, totalJobs: 0, failedJobs: [] };
    const data = await res.json();
    const allJobs = Array.isArray(data.jobs) ? data.jobs : [];
    const failed = allJobs.filter((j) => j.conclusion === "failure" || j.conclusion === "cancelled").slice(0, 5);
    const failedJobs = [];
    for (const job of failed) {
      const failedSteps = (job.steps || [])
        .filter((s) => s.conclusion === "failure" || s.conclusion === "cancelled")
        .map((s) => s.name);
      let excerpt = "";
      try {
        const logRes = await ghFetch(`https://api.github.com/repos/${repo}/actions/jobs/${job.id}/logs`, token);
        if (logRes.ok) {
          const rawLog = await logRes.text();
          excerpt = extractFailureExcerpt(rawLog, MAX_EXCERPT_PER_JOB);
        }
      } catch {
        // ignore individual job log failure
      }
      failedJobs.push({
        id: job.id,
        name: job.name,
        htmlUrl: job.html_url,
        failedSteps,
        excerpt,
      });
    }
    return { fetched: true, totalJobs: allJobs.length, failedJobs };
  } catch {
    return { fetched: false, totalJobs: 0, failedJobs: [] };
  }
}

async function postPrComment({ repo, token, prNum, body }) {
  if (!token || !prNum) return;
  try {
    const res = await ghFetch(`https://api.github.com/repos/${repo}/issues/${prNum}/comments`, token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    });
    console.log("PR error-log comment status:", res.status);
  } catch (err) {
    console.warn("PR error-log comment failed:", err.message);
  }
}

async function notifyWebhook({
  webhookUrl,
  webhookSecret,
  repo,
  runId,
  runAttempt,
  workflowName,
  conclusion,
  triggerEvent = "",
  headBranch,
  headSha,
  runUrl,
  prNum,
  agentOrigin,
  agentEmail = "",
  agentSession = "",
  reportId = "",
  failedJobs,
}) {
  const secret = (webhookSecret || "").trim();
  if (!secret) {
    console.log("CI_ORIGIN_WEBHOOK_SECRET not set; skipping webhook.");
    return;
  }

  const combinedExcerpt = failedJobs
    .map((j) => `[${j.name}]\n${j.excerpt}`)
    .join("\n\n")
    .slice(0, MAX_TOTAL_EXCERPT);

  const payload = JSON.stringify({
    action: "completed",
    agent_origin: agentOrigin,
    ...(triggerEvent ? { trigger_event: triggerEvent } : {}),
    ...(agentEmail ? { agent_email: agentEmail } : {}),
    ...(agentSession ? { agent_session: agentSession, session_key: agentSession } : {}),
    ...(reportId ? { report_id: reportId } : {}),
    repository: { full_name: repo },
    workflow_run: {
      id: Number(runId || Date.now()),
      run_attempt: Number(runAttempt || 1),
      name: workflowName || "CI",
      ...(triggerEvent ? { event: triggerEvent } : {}),
      conclusion,
      head_branch: headBranch,
      head_sha: headSha,
      html_url: runUrl,
      pull_requests: prNum > 0 ? [{ number: prNum }] : [],
    },
    ...(conclusion !== "success"
      ? {
          diagnostic: {
            failed_jobs: failedJobs.map((j) => ({
              name: j.name,
              failed_steps: j.failedSteps,
              html_url: j.htmlUrl,
            })),
            error_excerpt: combinedExcerpt,
          },
        }
      : {}),
  });

  const sig = "sha256=" + crypto.createHmac("sha256", secret).update(payload).digest("hex");
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": "workflow_run",
        "X-Hub-Signature-256": sig,
      },
      body: payload,
    });
    console.log("ci-origin-router status:", res.status, await res.text());
  } catch (err) {
    console.warn("ci-origin-router notify failed:", err.message);
  }
}

async function main() {
  if (String(process.env.SKIP_NOTIFY || "").toLowerCase() === "true") {
    console.log("SKIP_NOTIFY=true; skipping dispatch.");
    return;
  }
  const repo = process.env.GITHUB_REPOSITORY || "";
  const token = process.env.GITHUB_TOKEN || "";
  const runId = process.env.GITHUB_RUN_ID || "";
  const runAttempt = process.env.GITHUB_RUN_ATTEMPT || "1";
  const workflowName = process.env.WORKFLOW_NAME || process.env.GITHUB_WORKFLOW || "CI";
  const triggerEvent = process.env.TRIGGER_EVENT || process.env.GITHUB_EVENT_NAME || "";
  const serverUrl = process.env.GITHUB_SERVER_URL || "https://github.com";
  const runUrl = `${serverUrl}/${repo}/actions/runs/${runId}`;
  const rawConclusion = String(process.env.CONCLUSION || "").trim().toLowerCase();
  const allowedConclusions = new Set(["success", "failure", "cancelled", "timed_out", "startup_failure", "action_required"]);
  const conclusion = allowedConclusions.has(rawConclusion) ? rawConclusion : "failure";
  const headBranch = process.env.HEAD_BRANCH || process.env.GITHUB_REF_NAME || "";
  const headSha = process.env.HEAD_SHA || process.env.GITHUB_SHA || "";

  const prNum = await resolvePrNumber({
    repo,
    token,
    prNumInput: process.env.PR_NUM,
    headSha,
  });

  const { prBody, prTitle, commitMessage } = await fetchOriginContext({ repo, token, prNum, headSha });
  const inputEmail = process.env.INPUT_AGENT_EMAIL || "";
  const inputSession = process.env.INPUT_AGENT_SESSION || "";
  const inputReportId = process.env.INPUT_REPORT_ID || "";

  const agentOrigin =
    inputEmail || inputSession ? "gemini" : parseAgentOrigin({ prBody, prTitle, commitMessage, headBranch });
  const agentEmail = parseAgentEmail({ inputEmail, prBody, commitMessage });
  const agentSession = parseAgentSession({ inputSession, prBody, commitMessage });
  const reportId = parseReportId({ inputReportId, prBody, commitMessage, runId, runAttempt });
  console.log(
    `Detected agent_origin=${agentOrigin}, agent_email=${agentEmail || "none"}, agent_session=${agentSession || "none"}, report_id=${reportId || "none"}, trigger=${triggerEvent || "unknown"}, prNum=${prNum}, conclusion=${conclusion}`,
  );

  const jobSummary =
    conclusion !== "success"
      ? await collectRunJobSummary({ repo, token, runId })
      : { fetched: false, totalJobs: 0, failedJobs: [] };
  if (isGhostEmptyFailure({ conclusion, totalJobs: jobSummary.totalJobs, fetched: jobSummary.fetched })) {
    console.log(
      `Skipping ghost failure run ${runId} (${workflowName}): 0 jobs executed (likely action_required / bot merge-base cleanup).`,
    );
    return;
  }
  const failedJobs = jobSummary.failedJobs;

  if (conclusion !== "success" && agentOrigin === "gemini" && prNum > 0 && failedJobs.length > 0) {
    const body = buildErrorCommentBody({
      workflowName,
      runId,
      runUrl,
      headBranch,
      headSha,
      agentOrigin,
      agentEmail,
      agentSession,
      reportId,
      failedJobs,
    });
    await postPrComment({ repo, token, prNum, body });
  }

  await notifyWebhook({
    webhookUrl: process.env.WEBHOOK_URL || "https://ci-origin-router.suyee88.workers.dev/webhook/github",
    webhookSecret: process.env.WEBHOOK_SECRET,
    repo,
    runId,
    runAttempt,
    workflowName,
    conclusion,
    triggerEvent,
    headBranch,
    headSha,
    runUrl,
    prNum,
    agentOrigin,
    agentEmail,
    agentSession,
    reportId,
    failedJobs,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
