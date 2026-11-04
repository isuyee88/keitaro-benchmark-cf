import { defineConfig, devices } from "@playwright/test";

// E2E 冒烟：对构建产物跑 `vite preview`（与生产同源的 Worker + SPA 路由）。
// FE1 起扩展为 shell/report/CRUD 全矩阵。
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  // preview 是单进程，11 个浏览器并行时 chunk/接口会被饿死（页面 5s 内渲染不出来）。
  // 限到 4 个 worker，并给断言 10s 冷启动余量；全量套件仍 <3min。
  workers: 4,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  use: {
    baseURL: "http://localhost:8787",
    trace: "on-first-retry",
    // 管理路由有客户端守卫：默认注入本地会话 token（API 层仍由各 spec 的 route mock 承担）。
    // auth.spec.ts 显式清空 storageState 来测未登录分支。
    storageState: {
      cookies: [],
      origins: [
        {
          origin: "http://localhost:8787",
          localStorage: [{ name: "admin.token", value: "e2e-token" }],
        },
      ],
    },
  },
  webServer: {
    command: "npm run preview -- --port 8787",
    url: "http://localhost:8787/api/health",
    reuseExistingServer: true,
    timeout: 90_000,
    // preview 会为 Analytics 绑定建立远端连接（本机大陆直连被拦）；显式给代理，
    // 否则启动卡在 "Establishing remote connection..." 导致健康检查超时。
    env: {
      HTTPS_PROXY: "http://127.0.0.1:7897",
      HTTP_PROXY: "http://127.0.0.1:7897",
    },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
