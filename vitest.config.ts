import { defineConfig } from "vitest/config";

// 单测独立于 Vite 应用构建：不加载 @cloudflare/vite-plugin（避免把 Node 单测拉进 Workers 运行时）。
// 现有测试直接 import src/app 并用 app.request() 跑 Hono，node 环境足够。
// web/src/lib/*.test.ts 仅测纯函数（CSV/格式化），不触达 localStorage 等浏览器 API。
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "web/src/lib/**/*.test.ts"],
  },
});
