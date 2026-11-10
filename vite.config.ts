import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { cloudflareDevOptions, prepareRemoteDevConfig } from "./ops/scripts/dev/cloudflare-dev";

// Vite + Cloudflare 插件：client 构建到 dist/client，Worker 由插件按 wrangler.jsonc 构建，
// 并在产物中生成供 wrangler deploy 使用的 wrangler.json（官方流程）。
// assets.directory 不在此配置；由插件自动指向 client 构建产物。
export default defineConfig(async (env) => {
  const options = cloudflareDevOptions(env);
  if (options.remoteBindings) await prepareRemoteDevConfig(process.cwd(), env.mode);
  return {
    cacheDir: ".wrangler/vite-cache",
    plugins: [react(), cloudflare(cloudflareDevOptions(env)), tailwindcss()],
  };
});
