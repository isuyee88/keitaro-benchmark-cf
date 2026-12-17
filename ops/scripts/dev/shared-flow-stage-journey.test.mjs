import assert from "node:assert/strict";
import { test } from "node:test";
import * as journey from "./shared-flow-stage-journey.mjs";
const { runSharedFlowJourney } = journey;

const base = "http://127.0.0.1:8811";
const brandingVersion = "0123456789abcdef0123456789abcdef";

test("browser denies archive cleanup and unlisted GET and HEAD before forwarding", async () => {
  let intercept;
  const reached = [];
  const aborted = [];
  const denials = [];
  const stop = new Error("scope checks complete");
  const browser = {
    async newContext() {
      return {
        async route(_pattern, handler) {
          intercept = handler;
        },
        async newPage() {
          return {
            setDefaultTimeout() {},
            setDefaultNavigationTimeout() {},
            async addInitScript() {},
            on() {},
            async goto(url) {
              assert.equal(url, `${base}/login?next=%2Fflows%2Fnew`);
              for (const [method, path, type] of [
                ["GET", "/login", "document"],
                ["GET", "/login?next=%2Fflows%2Fnew", "document"],
                ["GET", "/login?next=%2F", "document"],
                ["GET", "/login?next=%2Fflows%2Fnew&extra=1", "document"],
                ["GET", "/api/report/over?dims=day", "fetch"],
                ["GET", "/api/admin/flows?campaign_id=45&fresh=1", "fetch"],
                ["GET", "/web/src/routes/FlowEditor.tsx", "script"],
                ["GET", `/api/branding/logo?v=${brandingVersion}`, "image"],
                ["GET", `/api/branding/favicon?v=${brandingVersion}`, "image"],
                ["GET", "/api/admin/archive?entity=offers", "fetch"],
                ["HEAD", "/api/admin/archive?entity=campaigns", "fetch"],
                ["GET", "/api/admin/archive", "script"],
                ["GET", "/api/admin/unlisted", "fetch"],
                ["GET", "/api/admin/flows?unlisted=1", "fetch"],
                ["GET", "/web/src/%2fapi%2fadmin%2farchive.ts", "script"],
                ["HEAD", "/unlisted", "document"],
                ["GET", `/api/branding/banner?v=${brandingVersion}`, "image"],
                ["GET", `/api/branding/logo?v=${brandingVersion}`, "script"],
                ["GET", `/api/branding/logo?v=${brandingVersion}&extra=1`, "image"],
                ["GET", "/api/branding/favicon?v=bad", "image"],
              ]) {
                await intercept({
                  request: () => ({ url: () => base + path, method: () => method, resourceType: () => type }),
                  continue: () => reached.push(`${method} ${path}`),
                  abort: () => aborted.push(`${method} ${path}`),
                });
              }
              throw stop;
            },
          };
        },
        async close() {},
      };
    },
  };
  await assert.rejects(
    runSharedFlowJourney({ base, browser, journal: { recordBrowserDenial: (category) => denials.push(category) } }),
    (error) => error === stop,
  );
  assert.deepEqual(reached, [
    "GET /login",
    "GET /login?next=%2Fflows%2Fnew",
    "GET /api/admin/flows?campaign_id=45&fresh=1",
    "GET /web/src/routes/FlowEditor.tsx",
    `GET /api/branding/logo?v=${brandingVersion}`,
    `GET /api/branding/favicon?v=${brandingVersion}`,
  ]);
  assert.equal(aborted.length, 14);
  assert.deepEqual(denials.slice(0, 3), ["local_document", "local_document", "local_api_read"]);
});

