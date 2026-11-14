import { defineConfig, devices } from "@playwright/test";

// Explicit standalone suite: real local workerd + Chromium, no UI API route mocks or remote resources.
export default defineConfig({
  testDir: ".",
  testMatch: "landing-navigation-workerd.spec.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  outputDir: "../.gstack/landing-delivery-v2-20261114/navigation-browser-results",
  use: { ...devices["Desktop Chrome"], trace: "retain-on-failure", screenshot: "only-on-failure" },
});
