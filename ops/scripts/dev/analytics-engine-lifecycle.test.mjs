import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { analyticsEngineLifecycleSource, prepareAnalyticsEngineLifecycle } from "./analytics-engine-lifecycle.mjs";

// Exact upstream 5.20261101.0-beta module, including its trailing newline.
const ORIGINAL = `// src/workers/analytics-engine/analytics-engine.worker.ts
var LocalAnalyticsEngineDataset = class {
  constructor(env) {
    this.env = env;
  }
  env;
  writeDataPoint(event) {
    this.env.remote && this.env.remote.writeDataPoint(event).catch((error) => {
      console.error(
        \`Failed to write data point to Analytics Engine dataset "\${this.env.dataset}":\`,
        error
      );
    });
  }
};
function analytics_engine_worker_default(env) {
  return new LocalAnalyticsEngineDataset(env);
}
export {
  analytics_engine_worker_default as default
};
`;
const VERSIONS = { pluginVersion: "1.70.0", miniflareVersion: "5.20261116.0-beta" };
const HASH = (source) => createHash("sha256").update(source).digest("hex");
const PATCHED_HASH = "42b004b482d12382839d6b96e9e88ca257edb122b66ea2af51fec3bc9649507f";

function fixture(
  t,
  { source = ORIGINAL, pluginVersion = VERSIONS.pluginVersion, miniflareVersion = VERSIONS.miniflareVersion } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "track-ae-lifecycle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const plugin = join(root, "node_modules/@cloudflare/vite-plugin");
  const miniflare = join(plugin, "node_modules/miniflare");
  const worker = join(miniflare, "dist/src/workers/analytics-engine/analytics-engine.worker.js");
  const put = (path, content) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  put(join(root, "package.json"), '{"type":"module"}');
  put(
    join(plugin, "package.json"),
    JSON.stringify({
      name: "@cloudflare/vite-plugin",
      version: pluginVersion,
      exports: { ".": { import: "./dist/index.mjs" } },
    }),
  );
  put(join(plugin, "dist/index.mjs"), "export {};\n");
  put(
    join(miniflare, "package.json"),
    JSON.stringify({ name: "miniflare", version: miniflareVersion, main: "dist/src/index.js" }),
  );
  put(join(miniflare, "dist/src/index.js"), "");
  put(worker, source);
  return { root, plugin, miniflare, worker };
}

function dataset(source, env, retained, errors) {
  const executable =
    source
      .replace(/^import entrypoints from "cloudflare-internal:workers";\n/, "")
      .replace(/export \{\n {2}analytics_engine_worker_default as default\n\};\n$/, "") +
    "\nanalytics_engine_worker_default(env);";
  return vm.runInNewContext(executable, {
    env,
    entrypoints: { waitUntil: (promise) => retained.push(promise) },
    console: { error: (...args) => errors.push(args) },
  });
}

function assertCollectedEvents(actual, expected) {
  assert.equal(actual.length, expected.length);
  // Independent waitUntil forwards may finish in any order. Keep every field and
  // duplicate in the comparison; neither a dropped nor a repeated event can pass.
  const key = (event) => JSON.stringify([event.indexes, event.blobs, event.doubles]);
  const compare = (left, right) => key(left).localeCompare(key(right));
  assert.deepEqual(actual.toSorted(compare), expected.toSorted(compare));
}

test("loopback collector requires exact-once complete events without imposing completion order", () => {
  const expected = [0, 1, 2].map((i) => ({ indexes: ["loopback-only"], blobs: [String(i)], doubles: [i] }));
  assertCollectedEvents([expected[2], expected[0], expected[1]], expected);
  for (const invalid of [
    expected.slice(1),
    [...expected, expected[0]],
    [expected[0], expected[0], expected[2]],
    [expected[0], { ...expected[1], doubles: [99] }, expected[2]],
    [expected[0], { ...expected[1], indexes: ["wrong-dataset"] }, expected[2]],
  ])
    assert.throws(() => assertCollectedEvents(invalid, expected), assert.AssertionError);
});

test("patch preserves the reviewed exact module and is idempotent", () => {
  const patched = analyticsEngineLifecycleSource(ORIGINAL, VERSIONS);
  assert.equal(HASH(patched), PATCHED_HASH);
  assert.equal(analyticsEngineLifecycleSource(patched, VERSIONS), patched);
});

test("empty-response lifecycle regression: original loses forwarding, patched retains it without awaiting", async () => {
  for (const [source, expected] of [
    [ORIGINAL, 0],
    [analyticsEngineLifecycleSource(ORIGINAL, VERSIONS), 1],
  ]) {
    const retained = [],
      errors = [],
      received = [];
    let active = true;
    const env = {
      dataset: "loopback",
      remote: {
        writeDataPoint: (event) =>
          new Promise((resolve) =>
            setImmediate(() => {
              if (active) received.push(event);
              resolve();
            }),
          ),
      },
    };
    const binding = dataset(source, env, retained, errors);
    const event = { blobs: ["local-only"] };
    assert.equal(binding.writeDataPoint(event), undefined);
    if (retained.length === 0) active = false; // A null response immediately ends the request.
    await new Promise((resolve) => setImmediate(resolve));
    await Promise.all(retained);
    assert.equal(received.length, expected);
    assert.equal(retained.length, expected);
    assert.equal(errors.length, 0);
  }
});