test("linux vite asset paths stay allowlisted and rum beacons are dropped without forwarding", async () => {
  let intercept;
  const reached = [];
  const aborted = [];
  const denials = [];
  const stop = new Error("scope checks complete");
  const beacon = (overrides = {}) => [{ name: "LCP", value: 1, id: "v1", delta: 1, path: "/login", ...overrides }];
  const browser = {
    async newContext() {
      return {
        async route(_pattern, handler) {
          intercept = handler;
        },
        async newPage() {
          return {
            setDefaultTimeout() {},
            setDefaultNavigationTimeout() {},
            async addInitScript() {},
            on() {},
            async goto() {
              // [method, path, resourceType, body, contentType]; CI has node_modules inside the
              // project root, so Vite serves the mantine-datatable layer CSS from its dist/ export.
              for (const [method, path, type, body, contentType] of [
                ["GET", "/node_modules/mantine-datatable/dist/styles.layer.css", "script"],
                ["GET", "/node_modules/@mantine/core/styles.layer.css", "script"],
                ["GET", "/node_modules/mantine-datatable/styles.layer.css", "script"],
                ["POST", "/api/rum", "fetch", beacon(), "application/json"],
                ["POST", "/api/rum", "fetch", beacon(), "text/plain"],
                ["POST", "/api/rum?extra=1", "fetch", beacon(), "application/json"],
                ["POST", "/api/rum", "fetch", beacon({ name: "OTHER" }), "application/json"],
                ["POST", "/api/rum", "fetch", beacon({ extra: true }), "application/json"],
                ["GET", "/api/rum", "fetch"],
              ]) {
                await intercept({
                  request: () => ({
                    url: () => base + path,
                    method: () => method,
                    resourceType: () => type,
                    headers: () => (contentType ? { "content-type": contentType } : {}),
                    postDataJSON: () => body,
                  }),
                  continue: () => reached.push(`${method} ${path}`),
                  abort: () => aborted.push(`${method} ${path}`),
                });
              }
              throw stop;
            },
          };
        },
        async close() {},
      };
    },
  };
  await assert.rejects(
    runSharedFlowJourney({ base, browser, journal: { recordBrowserDenial: (category) => denials.push(category) } }),
    (error) => error === stop,
  );
  assert.deepEqual(reached, [
    "GET /node_modules/mantine-datatable/dist/styles.layer.css",
    "GET /node_modules/@mantine/core/styles.layer.css",
  ]);
  assert.deepEqual(aborted, [
    "GET /node_modules/mantine-datatable/styles.layer.css",
    "POST /api/rum",
    "POST /api/rum",
    "POST /api/rum?extra=1",
    "POST /api/rum",
    "POST /api/rum",
    "GET /api/rum",
  ]);
  assert.deepEqual(denials, [
    "local_resource",
    "local_write",
    "local_write",
    "local_write",
    "local_write",
    "local_api_read",
  ]);
});

test("remote UI uses bounded response waits and forwards a mutation once without retries", async () => {
  let intercept;
  let waitOptions;
  let fetchOptions;
  let locatorTimeout;
  let finishResponse;
  const page = {
    setDefaultTimeout(value) {
      locatorTimeout = value;
    },
    setDefaultNavigationTimeout() {},
    async addInitScript() {},
    on() {},
    async goto() {},
    locator: () => ({ async fill() {} }),
    waitForResponse(_predicate, options) {
      waitOptions = options;
      return new Promise((resolve) => {
        finishResponse = resolve;
      });
    },
    getByRole: () => ({
      async click() {
        await intercept({
          request: () => ({
            method: () => "POST",
            url: () => `${base}/api/admin/auth/login`,
            postData: () => "yes",
            postDataJSON: () => ({ username: "test-admin", password: "test-password" }),
          }),
          fetch: async (options) => {
            fetchOptions = options;
            return {
              status: () => 503,
              json: async () => {
                throw new Error("private payload");
              },
            };
          },
          fulfill: ({ response }) => finishResponse(response),
        });
      },
    }),
  };
  page.locator = () => ({ async fill() {}, click: page.getByRole().click });
  const browser = {
    newContext: async () => ({
      newPage: async () => page,
      async route(_pattern, handler) {
        intercept = handler;
      },
      async close() {},
    }),
  };
  await assert.rejects(runSharedFlowJourney({ base, browser, username: "test-admin", password: "test-password" }), {
    message: "ui_response_status",
    status: 503,
  });
  assert.equal(locatorTimeout, 12_000);
  assert.deepEqual(waitOptions, { timeout: 70_000 });
  assert.deepEqual(fetchOptions, { maxRedirects: 0, maxRetries: 0, timeout: 60_000 });
});

