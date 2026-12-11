import { configDefaults, defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// 单测独立于 Vite 应用构建：不加载 @cloudflare/vite-plugin（避免把 Node 单测拉进 Workers 运行时）。
// 现有测试直接 import src/app 并用 app.request() 跑 Hono，node 环境足够。
// web/src/lib/*.test.ts 仅测纯函数（CSV/格式化），不触达 localStorage 等浏览器 API。
// #135：node 单测环境没有 cloudflare:workers 模块——stub DurableObject 基类
// （构造器只存 ctx/env，DO 基类在 workerd 内没有测试所需的其他行为）。
const cloudflareWorkersStub = fileURLToPath(new URL("./src/lib/testing/cloudflare-workers-stub.ts", import.meta.url));
export default defineConfig({
  resolve: {
    alias: [{ find: /^cloudflare:workers$/, replacement: cloudflareWorkersStub }],
  },
  test: {
    environment: "node",
    // 默认 5s 对本机偏紧：HMAC/采样类用例在共享机器上会超过 5s（实测 suite 与单文件均有抖动）。
    // 放宽到 20s 只影响慢用例的上限，不改变断言；真正卡死的用例仍会失败。
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // Bound Vite transform pressure while real workerd/SQLite tests share the developer machine.
    // Keep file isolation, every discovered test, and the existing timeout limits.
    // #331/本机：maxWorkers=4 时并行的 DO/crypto 慢用例在全量跑里易超时（push/npm test 被卡）。
    // 降到 2 减小争用（wall time 略增），不改任何断言/超时预算——仍是同批全量用例、同判据。
    maxWorkers: 2,
    // Keep include project-local: inherited arrays concatenate rather than replace.
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: [
            "src/**/*.test.ts",
            "web/src/lib/**/*.test.ts",
            "shared/**/*.test.ts",
            "vite.config.test.ts",
            "ops/scripts/dev/prod-stage-check.test.mjs",
          ],
          exclude: [...configDefaults.exclude, "src/routes/click.test.ts"],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "click-sampling",
          include: ["src/routes/click.test.ts"],
          // Complete the parallel group before running the full click sampling suite.
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