test("patch leaves offline writes as a synchronous no-op", () => {
  const retained = [],
    errors = [];
  const binding = dataset(analyticsEngineLifecycleSource(ORIGINAL, VERSIONS), { dataset: "offline" }, retained, errors);
  assert.equal(binding.writeDataPoint({ blobs: ["discarded"] }), undefined);
  assert.equal(retained.length, 0);
  assert.equal(errors.length, 0);
});

test("forwarding rejection is retained and handled by the existing catch", async () => {
  const retained = [],
    errors = [];
  const failure = new Error("fixture transport failed");
  const binding = dataset(
    analyticsEngineLifecycleSource(ORIGINAL, VERSIONS),
    { dataset: "fixture", remote: { writeDataPoint: () => Promise.reject(failure) } },
    retained,
    errors,
  );
  assert.equal(binding.writeDataPoint({}), undefined);
  assert.equal(retained.length, 1);
  await Promise.all(retained);
  assert.equal(errors.length, 1);
  assert.equal(errors[0][1], failure);
});

test("unknown versions or altered source fail closed", () => {
  for (const versions of [
    { ...VERSIONS, pluginVersion: "1.68.0" },
    { ...VERSIONS, miniflareVersion: "5.20261103.0-beta" },
  ]) {
    assert.throws(() => analyticsEngineLifecycleSource(ORIGINAL, versions), /review.*Analytics Engine/i);
  }
  assert.throws(() => analyticsEngineLifecycleSource(ORIGINAL + "\n", VERSIONS), /review.*Analytics Engine/i);
});

test("startup applies the exact patch once and leaves no partial temporary file", (t) => {
  const f = fixture(t);
  const before = readFileSync(join(f.plugin, "dist/index.mjs"), "utf8");
  assert.equal(prepareAnalyticsEngineLifecycle(f.root).state, "applied");
  assert.equal(HASH(readFileSync(f.worker)), PATCHED_HASH);
  assert.equal(prepareAnalyticsEngineLifecycle(f.root).state, "already-applied");
  assert.equal(readFileSync(join(f.plugin, "dist/index.mjs"), "utf8"), before);
  assert.deepEqual(readdirSync(dirname(f.worker)), ["analytics-engine.worker.js"]);
});

test("startup rejects dependency drift before changing any file", (t) => {
  for (const options of [
    { pluginVersion: "9.0.0" },
    { miniflareVersion: "9.0.0" },
    { source: ORIGINAL + "// drift\n" },
  ]) {
    const f = fixture(t, options);
    const before = readFileSync(f.worker, "utf8");
    assert.throws(() => prepareAnalyticsEngineLifecycle(f.root), /review.*Analytics Engine/i);
    assert.equal(readFileSync(f.worker, "utf8"), before);
  }
});

test("startup refuses a symlinked dependency outside this checkout", (t) => {
  const f = fixture(t),
    other = fixture(t);
  rmSync(f.miniflare, { recursive: true });
  symlinkSync(other.miniflare, f.miniflare, "junction");
  assert.throws(() => prepareAnalyticsEngineLifecycle(f.root), /checkout.*node_modules/i);
  assert.equal(readFileSync(other.worker, "utf8"), ORIGINAL);
});

test("startup refuses a shared node_modules directory outside this checkout", (t) => {
  const f = fixture(t),
    other = fixture(t);
  rmSync(join(f.root, "node_modules"), { recursive: true });
  symlinkSync(join(other.root, "node_modules"), join(f.root, "node_modules"), "junction");
  assert.throws(() => prepareAnalyticsEngineLifecycle(f.root), /checkout.*node_modules/i);
  assert.equal(readFileSync(other.worker, "utf8"), ORIGINAL);
});

test("startup refuses a resolved module whose package identity is not Miniflare", (t) => {
  const f = fixture(t);
  writeFileSync(
    join(f.miniflare, "package.json"),
    JSON.stringify({ name: "different-package", main: "dist/src/index.js" }),
  );
  assert.throws(() => prepareAnalyticsEngineLifecycle(f.root), /review.*Analytics Engine/i);
  assert.equal(readFileSync(f.worker, "utf8"), ORIGINAL);
});

test("startup does not fall back to a global installation when the checkout is incomplete", (t) => {
  const f = fixture(t);
  rmSync(join(f.plugin, "dist"), { recursive: true });
  assert.throws(() => prepareAnalyticsEngineLifecycle(f.root), /Analytics Engine/i);
  assert.ok(existsSync(f.worker));
});

