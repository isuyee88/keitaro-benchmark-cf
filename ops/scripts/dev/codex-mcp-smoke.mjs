#!/usr/bin/env node
// Standalone HTTP evidence only: does not prove the merged Codex runtime is healthy.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "smol-toml";

export const SERVER_POLICIES = Object.freeze({
  cloudflare_api: {
    url: "https://mcp.cloudflare.com/mcp",
    tool: "docs",
    arguments: { query: "Workers custom domains" },
    allowedTools: ["search", "docs"],
    // 仅 OAuth（WWW-Authenticate: Bearer realm="OAuth"）；独立 HTTP 探针无凭据 → unavailable，不计 fail。
    oauthOnly: true,
  },
  cloudflare_docs: {
    url: "https://docs.mcp.cloudflare.com/mcp",
    tool: "search_cloudflare_documentation",
    arguments: { query: "Workers compatibility_date" },
    allowedTools: ["search_cloudflare_documentation"],
  },
  openaiDeveloperDocs: {
    url: "https://developers.openai.com/mcp",
    tool: "search_openai_docs",
    arguments: { query: "Codex CLI MCP configuration", limit: 1 },
    allowedTools: ["search_openai_docs", "fetch_openai_doc", "list_openai_api_specs", "get_openai_api_reference"],
  },
  context7: {
    url: "https://mcp.context7.com/mcp",
    tool: "resolve-library-id",
    arguments: { libraryName: "hono", query: "Hono routing documentation" },
    allowedTools: ["resolve-library-id", "query-docs"],
  },
  github: {
    url: "https://api.githubcopilot.com/mcp/",
    tool: "get_me",
    arguments: {},
    allowedTools: [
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

class ProbeFailure extends Error {
  constructor(code, status = "fail") {
    super(code);
    this.code = code;
    this.status = status;
  }
}
const fail = (code, status) => {
  throw new ProbeFailure(code, status);
};
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const versions = ["2025-03-26", "2025-06-18", "2025-11-25"];

function decodeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return fail("protocol.invalid_json");
  }
}
function rpcResult(message, id) {
  if (!record(message) || message.jsonrpc !== "2.0" || message.id !== id) return fail("protocol.unexpected_response");
  if ("error" in message) return fail("protocol.rpc_error");
  if (!record(message.result)) return fail("protocol.invalid_result");
  return message.result;
}
export function parseRpcResponse(text, contentType, id) {
  const type = contentType.split(";", 1)[0].trim().toLowerCase();
  if (type === "application/json") return rpcResult(decodeJson(text), id);
  if (type !== "text/event-stream") return fail("protocol.content_type");
  // Only dispatch complete SSE events. Comments and notifications are not results.
  const events = text.split(/\r?\n\r?\n/).slice(0, -1);
  for (const event of events) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) continue;
    const message = decodeJson(data);
    if (record(message) && message.id === id) return rpcResult(message, id);
  }
  return fail("protocol.unexpected_response");
}

