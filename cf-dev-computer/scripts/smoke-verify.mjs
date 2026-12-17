const baseUrl = process.env.CF_DEV_COMPUTER_URL;
const authToken = process.env.CF_DEV_COMPUTER_TOKEN;

if (!baseUrl || !authToken) {
  console.error("Missing CF_DEV_COMPUTER_URL or CF_DEV_COMPUTER_TOKEN");
  process.exit(1);
}

const cleanBase = baseUrl.replace(/\/$/, "");
const health = await fetch(cleanBase + "/health");
if (!health.ok) {
  throw new Error("Health check failed: " + health.status);
}
console.log("HEALTH_OK", await health.json());

const rpcRes = await fetch(cleanBase + "/mcp", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: "Bearer " + authToken,
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "vm_exec",
      arguments: {
        command:
          "node -v && git --version && gh --version && npx wrangler --version && gh auth status && npx wrangler whoami",
        timeout_sec: 120,
      },
    },
  }),
});

if (!rpcRes.ok) {
  throw new Error("MCP call failed: " + rpcRes.status + " " + (await rpcRes.text()));
}
const payload = await rpcRes.json();
console.log("SMOKE_RESULT", JSON.stringify(payload));
