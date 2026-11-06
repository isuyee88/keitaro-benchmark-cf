import { defineConfig, devices } from "@playwright/test";

// 生产浏览器评审（用户指令：部署后逐页/弹窗/TAB/链接/按钮 E2E 对标 Keitaro）。
// 与主配置不同：不启动本地 preview，目标 = 真实部署的 prod p.isuyee.com，
// 用真实管理员 token（tmp/prod-storage.json，由 login 动态签发）注入会话。
// 只读巡检 + 截图：不写 D1、不点 postback/删除等破坏性动作。
export default defineConfig({
  testDir: "./e2e",
  testMatch: /prod-review\.spec\.ts$/,
  timeout: 45_000,
  expect: { timeout: 15_000 },
  workers: 4,
  fullyParallel: true,
  use: {
    // baseURL 占位；用例内一律用绝对 https://p.isuyee.com/... 导航。
    baseURL: "https://p.isuyee.com",
    trace: "on-first-retry",
  },
  projects: [{ name: "prod-chromium", use: { ...devices["Desktop Chrome"] } }],
});