test("native Miniflare forwards an immediate empty 302 to a loopback collector", { timeout: 20000 }, async (t) => {
  const pluginRoot = new URL("../../../node_modules/@cloudflare/vite-plugin/", import.meta.url);
  const requirePlugin = createRequire(new URL("package.json", pluginRoot));
  const { Miniflare } = requirePlugin("miniflare");
  const modulePath = join(
    dirname(requirePlugin.resolve("miniflare")),
    "workers/analytics-engine/analytics-engine.worker.js",
  );
  const fs = requirePlugin("node:fs");
  const originalRead = fs.readFileSync;
  let sourceInjections = 0;
  // The installed module is embedded lazily. Inject only this module's reviewed source in
  // memory, keeping npm's installed tree untouched even on a clean npm ci installation.
  t.mock.method(fs, "readFileSync", (path, ...args) => {
    if (String(path) !== modulePath) return originalRead(path, ...args);
    sourceInjections++;
    return analyticsEngineLifecycleSource(ORIGINAL, VERSIONS);
  });
  const bundle = originalRead(new URL("dist/index.mjs", pluginRoot), "utf8");
  const match = bundle.match(/var ProxyServerWorker_default = ("(?:[^"\\]|\\.)*");/);
  assert.ok(match, "review the retained proxy extraction after plugin changes");
  const events = [0, 1, 2].map((i) => ({ indexes: ["loopback-only"], blobs: [String(i)], doubles: [i] }));
  const proxy = JSON.parse(match[1]);
  // Miniflare/workerd 会在 os.tmpdir() 下自建内部状态目录；受限 Windows 沙箱（如本机运行环境）
  // 只允许写仓库内路径，系统临时目录会以 `CreateDirectory … 拒绝访问` 失败。把本次运行的
  // 临时根放到 checkout 内（`.tmp-*` 已被 .gitignore 忽略），测完恢复环境并清理，保持确定性且不放宽断言。
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const tempRoot = mkdtempSync(join(repoRoot, ".tmp-ae-lifecycle-"));
  const previousTmp = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
  process.env.TMPDIR = process.env.TMP = process.env.TEMP = tempRoot;
  let collector, writer;
  try {
    collector = new Miniflare({
      host: "127.0.0.1",
      port: 0,
      cf: false,
      workers: [
        {
          config: {
            name: "ae-lifecycle-collector",
            compatibilityDate: "2026-11-01",
            env: {},
            manifest: {
              mainModule: "index.mjs",
              modules: {
                "index.mjs": {
                  type: "esm",
                  contents: `import proxy from './proxy.mjs';
const writes=[];let upgrades=0;
class AnalyticsEngine { writeDataPoint(event){writes.push(event);} }
const dataset=new AnalyticsEngine();
export default {fetch(request,env,ctx){const url=new URL(request.url);
if(url.pathname==='/writes')return Response.json({writes,upgrades});
if(request.headers.get('upgrade')?.toLowerCase()==='websocket')upgrades++;
return proxy.fetch(request,{EVENTS:dataset},ctx);}};`,
                },
                "proxy.mjs": { type: "esm", contents: proxy },
              },
            },
          },
        },
      ],
    });
    const origin = await collector.ready;
    assert.equal(origin.hostname, "127.0.0.1");
    writer = new Miniflare({
      host: "127.0.0.1",
      port: 0,
      cf: false,
      workers: [
        {
          config: {
            name: "ae-lifecycle-writer",
            compatibilityDate: "2026-11-01",
            manifest: {
              mainModule: "index.mjs",
              modules: {
                "index.mjs": {
                  type: "esm",
                  contents: `const events=${JSON.stringify(events)};let i=0;
export default {fetch(request,env){env.EVENTS.writeDataPoint(events[i++]);return new Response(null,{status:302,headers:{Location:'http://localhost/not-followed'}});}};`,
                },
              },
            },
            env: { EVENTS: { type: "analytics-engine-dataset", name: "loopback-only", dev: { remote: true } } },
          },
          dev: { remoteProxyConnectionString: origin },
        },
      ],
    });
    for (let i = 0; i < events.length; i++) {
      const response = await writer.dispatchFetch("http://localhost/", { redirect: "manual" });
      assert.equal(response.status, 302);
      assert.equal(await response.text(), "");
    }
    const deadline = Date.now() + 10000;
    let observed;
    do {
      observed = await (await collector.dispatchFetch(new URL("/writes", origin))).json();
      if (observed.writes.length === events.length) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    assertCollectedEvents(observed.writes, events);
    assert.equal(observed.upgrades, 3);
    assert.equal(sourceInjections, 1);
  } finally {
    await writer?.dispose();
    await collector?.dispose();
    for (const [key, value] of Object.entries(previousTmp)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
