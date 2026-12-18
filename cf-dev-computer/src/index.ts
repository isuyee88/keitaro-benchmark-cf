import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { DevComputerDO, type Env } from "./computer-do";

export { DevComputerDO };

const HARNESS_ENUM = z.enum(["gemini-web", "dsh", "antigravity", "claude", "codex"]);

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isAuthorized(request: Request, token: string | undefined): boolean {
  const expected = (token || "").trim();
  if (!expected) return false;
  const auth = request.headers.get("Authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return Boolean(match && timingSafeEqual(match[1].trim(), expected));
}

function getComputerStub(env: Env, instanceName = "default") {
  return env.DEV_COMPUTER.get(env.DEV_COMPUTER.idFromName(instanceName));
}

function createServer(env: Env, instanceName = "default") {
  const server = new McpServer({ name: "cf-dev-computer", version: "0.3.0" });
  const stub = getComputerStub(env, instanceName);

  server.tool("vm_status", "Check container state, latest snapshot ID, and persistent KV config.", {}, async () => {
    const data = await stub.status();
    return { content: [{ type: "text", text: JSON.stringify(data) }] };
  });

  server.tool("vm_config_get", "Read persistent non-secret profile configuration from DEV_CONFIG_KV.", {}, async () => {
    const data = await stub.getConfig();
    return { content: [{ type: "text", text: JSON.stringify(data) }] };
  });

  server.tool(
    "vm_config_set",
    "Persist reusable non-secret parameters (defaultRepo, defaultRepoDir, defaultBranchPrefix, defaultHarness, defaultSessionId, ciOriginRouterUrl, idleSnapshotMinutes, notes) in DEV_CONFIG_KV.",
    {
      defaultRepo: z.string().optional(),
      defaultRepoDir: z.string().optional(),
      defaultBranchPrefix: z.string().optional(),
      defaultHarness: HARNESS_ENUM.optional(),
      defaultSessionId: z.string().optional(),
      ciOriginRouterUrl: z.string().optional(),
      idleSnapshotMinutes: z.number().int().min(3).max(120).optional(),
      notes: z.string().optional(),
    },
    async (patch) => {
      const data = await stub.setConfig(patch);
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_bootstrap_workspace",
    "Clone/fetch the default repository, optionally run npm ci, and save a baseline container snapshot for 1-3s cold starts.",
    {
      repo: z.string().optional(),
      repo_dir: z.string().optional(),
      install_deps: z.boolean().default(true),
      save_snapshot: z.boolean().default(true),
    },
    async ({ repo, repo_dir, install_deps, save_snapshot }) => {
      const data = await stub.bootstrapWorkspace({
        repo,
        repoDir: repo_dir,
        installDeps: install_deps,
        saveSnapshot: save_snapshot,
      });
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_exec",
    "Execute a short (<45s) synchronous shell command inside the container with GH_TOKEN & CLOUDFLARE_API_TOKEN. For long builds/tests/Playwright, use vm_exec_bg + vm_job_status to avoid MCP Portal gateway timeouts.",
    {
      command: z.string().min(1),
      cwd: z.string().default("/workspace"),
      timeout_sec: z.number().int().min(5).max(600).default(120),
    },
    async ({ command, cwd, timeout_sec }) => {
      const data = await stub.execShell(command, cwd, timeout_sec);
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_exec_bg",
    "Launch a long-running command (vitest, playwright, npm ci, build) in the background and return jobId immediately (<2s) so MCP Portal / Gemini Web never times out.",
    {
      command: z.string().min(1),
      cwd: z.string().default("/workspace/keitaro-benchmark-cf"),
    },
    async ({ command, cwd }) => {
      const data = await stub.execBackground(command, cwd);
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_job_status",
    "Check running status, exitCode, and recent log lines of a background job started by vm_exec_bg.",
    {
      job_id: z.string().min(1),
      tail_lines: z.number().int().min(10).max(400).default(80),
    },
    async ({ job_id, tail_lines }) => {
      const data = await stub.jobStatus(job_id, tail_lines);
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_read_file",
    "Read a numbered slice of a file inside the container workspace.",
    {
      path: z.string().min(1),
      start_line: z.number().int().min(1).default(1),
      max_lines: z.number().int().min(1).max(1000).default(200),
    },
    async ({ path, start_line, max_lines }) => {
      const data = await stub.readFile(path, start_line, max_lines);
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_write_file",
    "Write or overwrite a text file inside the container workspace safely without shell escaping issues.",
    {
      path: z.string().min(1),
      content: z.string(),
    },
    async ({ path, content }) => {
      const data = await stub.writeFile(path, content);
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_git_commit_push",
    "Commit workspace changes with Agent-Origin/Agent-Harness trailers, push branch, optionally create PR, and register origin route.",
    {
      repo: z.string().optional(),
      repo_dir: z.string().optional(),
      branch: z.string().min(1),
      message: z.string().min(1),
      create_pr: z.boolean().default(false),
      pr_title: z.string().optional(),
      pr_body: z.string().optional(),
      harness: HARNESS_ENUM.optional(),
      session_id: z.string().optional(),
      skip_hooks: z.boolean().default(true),
    },
    async ({ repo, repo_dir, branch, message, create_pr, pr_title, pr_body, harness, session_id, skip_hooks }) => {
      const data = await stub.gitCommitAndPush({
        repo,
        repoDir: repo_dir,
        branch,
        message,
        createPr: create_pr,
        prTitle: pr_title,
        prBody: pr_body,
        harness,
        sessionId: session_id,
        skipHooks: skip_hooks,
      });
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_wrangler_deploy",
    "Run wrangler dry-run or deploy inside the container using CLOUDFLARE_API_TOKEN.",
    {
      repo_dir: z.string().optional(),
      mode: z.enum(["dry-run", "deploy"]).default("dry-run"),
      env_name: z.string().optional(),
    },
    async ({ repo_dir, mode, env_name }) => {
      const data = await stub.wranglerAction(repo_dir, mode, env_name);
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_snapshot_save",
    "Save a container filesystem snapshot and optionally stop the container instance to stop billing.",
    {
      stop_after: z.boolean().default(false),
    },
    async ({ stop_after }) => {
      const data = await stub.saveSnapshot(stop_after);
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  return server;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "cf-dev-computer", version: "0.3.0" });
    }
    if (url.pathname !== "/mcp") {
      return new Response("Not Found", { status: 404 });
    }
    if (!isAuthorized(request, env.MCP_AUTH_TOKEN)) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: {
          "Content-Type": "application/json",
          "WWW-Authenticate": "Bearer",
        },
      });
    }
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    const server = createServer(env);
    await server.connect(transport);
    return transport.handleRequest(request);
  },
};
