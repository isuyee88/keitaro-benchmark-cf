// Strict candidate-code/real-binding stage. No business fixture writes or deployed-backend proxy.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import ts from "typescript";
import { digest, durableJson, readSafeBytes } from "./local-upload-confirmation-evidence.mjs";
import { verifyBindings } from "./shared-flow-stage.mjs";
import { allowedBrowserRequest, kinds, readManifest, requireCheck, validBase } from "./workbench-stage-contract.mjs";
import { runApiJourney, runBrowserJourney } from "./workbench-stage-journey.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const sha = /^[0-9a-f]{40}$/;
const phases =
  /^(inputs|source|vite-start|bindings|remote-health|admin-login|sources-api|networks-api|browser-start|sources-browser|networks-browser|final-source|browser-close|vite-close|publish)$/;
const deadline = async (operation, ms) => {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("deadline")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** Cleanup is part of acceptance. A failure never publishes a success record. */
export async function finishWorkbenchStage({ run, closes, publish }) {
  let record, failure;
  try {
    record = await run();
  } catch (error) {
    failure = error;
  } finally {
    for (const close of closes) {
      try {
        await close();
      } catch (error) {
        failure ??= error;
      }
    }
  }
  if (failure) throw failure;
  await publish(record);
}

/** Redirects must be rejected before the browser can forward outside the read allowlist. */
export async function guardWorkbenchRoute(route, base, onDenied) {
  try {
    requireCheck(allowedBrowserRequest(base, route.request()));
    const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 30_000 });
    requireCheck(response.status() < 300 || response.status() >= 400);
    await route.fulfill({ response });
  } catch {
    onDenied();
    await route.abort();
  }
}

