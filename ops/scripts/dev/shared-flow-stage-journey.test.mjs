import assert from "node:assert/strict";
import { test } from "node:test";
import { runSharedFlowJourney } from "./shared-flow-stage-journey.mjs";

const base = "http://127.0.0.1:8811";
const brandingVersion = "0123456789abcdef0123456789abcdef";

test("browser denies archive cleanup and unlisted GET and HEAD before forwarding", async () => {
  let intercept;
  const reached = [];
  const aborted = [];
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
            async goto() {
              for (const [method, path, type] of [
                ["GET", "/login", "document"],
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
  await assert.rejects(runSharedFlowJourney({ base, browser }), (error) => error === stop);
  assert.deepEqual(reached, [
    "GET /login",
    "GET /api/admin/flows?campaign_id=45&fresh=1",
    "GET /web/src/routes/FlowEditor.tsx",
    `GET /api/branding/logo?v=${brandingVersion}`,
    `GET /api/branding/favicon?v=${brandingVersion}`,
  ]);
  assert.equal(aborted.length, 11);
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
