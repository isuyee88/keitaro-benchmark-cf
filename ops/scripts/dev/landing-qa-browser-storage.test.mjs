import assert from "node:assert/strict";
import { test } from "node:test";
import { assertNoSensitiveBrowserStorage } from "../../../qa/landing-receiver/verify-local.mjs";

const sensitive = ["fixture-admin", "fixture-receiver", "fixture-subid", "fixture-cta", "fixture-root-click"];
function fixture({ cookies = [], localStorage = [], sessionStorage = [] } = {}) {
  const calls = [];
  return {
    calls,
    context: {
      storageState: async () => {
        calls.push("storageState");
        return { cookies, origins: [{ origin: "http://localhost", localStorage }] };
      },
    },
    page: {
      evaluate: async () => {
        calls.push("sessionStorage");
        return sessionStorage;
      },
    },
  };
}

test("privacy acceptance checks actual cookies, localStorage and sessionStorage", async () => {
  const f = fixture();
  await assertNoSensitiveBrowserStorage(f.context, f.page, sensitive);
  assert.deepEqual(f.calls, ["storageState", "sessionStorage"]);
});

for (const secret of sensitive) {
  for (const location of ["cookies", "localStorage", "sessionStorage"]) {
    test(`privacy acceptance rejects ${sensitive.indexOf(secret)} persisted in ${location}`, async () => {
      const f = fixture({ [location]: [{ name: "saved", value: secret }] });
      await assert.rejects(assertNoSensitiveBrowserStorage(f.context, f.page, sensitive), /Sensitive browser storage/);
    });
  }
}
