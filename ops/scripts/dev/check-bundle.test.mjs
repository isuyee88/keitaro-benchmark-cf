import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./check-bundle.mjs", import.meta.url));

function check(html, assets) {
  const root = mkdtempSync(join(tmpdir(), "track-bundle-test-"));
  const client = join(root, "dist", "client");
  mkdirSync(join(client, "assets"), { recursive: true });
  try {
    if (html !== null) writeFileSync(join(client, "index.html"), html);
    for (const [name, code] of Object.entries(assets)) writeFileSync(join(client, "assets", name), code);
    return spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
  } finally {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(root.startsWith(join(tmpdir(), "track-bundle-test-")));
    rmSync(root, { recursive: true, force: true });
  }
}

test("bundle gate measures the actual HTML entry even when a shared chunk is also named index", () => {
  const result = check('<script type="module" crossorigin src="/assets/index-entry.js"></script>', {
    "index-entry.js": 'console.log("entry");',
    "index-shared.js": "export const value = 1;",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /index-entry\.js raw=.*PASS/);
  assert.match(result.stdout, /lazy index-shared\.js/);
});

test("bundle gate accepts one relative local entry and ignores inline bootstrap scripts", () => {
  const result = check('<script>window.ready=true</script><script type="module" src="assets/app.js"></script>', {
    "app.js": "console.log(1);",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /app\.js raw=.*PASS/);
});

for (const [name, html] of [
  ["missing HTML", null],
  ["missing module entry", "<html><body></body></html>"],
  [
    "multiple entries",
    '<script type="module" src="/assets/index-a.js"></script><script type="module" src="/assets/index-b.js"></script>',
  ],
  ["external entry", '<script type="module" src="https://other.example/assets/index-a.js"></script>'],
  ["parent traversal", '<script type="module" src="/assets/../index-a.js"></script>'],
  ["missing entry file", '<script type="module" src="/assets/missing.js"></script>'],
]) {
  test(`bundle gate fails closed for ${name}`, () => {
    const result = check(html, { "index-a.js": "console.log(1);" });
    assert.equal(result.status, 2, result.stdout + result.stderr);
  });
}

test("bundle gate still rejects an entry exceeding the 200 KiB gzip budget (#405)", () => {
  const result = check('<script type="module" src="/assets/index-entry.js"></script>', {
    "index-entry.js": `export const data = "${randomBytes(300_000).toString("base64")}";`,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /limit=200 kB → FAIL/);
});

for (const misleading of ['data-src="/assets/small.js"', "data-note=' src=\"/assets/small.js\"'"]) {
  test(`bundle gate never substitutes metadata for the real src: ${misleading}`, () => {
    const result = check(`<script type="module" ${misleading} src="/assets/index-large.js"></script>`, {
      "small.js": "console.log(1);",
      "index-large.js": `export const data = "${randomBytes(300_000).toString("base64")}";`,
    });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /index-large\.js raw=.*FAIL/);
  });
}

test("bundle gate does not mistake data-type for module type", () => {
  const result = check('<script data-type="module" src="/assets/index-a.js"></script>', {
    "index-a.js": "console.log(1);",
  });
  assert.equal(result.status, 2, result.stdout + result.stderr);
});

test("bundle copy guard ignores minified function arguments and comments", () => {
  const result = check('<script type="module" src="/assets/app.js"></script>', {
    "app.js": 'this.addDetector(F3); /* "(F1)" */ const label="Search";',
  });
  assert.equal(result.status, 0, result.stderr);
});

for (const code of [
  'const label="Missing (F3)";',
  'const label="issue \\u0023531";',
  "const label=`Search ${value} in this milestone`;",
]) {
  test(`bundle copy guard rejects actual string annotation: ${code}`, () => {
    const result = check('<script type="module" src="/assets/app.js"></script>', { "app.js": code });
    assert.equal(result.status, 1, result.stdout + result.stderr);
  });
}