async function abortable(operation, signal) {
  if (signal.aborted) return fail("network.timeout", "unavailable");
  let onAbort;
  const timeout = new Promise((_, reject) => {
    onAbort = () => reject(new ProbeFailure("network.timeout", "unavailable"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
function discardBody(response) {
  try {
    void response.body?.cancel().catch(() => {});
  } catch {
    /* Cleanup must never replace sanitized evidence. */
  }
}
async function readRpc(response, id, signal, maxBytes) {
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.body) return fail("protocol.empty_response");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) return parseRpcResponse(text + decoder.decode(), contentType, id);
      bytes += value.byteLength;
      if (bytes > maxBytes) return fail("protocol.response_too_large");
      text += decoder.decode(value, { stream: true });
      if (contentType.toLowerCase().startsWith("text/event-stream") && /\r?\n\r?\n/.test(text)) {
        try {
          return parseRpcResponse(text, contentType, id);
        } catch (error) {
          if (!(error instanceof ProbeFailure) || error.code !== "protocol.unexpected_response") throw error;
        }
      }
    }
  } finally {
    // A Streamable HTTP server may keep the stream open after its result.
    try {
      void reader.cancel().catch(() => {});
    } catch {
      /* No remote body in errors. */
    }
  }
}

function validateConfig(name, config) {
  const policy = Object.hasOwn(SERVER_POLICIES, name) ? SERVER_POLICIES[name] : null;
  if (!policy) return fail("config.unknown_server");
  if (!record(config)) return fail("config.missing");
  if (config.enabled !== true) return fail("config.disabled", "unavailable");
  if (config.url !== policy.url) return fail("config.endpoint");
  const headers = config.http_headers ?? {};
  const expectedHeaders = name === "github" ? { "X-MCP-Readonly": "true" } : {};
  if (
    !record(headers) ||
    Object.keys(headers).length !== Object.keys(expectedHeaders).length ||
    Object.entries(expectedHeaders).some(([key, value]) => headers[key] !== value)
  )
    return fail("config.headers");
  if (
    (config.env_http_headers && Object.keys(config.env_http_headers).length) ||
    (config.env && Object.keys(config.env).length)
  )
    return fail("config.credentials");
  if (
    (name === "github" && config.bearer_token_env_var !== "GITHUB_TOKEN") ||
    (name !== "github" && config.bearer_token_env_var)
  )
    return fail("config.credentials");
  if (
    config.enabled_tools !== undefined &&
    (!Array.isArray(config.enabled_tools) ||
      !config.enabled_tools.includes(policy.tool) ||
      config.enabled_tools.some((tool) => !policy.allowedTools.includes(tool)))
  )
    return fail("config.tool_allowlist");
  if (
    config.disabled_tools !== undefined &&
    (!Array.isArray(config.disabled_tools) || config.disabled_tools.includes(policy.tool))
  )
    return fail("config.tool_disabled");
  return policy;
}

export async function probeServer(
  name,
  config,
  { fetch: request = globalThis.fetch, env = process.env, timeoutMs = 45000, maxResponseBytes = 2 * 1024 * 1024 } = {},
) {
  const started = performance.now();
  const controller = new AbortController();
  let timer;
  let stage = "configuration";
  let evidenceLevel = "none";
  let probeTool;
  let toolsListed = false;
  try {
    const policy = validateConfig(name, config);
    probeTool = policy.tool;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || !Number.isInteger(maxResponseBytes) || maxResponseBytes < 1)
      return fail("arguments.invalid");
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    if (policy.oauthOnly) return fail("auth.oauth_required", "unavailable");
    if (name === "github") {
      if (typeof env.GITHUB_TOKEN !== "string" || !env.GITHUB_TOKEN.trim()) return fail("auth.missing", "unavailable");
      if (/[^\x21-\x7e]/.test(env.GITHUB_TOKEN)) return fail("auth.invalid");
      headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
      headers["X-MCP-Readonly"] = "true";
    }
    timer = setTimeout(() => controller.abort(), timeoutMs);
    let sessionHeaders = {};
    let id = 0;
    const send = async (method, params, notification = false) => {
      const requestId = notification ? undefined : ++id;
      const response = await abortable(
        request(policy.url, {
          method: "POST",
          redirect: "error",
          signal: controller.signal,
          headers: { ...headers, ...sessionHeaders },
          body: JSON.stringify({
            jsonrpc: "2.0",
            ...(notification ? {} : { id: requestId }),
            method,
            ...(params === undefined ? {} : { params }),
          }),
        }),
        controller.signal,
      );
      if (!response.ok) {
        discardBody(response);
        return fail(`http.${response.status}`, "unavailable");
      }
      if (notification) {
        discardBody(response);
        return null;
      }
      const result = await readRpc(response, requestId, controller.signal, maxResponseBytes);
      if (method === "initialize") {
        if (
          !versions.includes(result.protocolVersion) ||
          !record(result.capabilities) ||
          !record(result.capabilities.tools)
        )
          return fail("protocol.initialize");
        const session = response.headers.get("mcp-session-id");
        if (session && (session.length > 1024 || /[^\x21-\x7e]/.test(session))) return fail("protocol.session");
        sessionHeaders = {
          "MCP-Protocol-Version": result.protocolVersion,
          ...(session ? { "Mcp-Session-Id": session } : {}),
        };
      }
      return result;
    };
    stage = "initialize";
    await send("initialize", {
      protocolVersion: versions[0],
      capabilities: {},
      clientInfo: { name: "track-codex-mcp-smoke", version: "1" },
    });
    evidenceLevel = "handshake";
    await send("notifications/initialized", undefined, true);
    stage = "tools/list";
    let cursor;
    let discovered = false;
    for (let page = 0; page < 5; page += 1) {
      const listing = await send("tools/list", cursor ? { cursor } : {});
      if (!Array.isArray(listing.tools) || listing.tools.some((tool) => !record(tool) || typeof tool.name !== "string"))
        return fail("protocol.tool_list");
      toolsListed = true;
      evidenceLevel = "tools/list";
      if (listing.tools.some((tool) => tool.name === policy.tool)) {
        discovered = true;
        break;
      }
      if (listing.nextCursor === undefined) break;
      if (typeof listing.nextCursor !== "string" || !listing.nextCursor || listing.nextCursor.length > 4096)
        return fail("protocol.cursor");
      cursor = listing.nextCursor;
    }
    if (!discovered) return fail("tool.missing");
    stage = "tools/call";
    const result = await send("tools/call", { name: policy.tool, arguments: policy.arguments });
    if (result.isError === true) return fail("tool.error");
    if (
      !Array.isArray(result.content) ||
      !result.content.length ||
      result.content.some((content) => !record(content) || typeof content.type !== "string") ||
      (result.isError !== undefined && typeof result.isError !== "boolean")
    )
      return fail("protocol.tool_result");
    evidenceLevel = "tool-call";
    return {
      name,
      status: "pass",
      code: "tool.ok",
      stage,
      evidenceLevel,
      tool: probeTool,
      toolsListed,
      durationMs: Math.round(performance.now() - started),
    };
  } catch (error) {
    const failure =
      error instanceof ProbeFailure
        ? error
        : new ProbeFailure(controller.signal.aborted ? "network.timeout" : "network.error", "unavailable");
    return {
      name: Object.hasOwn(SERVER_POLICIES, name) ? name : "unknown",
      status: failure.status,
      code: failure.code,
      stage,
      evidenceLevel,
      ...(probeTool ? { tool: probeTool } : {}),
      toolsListed,
      durationMs: Math.round(performance.now() - started),
    };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export async function inspectMcp(root, { read = readFileSync, ...options } = {}) {
  const base = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    scope: "project-http-endpoints",
    environment: "standalone-http",
  };
  let servers;
  try {
    const config = parse(String(read(resolve(root, ".codex/config.toml"), "utf8")).replace(/^\uFEFF/, ""));
    if (!record(config.mcp_servers)) return fail("config.invalid");
    servers = config.mcp_servers;
  } catch {
    return { ...base, status: "fail", code: "config.invalid", results: [] };
  }
  const results = await Promise.all(
    Object.keys(SERVER_POLICIES).map((name) => probeServer(name, servers[name], options)),
  );
  const status = results.some((entry) => entry.status === "fail")
    ? "fail"
    : results.some((entry) => entry.status === "unavailable")
      ? "unavailable"
      : "pass";
  return { ...base, status, results };
}
export function smokeExitCode(result) {
  return result.status === "pass" ? 0 : result.status === "unavailable" ? 2 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result =
    process.argv.length > 2
      ? {
          schemaVersion: 1,
          status: "fail",
          code: "arguments.invalid",
          usage: "node [--use-env-proxy] ops/scripts/dev/codex-mcp-smoke.mjs",
          results: [],
        }
      : await inspectMcp(fileURLToPath(new URL("../../../", import.meta.url)));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = smokeExitCode(result);
}
