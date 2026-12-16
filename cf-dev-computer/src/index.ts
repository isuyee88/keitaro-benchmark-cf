import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { DevComputerDO, type Env } from "./computer-do";

export { DevComputerDO };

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
  const server = new McpServer({ name: "cf-dev-computer", version: "0.1.0" });
  const stub = getComputerStub(env, instanceName);

  server.tool(
    "vm_status",
    "Check container runtime state and latest saved snapshot ID.",
    {},
    async () => {
      const data = await stub.status();
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_exec",
    "Execute a shell command inside the Cloudflare Container virtual computer with GitHub/Cloudflare credentials injected.",
    {
      command: z.string().min(1),
      cwd: z.string().default("/workspace"),
      timeout_sec: z.number().int().min(5).max(600).default(180),
    },
    async ({ command, cwd, timeout_sec }) => {
      const data = await stub.execShell(command, cwd, timeout_sec);
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_git_commit_push",
    "Commit workspace changes with Agent-Origin/Agent-Harness trailers, push branch, optionally create PR, and register origin route.",
    {
      repo_dir: z.string().default("/workspace/keitaro-benchmark-cf"),
      branch: z.string().min(1),
      message: z.string().min(1),
      create_pr: z.boolean().default(false),
      pr_title: z.string().optional(),
      pr_body: z.string().optional(),
      harness: z.enum(["gemini-web", "dsh", "antigravity", "claude", "codex"]).default("gemini-web"),
      session_id: z.string().default(""),
    },
    async ({ repo_dir, branch, message, create_pr, pr_title, pr_body, harness, session_id }) => {
      const data = await stub.gitCommitAndPush({
        repoDir: repo_dir,
        branch,
        message,
        createPr: create_pr,
        prTitle: pr_title,
        prBody: pr_body,
        harness,
        sessionId: session_id,
      });
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  );

  server.tool(
    "vm_wrangler_deploy",
    "Run wrangler dry-run or deploy inside the container using CLOUDFLARE_API_TOKEN.",
    {
      repo_dir: z.string().default("/workspace/keitaro-benchmark-cf"),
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
      return Response.json({ status: "ok", service: "cf-dev-computer" });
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