async function main() {
  const started = performance.now();
  let phase = "inputs",
    browser,
    server,
    creating,
    abandoned = false;
  const progress = (value) => {
    phase = value;
    console.log(`[workbench-stage] ${value}`);
  };
  const safePhaseError = () => new Error(phases.test(phase) ? phase : "inputs");
  const {
    LOCAL_STAGE_BASE_URL: base,
    LOCAL_STAGE_HEAD: head,
    LOCAL_STAGE_TREE: tree,
    LOCAL_STAGE_EVIDENCE_FILE: evidence,
    WORKBENCH_STAGE_MANIFEST: manifestFile,
    WORKBENCH_STAGE_CREDENTIAL_FILE: credentialsFile,
    WORKBENCH_STAGE_OBSERVATION_FILE: observationFile,
  } = process.env;
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
  const verifySource = () =>
    requireCheck(
      git("rev-parse", "HEAD") === head && git("rev-parse", "HEAD^{tree}") === tree && !git("status", "--porcelain"),
    );
  let remote, configPath;
  await finishWorkbenchStage({
    async run() {
      try {
        requireCheck(
          validBase(base) &&
            sha.test(head ?? "") &&
            sha.test(tree ?? "") &&
            evidence &&
            manifestFile &&
            credentialsFile &&
            !existsSync(evidence),
        );
        requireCheck(process.env.LOCAL_STAGE_FIXTURE === undefined && process.env.LOCAL_STAGE_SCOPE === undefined);
        const manifestBytes = readSafeBytes(manifestFile);
        const manifest = JSON.parse(manifestBytes);
        const scopes = readManifest(manifest);
        let observationSha256;
        if (manifest.observationSha256 !== undefined) {
          requireCheck(/^[0-9a-f]{64}$/.test(manifest.observationSha256) && observationFile);
          observationSha256 = digest(readSafeBytes(observationFile));
          requireCheck(observationSha256 === manifest.observationSha256);
        }
        const { ADMIN_USERNAME: username, ADMIN_PASSWORD: password } = parseEnv(
          readSafeBytes(credentialsFile).toString("utf8"),
        );
        requireCheck(username && password);
        progress("source");
        verifySource();
        const configBytes = readSafeBytes(resolve(root, "wrangler.jsonc"));
        const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", configBytes.toString("utf8"));
        requireCheck(!parsed.error);
        const { createServer } = await import("vite");
        progress("vite-start");
        creating = createServer({
          root,
          configFile: resolve(root, "vite.config.ts"),
          mode: "remote",
          logLevel: "silent",
          server: { host: "127.0.0.1", port: Number(base.split(":").at(-1)), strictPort: true, ws: false, watch: null },
          plugins: [
            {
              name: "workbench-stage-cleanup",
              enforce: "pre",
              configureServer: {
                order: "pre",
                handler(instance) {
                  server = instance;
                },
              },
            },
          ],
        });
        // Preserve late cleanup after a bounded startup failure. Do not retry remote initialization.
        void creating
          .then(
            async (instance) => {
              if (abandoned) await instance.close();
            },
            () => {},
          )
          .catch(() => {});
        server = await deadline(creating, 180_000);
        await deadline(server.listen(), 15_000);
        progress("bindings");
        configPath = resolve(root, ".wrangler.dev-remote.jsonc");
        remote = readSafeBytes(configPath);
        const remoteConfig = JSON.parse(remote);
        verifyBindings(parsed.config, remoteConfig);
        requireCheck(
          parsed.config.analytics?.binding === "ANALYTICS_SQL" &&
            remoteConfig.analytics?.binding === "ANALYTICS_SQL" &&
            remoteConfig.analytics.remote === true,
        );
        const request = async (path, init = {}) => {
          requireCheck(path.startsWith("/api/") && !path.startsWith("//"));
          const response = await fetch(base + path, {
            ...init,
            redirect: "error",
            signal: AbortSignal.timeout(30_000),
          });
          requireCheck(response.status === 200);
          return response.json();
        };
        progress("remote-health");
        const health = await request("/api/health");
        requireCheck(health.status === "ok" && health.environment === "prod" && /^\d+\.\d+\.\d+$/.test(health.db));
        progress("admin-login");
        // The only POST is authentication. All subsequent API and browser operations are reads.
        const login = await request("/api/admin/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username, password }),
        });
        requireCheck(typeof login.token === "string" && login.token.length > 0);
        const headers = { authorization: `Bearer ${login.token}` };
        const checks = [
          {
            name: "candidate-remote-d1-ae-bindings",
            status: 0,
            schema: health.db,
            configurationSha256: digest(remote),
          },
        ];
        for (const kind of kinds) {
          progress(`${kind}-api`);
          checks.push(await runApiJourney((path) => request(path, { headers }), kind, scopes[kind]));
        }
        progress("browser-start");
        const { chromium } = await import("playwright");
        browser = await chromium.launch({ headless: true });
        const context = await browser.newContext({ serviceWorkers: "block" });
        await context.addInitScript(
          ({ origin, token }) => {
            if (globalThis.location.origin !== origin) return;
            localStorage.setItem("i18nextLng", "en");
            localStorage.setItem("admin.token", token);
          },
          { origin: base, token: login.token },
        );
        let denied = false,
          failedResponse = false;
        await context.route("**/*", (route) =>
          guardWorkbenchRoute(route, base, () => {
            denied = true;
          }),
        );
        const page = await context.newPage();
        page.on("response", (response) => {
          const url = new URL(response.url());
          if (url.origin === base && url.pathname.startsWith("/api/") && response.status() >= 400)
            failedResponse = true;
        });
        page.setDefaultTimeout(25_000);
        page.setDefaultNavigationTimeout(30_000);
        for (const kind of kinds) {
          progress(`${kind}-browser`);
          checks.push(await runBrowserJourney(page, base, kind, scopes[kind]));
        }
        progress("final-source");
        requireCheck(
          !denied &&
            !failedResponse &&
            digest(readSafeBytes(configPath)) === digest(remote) &&
            digest(readSafeBytes(manifestFile)) === digest(manifestBytes),
        );
        if (observationSha256) requireCheck(digest(readSafeBytes(observationFile)) === observationSha256);
        verifySource();
        return {
          base,
          environment: "remote",
          sourceTree: tree,
          remoteBindings: true,
          mocked: false,
          executesCandidateBackend: true,
          checks,
          manifestSha256: digest(manifestBytes),
          ...(observationSha256 ? { observationSha256 } : {}),
          elapsedMs: Math.round(performance.now() - started),
        };
      } catch {
        throw safePhaseError();
      }
    },
    closes: [
      async () => {
        progress("browser-close");
        try {
          await deadline(Promise.resolve(browser?.close()), 15_000);
        } catch {
          throw safePhaseError();
        }
      },
      async () => {
        progress("vite-close");
        abandoned = true;
        try {
          await deadline(Promise.resolve(server?.close()), 20_000);
        } catch {
          throw safePhaseError();
        }
      },
    ],
    async publish(record) {
      progress("publish");
      try {
        durableJson(evidence, record);
      } catch {
        throw safePhaseError();
      }
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    () => process.exit(0),
    (error) => {
      console.error(`[workbench-stage] FAIL ${phases.test(error.message) ? error.message : "internal"}`);
      process.exit(1);
    },
  );
}
