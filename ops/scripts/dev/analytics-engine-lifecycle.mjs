import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

const PLUGIN_VERSION = "1.70.0";
const MINIFLARE_VERSION = "5.20261116.0-beta";
const ORIGINAL_SHA256 = "d0abe3e17941719cd12014115eeb136aabc3dd65fcfd3b67b1cb381794bc36e4";
const PATCHED_SHA256 = "42b004b482d12382839d6b96e9e88ca257edb122b66ea2af51fec3bc9649507f";
const sha256 = (source) => createHash("sha256").update(source).digest("hex");
const review = () =>
  new Error("Review the Analytics Engine development lifecycle patch after dependency or source changes.");

/** This compatibility patch belongs only to local remote-binding development, never application code. */
export function analyticsEngineLifecycleSource(source, { pluginVersion, miniflareVersion }) {
  if (pluginVersion !== PLUGIN_VERSION || miniflareVersion !== MINIFLARE_VERSION) throw review();
  const hash = sha256(source);
  if (hash === PATCHED_SHA256) return source;
  if (hash !== ORIGINAL_SHA256) throw review();
  // Internal wrapped modules cannot import the public cloudflare:workers module. This is its
  // actual workerd waitUntil implementation; preserve synchronous void and the existing catch.
  const patched =
    'import entrypoints from "cloudflare-internal:workers";\n' +
    source
      .replace(
        "this.env.remote && this.env.remote.writeDataPoint(event).catch((error) => {",
        "this.env.remote && entrypoints.waitUntil(this.env.remote.writeDataPoint(event).catch((error) => {",
      )
      .replace("    });\n  }", "    }));\n  }");
  if (sha256(patched) !== PATCHED_SHA256) throw review();
  return patched;
}

function contained(base, path) {
  const fromBase = relative(base, path);
  return fromBase !== ".." && !fromBase.startsWith("..\\") && !fromBase.startsWith("../") && !isAbsolute(fromBase);
}

function localPath(modules, path) {
  const actual = realpathSync(path);
  if (!contained(modules, actual))
    throw new Error("Analytics Engine lifecycle patch requires checkout-local node_modules.");
  return actual;
}

function packageAtEntry(modules, entry, name) {
  let directory = dirname(localPath(modules, entry));
  while (contained(modules, directory)) {
    const path = join(directory, "package.json");
    if (existsSync(path)) {
      const data = JSON.parse(readFileSync(localPath(modules, path), "utf8"));
      if (data.name === name) return { directory, version: data.version };
    }
    directory = dirname(directory);
  }
  throw review();
}

/** Resolve from this checkout's Vite plugin, not the unrelated root Wrangler/Miniflare version. */
export function prepareAnalyticsEngineLifecycle(root) {
  let modules, miniflare, pluginVersion;
  try {
    const checkout = realpathSync(resolve(root));
    const expectedModules = join(checkout, "node_modules");
    modules = realpathSync(expectedModules);
    if (relative(expectedModules, modules) !== "")
      throw new Error("Analytics Engine lifecycle patch requires checkout-local node_modules.");
    // The plugin is ESM-only and does not export package.json for require.resolve(). Anchor
    // createRequire at its verified local manifest, exactly as its installed imports resolve.
    const pluginManifest = localPath(modules, join(modules, "@cloudflare/vite-plugin/package.json"));
    const plugin = JSON.parse(readFileSync(pluginManifest, "utf8"));
    if (plugin.name !== "@cloudflare/vite-plugin") throw review();
    localPath(modules, join(dirname(pluginManifest), "dist/index.mjs"));
    pluginVersion = plugin.version;
    const pluginRequire = createRequire(pluginManifest);
    miniflare = packageAtEntry(modules, pluginRequire.resolve("miniflare"), "miniflare");
  } catch (error) {
    if (error.message?.includes("checkout-local")) throw error;
    throw review();
  }
  const worker = localPath(
    modules,
    join(miniflare.directory, "dist/src/workers/analytics-engine/analytics-engine.worker.js"),
  );
  const original = readFileSync(worker, "utf8");
  const patched = analyticsEngineLifecycleSource(original, { pluginVersion, miniflareVersion: miniflare.version });
  if (patched === original) return { state: "already-applied", sha256: PATCHED_SHA256 };
  const temporary = `${worker}.track-ae-${randomUUID()}.tmp`;
  let created = false;
  try {
    const fd = openSync(temporary, "wx", 0o644);
    created = true;
    try {
      writeFileSync(fd, patched);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const currentHash = sha256(readFileSync(worker));
    if (currentHash !== ORIGINAL_SHA256 && currentHash !== PATCHED_SHA256) throw review();
    renameSync(temporary, worker);
    created = false;
    if (sha256(readFileSync(worker)) !== PATCHED_SHA256) throw review();
  } finally {
    if (created) unlinkSync(temporary);
  }
  return { state: "applied", sha256: PATCHED_SHA256 };
}
