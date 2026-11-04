import { defineConfig, devices } from "@playwright/test";

// E2E 冒烟：对构建产物跑 `vite preview`（与生产同源的 Worker + SPA 路由）。
// FE1 起扩展为 shell/report/CRUD 全矩阵。
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: true,
  use: {
    baseURL: "http://localhost:8787",
    trace: "on-first-retry",
  },
  webServer: {
    command: "npm run preview -- --port 8787",
    url: "http://localhost:8787/api/health",
    reuseExistingServer: true,
    timeout: 90_000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
