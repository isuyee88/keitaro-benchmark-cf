import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const probe = fileURLToPath(new URL("./latency-probe.mjs", import.meta.url));

function runProbe(...args) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [probe, ...args],
      { timeout: 10_000, env: { ...process.env, NODE_OPTIONS: "", NODE_USE_ENV_PROXY: "0" } },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") return reject(error);
        resolve({ code: error?.code ?? 0, stdout, stderr });
      },
    );
  });
}

async function serve(t, handler) {
  const server = createServer(handler);
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

test("measures the first hop of a redirect and redacts the URL", async (t) => {
  const requests = [];
  const origin = await serve(t, (req, res) => {
    requests.push([req.method, req.url]);
    if (req.url.startsWith("/c/")) {
      res.writeHead(302, {
        location: "/destination-secret",
        "server-timing": 'ph-route;dur=1, worker;dur=4.25, cf;desc="ignored; worker;dur=999"',
      });
      res.end();
    } else {
      res.writeHead(200, { "server-timing": "worker;dur=999" });
      res.end();
    }
  });

  const { code, stdout, stderr } = await runProbe(`${origin}/c/path-secret?sig=query-secret#fragment-secret`, "1");
  assert.equal(code, 0);
  assert.deepEqual(requests, [["GET", "/c/path-secret?sig=query-secret"]]);
  assert.doesNotMatch(stdout + stderr, /secret/);
  const result = JSON.parse(stdout);
  assert.equal(result.url, origin);
  assert.equal(result.n, 1);
  assert.equal(result.successful, 1);
  assert.equal(result.failed, 0);
  assert.deepEqual(result.status_counts, { 302: 1 });
  assert.equal(result.metric, "first_hop_ttfb_ms");
  assert.ok(Number.isFinite(result.p95) && result.p95 >= 0);
  assert.equal(result.worker_ms.n, 1);
  assert.equal(result.worker_ms.p95, 4.25);
});

test("strict 302 rejects partial success and separates cache sources", async (t) => {
  let requests = 0;
  const origin = await serve(t, (_req, res) => {
    requests++;
    if (requests === 1) res.writeHead(200);
    else if (requests === 2) res.writeHead(302, { location: "https://unexpected.invalid/private" });
    else res.writeHead(302, { location: "/fixture?token=private", "server-timing": "cfg-src:d1;dur=0, worker;dur=4" });
    res.end();
  });
  const { code, stdout, stderr } = await runProbe(`${origin}/c/fixture`, "3", "1000", `${origin}/fixture`);
  const result = JSON.parse(stdout);
  assert.equal(requests, 3);
  assert.equal(code, 1);
  assert.equal(result.successful, 1);
  assert.equal(result.acceptance.passed, false);
  assert.equal(result.acceptance.wrong_destination, 1);
  assert.equal(result.by_config_source.d1.n, 1);
  assert.doesNotMatch(stdout + stderr, /private|unexpected/);
});

test("strict 302 reports the 200ms/200-sample contract and never passes with fewer samples", async (t) => {
  let requests = 0;
  const origin = await serve(t, (_req, res) => {
    requests++;
    res.writeHead(302, { location: "/fixture?click=private" });
    res.end();
  });
  const { code, stdout } = await runProbe(`${origin}/c/fixture`, "3", "2000", `${origin}/fixture`);
  const result = JSON.parse(stdout);
  assert.equal(requests, 3);
  assert.equal(result.successful, 3);
  assert.equal(result.failed, 0);
  assert.ok(Number.isFinite(result.p95) && result.p95 >= 0);
  assert.equal(result.acceptance.p95_below_ms, 200);
  assert.equal(result.acceptance.min_samples, 200);
  // Exact threshold boundaries are covered deterministically in latency-probe-evidence.test.mjs.
  assert.equal(result.acceptance.passed, false);
  assert.equal(code, 1);
  assert.equal(result.by_config_source.unknown.n, 3);
  assert.equal(result.by_temperature.unknown, 3);
  assert.equal(result.worker_ms.missing, 3);
});

test("strict 302 reports the explicitly requested threshold", async (t) => {
  const origin = await serve(t, (_req, res) => {
    res.writeHead(302, { location: "/fixture" });
    res.end();
  });
  const args = [origin + "/fixture", "1", "2000", origin + "/fixture"];
  const { code, stdout } = await runProbe(...args, "150");
  assert.equal(code, 1);
  assert.equal(JSON.parse(stdout).acceptance.p95_below_ms, 150);
  const invalid = await runProbe(...args, "0");
  assert.equal(invalid.code, 2);
});

test("splits samples into hot and cold by config/capacity source", async (t) => {
  let requests = 0;
  const origin = await serve(t, (_req, res) => {
    requests++;
    const timing =
      requests === 1
        ? "worker;dur=9, cfg-src:d1;dur=0, cap-src:memo;dur=0"
        : "worker;dur=2, cfg-src:memo;dur=0, cap-src:cache;dur=0";
    res.writeHead(302, { location: "/fixture", "server-timing": timing });
    res.end();
  });
  const { stdout } = await runProbe(`${origin}/c/fixture`, "3", "2000", `${origin}/fixture`);
  const result = JSON.parse(stdout);
  assert.equal(result.by_temperature.cold.n, 1);
  assert.equal(result.by_temperature.hot.n, 2);
  assert.equal(result.by_temperature.unknown, 0);
  assert.equal(result.worker_by_temperature.cold.n, 1);
  assert.equal(result.worker_by_temperature.cold.p95, 9);
  assert.equal(result.worker_by_temperature.hot.n, 2);
  assert.equal(result.worker_by_temperature.hot.p95, 2);
  assert.deepEqual(result.cohort_evidence, { min_samples_per_cohort: 200, complete: false });
});

test("strict 302 uses a strict client P95 threshold, not Worker duration", async (t) => {
  const origin = await serve(t, (_req, res) => {
    res.setHeader("location", "/fixture");
    res.setHeader("server-timing", "worker;dur=1, cfg-src:memo;dur=0");
    res.writeHead(302);
    setTimeout(() => res.end(), 350);
  });
  const { code, stdout } = await runProbe(`${origin}/c/fixture`, "1", "2000", `${origin}/fixture`);
  const result = JSON.parse(stdout);
  assert.equal(code, 1);
  assert.ok(result.p95 >= 300);
  assert.equal(result.worker_ms.p95, 1);
  assert.equal(result.by_config_source.memo.n, 1);
});

test("excludes HTTP, timeout, and network failures from both timing summaries", async (t) => {
  let requests = 0;
  const origin = await serve(t, (req, res) => {
    switch (++requests) {
      case 1:
        res.writeHead(200, { "server-timing": "worker;dur=0" });
        res.flushHeaders(); // Leave the body open. Only the headers should be needed.
        break;
      case 2:
        res.writeHead(503, { "server-timing": "worker;dur=999" });
        res.end();
        break;
      case 3:
        res.writeHead(302, { "server-timing": "worker;dur=999" });
        res.end(); // This is missing the Location required for a redirect.
        break;
      case 4:
        res.writeHead(304, { location: "/unused", "server-timing": "worker;dur=999" });
        res.end();
        break;
      case 5:
        req.socket.destroy();
        break;
      // The last request receives no response headers and times out.
    }
  });

  const { code, stdout, stderr } = await runProbe(`${origin}/c/path-secret?sig=query-secret`, "6", "1000");
  assert.equal(code, 0);
  assert.doesNotMatch(stdout + stderr, /secret/);
  const result = JSON.parse(stdout);
  assert.equal(result.n, 6);
  assert.equal(result.successful, 1);
  assert.equal(result.failed, 5);
  assert.deepEqual(result.failures, { http_status: 3, timeout: 1, network_error: 1 });
  assert.deepEqual(result.status_counts, { 200: 1, 302: 1, 304: 1, 503: 1 });
  assert.ok(Number.isFinite(result.min));
  assert.equal(result.p95, result.min);
  assert.equal(result.max, result.min);
  assert.equal(result.worker_ms.n, 1);
  assert.equal(result.worker_ms.missing, 0);
  assert.equal(result.worker_ms.p95, 0);
});

test("reports missing and invalid Worker timing without dropping successful TTFB", async (t) => {
  const metrics = [undefined, "worker;dur=-1", 'cf;desc="ignore, worker;dur=500", worker;dur="2.5"'];
  let requests = 0;
  const origin = await serve(t, (_req, res) => {
    const metric = metrics[requests++];
    if (metric) res.setHeader("server-timing", metric);
    res.writeHead(204);
    res.end();
  });

  const { code, stdout } = await runProbe(origin, "3");
  assert.equal(code, 0);
  const result = JSON.parse(stdout);
  assert.equal(result.successful, 3);
  assert.equal(result.failed, 0);
  assert.equal(result.worker_ms.n, 1);
  assert.equal(result.worker_ms.missing, 2);
  assert.equal(result.worker_ms.p95, 2.5);
});

test("returns exit 1 and null timing summaries when all attempts fail", async (t) => {
  const origin = await serve(t, (_req, res) => {
    res.writeHead(403, { "server-timing": "worker;dur=500" });
    res.end();
  });

  const { code, stdout } = await runProbe(origin);
  assert.equal(code, 1);
  const result = JSON.parse(stdout);
  assert.equal(result.n, 20);
  assert.equal(result.successful, 0);
  assert.equal(result.failed, 20);
  assert.deepEqual(result.status_counts, { 403: 20 });
  assert.equal(result.p95, null);
  assert.equal(result.min, null);
  assert.equal(result.mean, null);
  assert.equal(result.worker_ms.n, 0);
  assert.equal(result.worker_ms.p95, null);
});

test("uses a redacted usage error for invalid arguments", async () => {
  for (const args of [
    [],
    ["not-a-url-secret"],
    ["http://user:password-secret@127.0.0.1/"],
    ["http://127.0.0.1/", "0"],
    ["http://127.0.0.1/", "1", "1.5"],
  ]) {
    const { code, stdout, stderr } = await runProbe(...args);
    assert.equal(code, 2);
    assert.equal(stdout, "");
    assert.match(stderr, /usage:/);
    assert.doesNotMatch(stderr, /secret/);
  }
});
