#!/usr/bin/env node
// Configuration checks only. Online availability requires actual MCP tool-call evidence.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "smol-toml";

export const EXPECTED_SERVERS = Object.freeze({
  // Cloudflare API MCP（Code Mode）：只放行只读发现工具 search/docs，不放行 execute（可写账户资源）。
  // OAuth 浏览器授权，配置中不得出现 token；deploy/D1/DNS 写操作仍走 ops/run.mjs 与 runbook。
  cloudflare_api: { url: "https://mcp.cloudflare.com/mcp", tools: ["search", "docs"] },
  cloudflare_docs: { url: "https://docs.mcp.cloudflare.com/mcp", tools: ["search_cloudflare_documentation"] },
  openaiDeveloperDocs: { url: "https://developers.openai.com/mcp" },
  context7: { url: "https://mcp.context7.com/mcp", tools: ["resolve-library-id", "query-docs"] },
  github: {
    url: "https://api.githubcopilot.com/mcp/",
    tools: [
      "get_me",
      "get_commit",
      "get_file_contents",
      "get_latest_release",
      "get_release_by_tag",
      "get_tag",
      "issue_read",
      "list_branches",
      "list_commits",
      "list_issues",
      "list_pull_requests",
      "list_releases",
      "list_tags",
      "pull_request_read",
      "search_code",
      "search_commits",
      "search_issues",
      "search_pull_requests",
      "search_repositories",
    ],
  },
});
const SKILLS = ["codex-lifecycle", "track-delivery", "d1-migrations", "track-quality"];
const ROLES = ["cloudflare-reviewer", "release-gate-auditor"];
export const WORKFLOW_ROLES = Object.freeze({
  "parity-discovery": Object.freeze({
    sandbox: "read-only",
    skills: Object.freeze([
      "affiliate-marketing",
      "github-ops",
      "product-design:audit",
      "qa-only",
      "superpowers:brainstorming",
      "track-quality",
    ]),
    mcp: Object.freeze(["cloudflare_docs", "context7", "github"]),
  }),
  "module-engineer": Object.freeze({
    sandbox: "workspace-write",
    skills: Object.freeze([
      "cloudflare",
      "d1-migrations",
      "e2e-testing",
      "security-review",
      "superpowers:systematic-debugging",
      "superpowers:test-driven-development",
      "track-delivery",
      "track-quality",
    ]),
    mcp: Object.freeze(["cloudflare_api", "cloudflare_docs", "context7"]),
  }),
  "deployment-reviewer": Object.freeze({
    sandbox: "read-only",
    skills: Object.freeze([
      "cloudflare",
      "github-ops",
      "security-review",
      "superpowers:requesting-code-review",
      "superpowers:verification-before-completion",
      "track-delivery",
      "track-quality",
    ]),
    mcp: Object.freeze(["cloudflare_api", "cloudflare_docs", "context7", "github"]),
  }),
});
const ALLOWED_SKILLS = new Set([
  "affiliate-marketing",
  "cloudflare",
  "d1-migrations",
  "e2e-testing",
  "github-ops",
  "product-design:audit",
  "qa-only",
  "security-review",
  "superpowers:brainstorming",
  "superpowers:requesting-code-review",
  "superpowers:systematic-debugging",
  "superpowers:test-driven-development",
  "superpowers:verification-before-completion",
  "track-delivery",
  "track-quality",
]);
const ALLOWED_MCP = new Set(Object.keys(EXPECTED_SERVERS));
const issue = (code, message) => ({ code, message });
const report = (scope, issues, extra = {}) => ({
  scope,
  evidenceLevel: "configuration-only",
  status: issues.length ? "fail" : "pass",
  issues,
  ...extra,
});
const sameTools = (actual, expected) =>
  Array.isArray(actual) &&
  actual.length === expected.length &&
  new Set(actual).size === expected.length &&
  actual.every((tool) => expected.includes(tool));
const credentialsPresent = (config) =>
  Object.entries(config.http_headers ?? {}).some(
    ([key, value]) => /authorization|api[-_]?key|token|secret|password/i.test(key) && Boolean(value),
  ) ||
  Object.entries(config.env ?? {}).some(
    ([key, value]) => /token|secret|password|api[-_]?key/i.test(key) && Boolean(value),
  );

