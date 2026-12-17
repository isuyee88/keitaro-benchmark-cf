import { spawnSync } from "node:child_process";

function run(cmd, args, input) {
  const res = spawnSync(cmd, args, {
    stdio: input !== undefined ? ["pipe", "inherit", "inherit"] : "inherit",
    input,
    env: process.env,
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

run("npm", ["run", "deploy"]);

if (process.env.CLOUDFLARE_API_TOKEN) {
  console.log("Syncing CLOUDFLARE_API_TOKEN secret to cf-dev-computer...");
  run("npx", ["wrangler", "secret", "put", "CLOUDFLARE_API_TOKEN"], process.env.CLOUDFLARE_API_TOKEN);
}

if (process.env.CF_DEV_COMPUTER_TOKEN) {
  console.log("Syncing MCP_AUTH_TOKEN secret to cf-dev-computer...");
  run("npx", ["wrangler", "secret", "put", "MCP_AUTH_TOKEN"], process.env.CF_DEV_COMPUTER_TOKEN);
}
