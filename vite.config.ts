import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { cloudflareDevOptions, prepareRemoteDevConfig, prepareLocalFixture } from "./ops/scripts/dev/cloudflare-dev";

// Vite + Cloudflare 插件：client 构建到 dist/client，Worker 由插件按 wrangler.jsonc 构建，
// 并在产物中生成供 wrangler deploy 使用的 wrangler.json（官方流程）。
// assets.directory 不在此配置；由插件自动指向 client 构建产物。
export default defineConfig(async (env) => {
  const local =
    env.command === "serve" && !env.isPreview && env.mode === "offline"
      ? await prepareLocalFixture(process.cwd())
      : undefined;
  const options = { ...cloudflareDevOptions(env), ...(local ? { persistState: { path: local.state } } : {}) };
  if (options.remoteBindings) await prepareRemoteDevConfig(process.cwd(), env.mode);
  return {
    cacheDir: ".wrangler/vite-cache",
    plugins: [react(), cloudflare(options), tailwindcss()],
    // Lighthouse "valid-source-maps" 要求大体积首方脚本附 sourcemap（Issue #440 的 BP 81 扣分项之一）。
    // 仅产出 .map 文件，浏览器正常访问不会加载；Worker source map 另由 upload_source_maps 控制。
    // sourcemapExcludeSources：不把源码正文塞进 .map（体积从 2.8MB 降到几百 KB），
    // 本机跨境抓取不再超时，Lighthouse valid-source-maps 才能通过。
    build: { sourcemap: true, rollupOptions: { output: { sourcemapExcludeSources: true } } },
    server: {
      ...(env.mode === "offline" ? { host: "127.0.0.1", port: 8811, strictPort: true } : {}),
      watch: {
        // Windows 上 chokidar watch 到「刚创建即被改名/删除的临时文件」会 EBUSY 崩掉
        // dev server（uncaught FSWatcher error，已两次实证：stage 脚本 tmpdir 与子代理
        // 编辑产生的 .tmp 写入）。忽略写入型临时文件与本地抓取缓存目录。
        ignored: ["**/*.tmp", "**/*.tmpdir/**", "**/tmp/**", "**/.wrangler/**"],
      },
    },
  };
});
