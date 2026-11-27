import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { resolveConfig } from "vite";

const root = fileURLToPath(new URL("../../../", import.meta.url));

test("domain Vite server actually denies private workspace paths and preserves frontend access", async () => {
  const config = await resolveConfig({ root, configFile: path.join(root, "vite.domain.config.ts") }, "serve");
  for (const name of [
    ".env",
    ".env.local",
    "private.pem",
    ".git/config",
    ".dev.vars",
    ".dev.vars.local",
    ".gstack/private.json",
    ".wrangler/private.json",
    ".wrangler.dev-remote.jsonc",
    "nested/.gstack/private.json",
    "nested/.wrangler/private.json",
  ]) {
    const absolute = path.join(root, name).replaceAll("\\", "/");
    assert.equal(config.fsDenyGlob(absolute), true, `private path not denied: ${name}`);
  }
  for (const name of ["index.html", "web/src/main.tsx", "ops/scripts/dev/domain-api-forward.mjs"]) {
    assert.equal(config.fsDenyGlob(path.join(root, name).replaceAll("\\", "/")), false, name);
  }
  assert.equal(config.fsDenyGlob(path.join(config.cacheDir, "deps/react-dom_client.js").replaceAll("\\", "/")), false);
});