export function validateServers(servers = {}, scope = "repository") {
  const issues = [];
  for (const [name, expected] of Object.entries(EXPECTED_SERVERS)) {
    const server = servers[name];
    if (!server || typeof server !== "object") {
      issues.push(issue(`${name}.missing`, "Required project MCP server is missing."));
      continue;
    }
    const transport = server.transport ?? server;
    if (server.enabled !== true || server.disabled_reason)
      issues.push(issue(`${name}.enabled`, "Required MCP server is disabled."));
    if (transport.url !== expected.url)
      issues.push(issue(`${name}.url`, "Required MCP endpoint differs from repository policy."));
    if (expected.tools && !sameTools(server.enabled_tools, expected.tools))
      issues.push(issue(`${name}.tools`, "MCP tools must match the explicit repository read-only allowlist."));
    if (credentialsPresent(transport) || credentialsPresent(server))
      issues.push(
        issue(`${name}.credentials`, "Literal credential headers or secret environment values are forbidden."),
      );
    const headers = transport.http_headers ?? {};
    const envHeaders = transport.env_http_headers ?? {};
    const expectedHeaders = name === "github" ? { "X-MCP-Readonly": "true" } : {};
    if (
      !headers ||
      typeof headers !== "object" ||
      Array.isArray(headers) ||
      Object.keys(headers).length !== Object.keys(expectedHeaders).length ||
      Object.entries(expectedHeaders).some(([key, value]) => headers[key] !== value) ||
      !envHeaders ||
      typeof envHeaders !== "object" ||
      Array.isArray(envHeaders) ||
      Object.keys(envHeaders).length !== 0
    )
      issues.push(
        issue(
          `${name}.headers`,
          "Only the required GitHub server read-only header is permitted; environment headers are forbidden.",
        ),
      );
    if (name === "github" && transport.bearer_token_env_var !== "GITHUB_TOKEN")
      issues.push(issue(`${name}.auth`, "GitHub must reference the GITHUB_TOKEN environment variable."));
  }
  const extraServers = Object.keys(servers)
    .filter((name) => !Object.hasOwn(EXPECTED_SERVERS, name))
    .sort();
  if (scope === "repository" && extraServers.length)
    issues.push(issue("servers.extra", "Project MCP servers must match the explicit repository allowlist."));
  return report(scope, issues, {
    servers: Object.keys(EXPECTED_SERVERS).map((name) => ({ name, configured: Boolean(servers[name]) })),
    extraServers,
  });
}

