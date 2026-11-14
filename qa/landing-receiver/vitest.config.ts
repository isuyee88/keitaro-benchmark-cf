import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^cloudflare:workers$/,
        replacement: fileURLToPath(new URL("../../src/lib/testing/cloudflare-workers-stub.ts", import.meta.url)),
      },
    ],
  },
  test: {
    environment: "node",
    maxWorkers: 1,
    include: ["qa/landing-receiver/test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["qa/landing-receiver/src/**/*.ts"],
      reportsDirectory: ".gstack/landing-qa-coverage",
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
