import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { loadConfigFromFile } from "vite";

test("domain Vite server denies private workspace files", async () => {
  const loaded = await loadConfigFromFile(
    { command: "serve", mode: "development" },
    path.resolve("vite.domain.config.ts"),
    process.cwd(),
  );
  assert.ok(loaded?.config);
  const deny = loaded.config.server.fs.deny;
  for (const pattern of [".dev.vars", ".dev.vars.*", ".gstack", ".gstack/**", ".wrangler", ".wrangler/**"]) {
    assert.ok(deny.includes(pattern), `missing fs deny pattern ${pattern}`);
  }
});