export function inspectRepository(root, { read = readFileSync } = {}) {
  const issues = [];
  const load = (relative, code, transform = (text) => text) => {
    try {
      return transform(String(read(resolve(root, relative), "utf8")).replace(/^\uFEFF/, ""));
    } catch {
      issues.push(issue(code, "Repository file is missing, unreadable, or invalid; inspect it locally."));
      return null;
    }
  };
  const config = load(".codex/config.toml", "project.parse", parse);
  let servers = null;
  if (config) {
    servers = validateServers(config.mcp_servers);
    issues.push(...servers.issues);
    if (config.sandbox_mode !== "workspace-write")
      issues.push(issue("project.sandbox", "Project shell sandbox must default to workspace-write."));
    if (config.approval_policy !== "on-request")
      issues.push(issue("project.approval", "Project approval policy must default to on-request."));
  }
  const pkg = load("package.json", "package.parse", JSON.parse);
  if (pkg && pkg.scripts?.deploy !== "node ops/run.mjs deploy")
    issues.push(
      issue("deploy.route", "npm deploy must delegate to ops/run.mjs with an explicit environment argument."),
    );
  for (const name of SKILLS) {
    const canonical = `.codex/.agents/skills/${name}/SKILL.md`;
    const entry = load(`.agents/skills/${name}/SKILL.md`, `${name}.entrypoint`);
    const body = load(canonical, `${name}.body`);
    const validHeader = (text) => {
      const header = text?.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
      return header && new RegExp(`^name: *${name} *$`, "m").test(header) && /^description: *\S+/m.test(header);
    };
    if (entry !== null && (!validHeader(entry) || !entry.includes(canonical)))
      issues.push(
        issue(`${name}.entrypoint`, "Skill entrypoint must declare metadata and link its canonical workflow."),
      );
    if (body !== null && !validHeader(body))
      issues.push(issue(`${name}.body`, "Canonical skill must have matching name and description frontmatter."));
  }
  for (const name of ROLES) {
    const role = load(`.codex/agents/${name}.toml`, `${name}.parse`, parse);
    if (role && role.sandbox_mode !== "read-only")
      issues.push(issue(`${name}.sandbox`, "Specialist review role must use a read-only shell sandbox."));
  }
  for (const [name, policy] of Object.entries(WORKFLOW_ROLES)) {
    const role = load(`.codex/agents/${name}.toml`, `${name}.parse`, parse);
    if (!role) continue;
    if (role.sandbox_mode !== policy.sandbox)
      issues.push(issue(`${name}.sandbox`, "Workflow role must retain its assigned shell sandbox."));
    if (
      role.name !== name ||
      typeof role.description !== "string" ||
      !role.description.trim() ||
      typeof role.developer_instructions !== "string" ||
      !role.developer_instructions.trim()
    )
      issues.push(issue(`${name}.identity`, "Workflow role needs its declared name, description and instructions."));
    if (role.model !== undefined || role.model_provider !== undefined || role.model_reasoning_effort !== undefined)
      issues.push(issue(`${name}.model`, "Workflow roles inherit the parent model and provider selection."));
    for (const [field, allowed, required] of [
      ["required_skills", ALLOWED_SKILLS, policy.skills],
      ["required_mcp", ALLOWED_MCP, policy.mcp],
    ]) {
      const values = role[field];
      const code = `${name}.${field}`;
      if (
        !Array.isArray(values) ||
        values.length === 0 ||
        values.some((value) => typeof value !== "string" || !value.trim()) ||
        new Set(values).size !== values.length ||
        values.some((value) => !allowed.has(value))
      ) {
        issues.push(issue(code, `${field} must be a non-empty unique list of allowed identifiers.`));
        continue;
      }
      const missing = required.filter((value) => !values.includes(value));
      if (missing.length)
        issues.push(
          issue(`${name}.${field}.scope`, `${field} is missing required role capabilities: ${missing.join(", ")}.`),
        );
    }
  }
  return report("repository", issues, { servers: servers?.servers ?? [], extraServers: servers?.extraServers ?? [] });
}

export function inspectEffective(root, { execute = spawnSync } = {}) {
  const command = process.platform === "win32" ? "codex.exe" : "codex";
  const invoke = (args) => {
    const result = execute(command, args, {
      cwd: root,
      encoding: "utf8",
      shell: false,
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    if (result.error || result.status !== 0) throw new Error("CLI unavailable");
    return JSON.parse(result.stdout);
  };
  try {
    const listed = invoke(["mcp", "list", "--json"]);
    if (!Array.isArray(listed) || listed.some((entry) => typeof entry?.name !== "string"))
      throw new Error("Invalid CLI response");
    const configured = Object.fromEntries(listed.map((entry) => [entry.name, entry]));
    const required = Object.fromEntries(
      Object.keys(EXPECTED_SERVERS)
        .filter((name) => name in configured)
        .map((name) => [name, invoke(["mcp", "get", name, "--json"])]),
    );
    const validation = validateServers({ ...configured, ...required }, "effective");
    return {
      ...validation,
      servers: validation.servers.map((entry) => ({
        ...entry,
        authStatus: configured[entry.name]?.auth_status ?? "unknown",
      })),
    };
  } catch {
    return {
      ...report("effective", [
        issue(
          "cli.unavailable",
          "Codex CLI is absent, timed out, failed, or returned invalid JSON; no online availability claim is made.",
        ),
      ]),
      status: "unavailable",
    };
  }
}

export function exitCode(result) {
  return result.status === "unavailable" ? 2 : result.status === "pass" ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--effective")) {
    console.log(
      JSON.stringify(
        report("arguments", [
          issue("arguments.invalid", "Usage: node ops/scripts/dev/codex-preflight.mjs [--effective]"),
        ]),
        null,
        2,
      ),
    );
    process.exitCode = 1;
  } else {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const local = inspectRepository(root);
    const effective = args.includes("--effective") ? inspectEffective(root) : null;
    const results = [local, ...(effective ? [effective] : [])];
    console.log(
      JSON.stringify(
        { schemaVersion: 1, generatedAt: new Date().toISOString(), evidenceLevel: "configuration-only", results },
        null,
        2,
      ),
    );
    process.exitCode = results.some((r) => exitCode(r) === 1) ? 1 : Math.max(...results.map(exitCode));
  }
}
