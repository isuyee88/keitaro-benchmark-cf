import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { createDomainForwarder, DOMAIN_ORIGIN } from "./ops/scripts/dev/domain-api-forward.mjs";

export default defineConfig(({ command, isPreview }) => {
  if (command !== "serve" || isPreview) throw new Error("Domain development supports serve only");
  return {
    cacheDir: "node_modules/.vite-domain-cache",
    plugins: [
      {
        name: "fixed-domain-api",
        configResolved(config) {
          if (config.server.host !== "127.0.0.1" || config.server.port !== 8816 || !config.server.strictPort)
            throw new Error("Domain development requires 127.0.0.1:8816");
        },
        configureServer(server) {
          server.middlewares.use(createDomainForwarder());
          server.httpServer?.once("listening", () => {
            server.config.logger.info(`[dev:domain] local frontend / deployed API: ${DOMAIN_ORIGIN}/reports/clicks`);
          });
        },
      },
      react(),
      tailwindcss(),
    ],
    server: {
      host: "127.0.0.1",
      port: 8816,
      strictPort: true,
      cors: false,
      fs: {
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem}",
          "**/.git/**",
          ".dev.vars",
          ".dev.vars.*",
          "**/.gstack/**",
          "**/.wrangler/**",
          ".wrangler.dev-remote.jsonc",
        ],
      },
    },
  };
});