const attribution = {
  clickId: "target-click",
  conversionId: "target-conversion",
  campaignId: "48",
  flowId: "65",
  offerId: "127",
};
const readbackResponse = (rows) => new Response(JSON.stringify({ ok: true, rows }));

function simulateReadback(responses, requestMs = 0) {
  let elapsed = 0;
  const timeouts = [];
  return {
    timeouts,
    now: () => elapsed,
    wait: async (ms) => {
      elapsed += ms;
    },
    read: async (timeout) => {
      elapsed += requestMs;
      timeouts.push(timeout);
      const outcome = responses.shift();
      if (outcome instanceof Error) throw outcome;
      return outcome ?? readbackResponse([]);
    },
  };
}

test("click readback can find the exact click after the old visibility window", async () => {
  const attempts = Array.from({ length: 30 }, (_, i) => readbackResponse([{ ...attribution, clickId: `other-${i}` }]));
  const simulation = simulateReadback([...attempts, readbackResponse([attribution])]);
  const result = await journey.pollAttributionReadback({ kind: "click", attribution, ...simulation });
  assert.deepEqual(result, { attempts: 31, readbackElapsedMs: 150_000, status: 200, rowCount: 1 });
  assert.equal(simulation.timeouts[0], 60_000);
  assert.equal(simulation.timeouts.at(-1), 30_000);
});

test("conversion readback requires its own ID and caps its remaining request time", async () => {
  const other = readbackResponse([{ ...attribution, conversionId: "other-conversion" }]);
  const simulation = simulateReadback([other], 11_000);
  await assert.rejects(journey.pollAttributionReadback({ kind: "conversion", attribution, ...simulation }), {
    message: "conversion_readback_not_visible",
    attempts: 4,
    readbackElapsedMs: 60_000,
    status: 200,
    rowCount: 0,
  });
  assert.deepEqual(simulation.timeouts, [60_000, 44_000, 28_000, 12_000]);
});

test("readback fails without retry on request, HTTP, body, schema or attribution errors", async () => {
  for (const [kind, response, suffix, status, rowCount] of [
    ["click", new Error("private request URL"), "request"],
    ["click", new Response("private HTTP body", { status: 403 }), "http", 403],
    ["click", new Response("private invalid JSON"), "json", 200],
    ["click", readbackResponse([null]), "schema", 200],
    ["click", readbackResponse([{ ...attribution, flowId: "private other flow" }]), "mismatch", 200, 1],
    ["conversion", readbackResponse([{ ...attribution, clickId: "private other click" }]), "mismatch", 200, 1],
  ]) {
    const simulation = simulateReadback([response, readbackResponse([attribution])], 25);
    await assert.rejects(journey.pollAttributionReadback({ kind, attribution, ...simulation }), (error) => {
      assert.equal(error.message, `${kind}_readback_${suffix}`);
      assert.equal(error.attempts, 1);
      assert.equal(error.readbackElapsedMs, 25);
      assert.equal(error.status, status);
      assert.equal(error.rowCount, rowCount);
      assert.doesNotMatch(JSON.stringify(error), /private/);
      return true;
    });
    assert.equal(simulation.timeouts.length, 1);
  }
});

test("browser context close failure is classified and setup failure stays primary", async () => {
  for (const setupFailed of [false, true]) {
    const failurePhase = setupFailed ? "browser_setup" : "browser_close";
    if (!setupFailed) {
      await assert.rejects(
        journey.closeJourneyContext({
          close: async () => {
            throw Error("private close error");
          },
        }),
        { message: failurePhase },
      );
      continue;
    }
    let closed = false;
    const browser = {
      newContext: async () => ({
        async newPage() {
          throw Error("private setup error");
        },
        async close() {
          closed = true;
          throw Error("private close error");
        },
      }),
    };
    await assert.rejects(runSharedFlowJourney({ base, browser }), { message: failurePhase });
    assert.equal(closed, true);
  }
});
