import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import ts from "typescript";
import { digest, durableJson, readSafeBytes } from "./local-upload-confirmation-evidence.mjs";
import { verifyBindings } from "./shared-flow-stage.mjs";
import { allowedBrowserRequest as allowViteAsset, requireCheck, validBase } from "./workbench-stage-contract.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const sha = /^[0-9a-f]{40}$/;
const shellReads = new Set(["/api/branding", "/api/health", "/api/runtime/currency", "/api/admin/auth/me"]);
const searchEntities = new Set(["campaigns", "offers", "sources", "domains"]);
const filters = new Set(["groups", "networks", "sources"]);

export function readSample(value) {
  requireCheck(
    value && Object.keys(value).length === 3 && ["id", "name", "query"].every((key) => Object.hasOwn(value, key)),
  );
  const { name, query } = value;
  const id = ["string", "number"].includes(typeof value.id) ? String(value.id) : "";
  requireCheck(/^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)));
  const validText = (s, min) =>
    typeof s === "string" && s.length >= min && s.length <= 100 && s === s.trim() && !/\p{Cc}/u.test(s);
  requireCheck(
    validText(name, 2) &&
      validText(query, 2) &&
      !/[%_\\]/u.test(query) &&
      name.toLowerCase().includes(query.toLowerCase()),
  );
  return { id, name, query };
}

const sameParams = (params, expected) =>
  params.size === Object.keys(expected).length &&
  Object.entries(expected).every(([key, value]) => params.get(key) === value);

function listParams(entity, q) {
  return {
    limit: entity === "offers" ? "250" : "25",
    offset: "0",
    sort: "created_at",
    order: "desc",
    ...(q ? { q } : {}),
    ...(entity === "offers" ? { include_capacity: "1" } : {}),
  };
}

export function allowBrowserRequest(base, request, sample, now = Date.now()) {
  let url;
  try {
    url = new URL(request.url());
  } catch {
    return false;
  }
  if (url.origin !== base || url.username || url.password || url.hash || request.method() !== "GET") return false;
  const { pathname, searchParams: params } = url;
  const type = request.resourceType();
  if (type === "document") return pathname === "/offers" && !url.search;
  if (type !== "fetch" && type !== "xhr") return allowViteAsset(base, request);
  if (shellReads.has(pathname)) return !url.search;
  if ([...params.keys()].some((key) => params.getAll(key).length !== 1)) return false;
  if (pathname === "/api/report/over") {
    const today = Math.floor((now + 8 * 3600_000) / 86400_000) * 86400_000 - 8 * 3600_000;
    const until = params.get("until_iso") ?? "";
    const end = Date.parse(until);
    return (
      params.size === 4 &&
      ["campaignId", "offerId"].includes(params.get("dim")) &&
      params.get("metrics") === "1" &&
      params.get("since_iso") === new Date(today).toISOString() &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/u.test(until) &&
      end % 300_000 === 0 &&
      end > today &&
      end <= now &&
      now - end < 600_000
    );
  }
  const entity = /^\/api\/admin\/([a-z]+)$/u.exec(pathname)?.[1];
  if (searchEntities.has(entity) && sameParams(params, { limit: "5", offset: "0", q: sample.query })) return true;
  if (entity === "offers" && sameParams(params, listParams(entity))) return true;
  if (entity === "campaigns" && [sample.name, sample.query].some((q) => sameParams(params, listParams(entity, q))))
    return true;
  const offset = params.get("offset") ?? "";
  if (!/^(?:0|[1-9]\d{0,5})$/u.test(offset) || Number(offset) > 100_000) return false;
  if (filters.has(entity)) {
    return (
      (Number(offset) % 200 === 0 && sameParams(params, { limit: "200", offset })) ||
      (Number(offset) % 250 === 0 && sameParams(params, { limit: "250", offset, sort: "id", order: "asc" }))
    );
  }
  return (
    entity === "flows" &&
    Number(offset) % 250 === 0 &&
    sameParams(params, { limit: "250", offset, sort: "id", order: "asc" })
  );
}

export async function guardRoute(route, base, sample, onDenied) {
  try {
    requireCheck(allowBrowserRequest(base, route.request(), sample));
    const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 30_000 });
    requireCheck(response.status() < 300 || response.status() >= 400);
    await route.fulfill({ response });
  } catch {
    onDenied();
    await route.abort();
  }
}

export function verifyCampaignResponse(data, sample, limit) {
  requireCheck(
    data?.ok === true &&
      Array.isArray(data.rows) &&
      data.rows.length <= limit &&
      Number.isSafeInteger(data.total) &&
      data.total >= data.rows.length,
  );
  const matched = data.rows.filter((row) => String(row?.id) === sample.id);
  requireCheck(matched.length === 1 && matched[0].name === sample.name);
  return data.total;
}

export async function finishMobileSearchStage({ run, closes, verify, publish }) {
  let record, failure;
  try {
    record = await run();
  } catch (error) {
    failure = error;
  }
  for (const close of closes) {
    try {
      await close();
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
  await verify();
  await publish(record);
}

async function deadline(operation, ms) {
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
}

async function journey({ browser, expect, base, token, sample, mobile, onDenied }) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    hasTouch: mobile,
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  await context.addInitScript(
    ({ origin, token }) => {
      if (globalThis.location.origin === origin) {
        localStorage.setItem("i18nextLng", "zh-CN");
        localStorage.setItem("admin.token", token);
      }
    },
    { origin: base, token },
  );
  await context.routeWebSocket("**/*", async (socket) => {
    onDenied();
    await socket.close();
  });
  await context.route("**/*", (route) => guardRoute(route, base, sample, onDenied));
  const page = await context.newPage();
  page.setDefaultTimeout(25_000);
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.startsWith("/api/") && response.status() >= 400) onDenied();
  });
  const waitCampaign = (params) =>
    page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return url.origin === base && url.pathname === "/api/admin/campaigns" && sameParams(url.searchParams, params);
      },
      { timeout: 35_000 },
    );
  const verifyResponse = async (response, limit) => {
    requireCheck(response.status() === 200);
    return verifyCampaignResponse(await response.json(), sample, limit);
  };
  await page.goto(`${base}/offers`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  const trigger = page.getByRole("button", { name: "\u6253\u5f00\u641c\u7d22", exact: true });
  const label = "\u5168\u5c40\u641c\u7d22";
  const dialog = page.getByRole("dialog", { name: label, exact: true });
  const input = (mobile ? dialog : page.getByRole("search")).getByRole("textbox", { name: label, exact: true });
  if (mobile) {
    await trigger.tap();
    await expect(input).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.tap();
    await dialog.getByRole("button", { name: "\u5173\u95ed\u641c\u7d22", exact: true }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.tap();
    await expect(input).toBeFocused();
  }
  const [suggestions] = await Promise.all([
    waitCampaign({ limit: "5", offset: "0", q: sample.query }),
    input.fill(sample.query),
  ]);
  const searchTotal = await verifyResponse(suggestions, 5);
  const hit = page.getByTestId("search-object-campaigns").getByRole("option", { name: sample.name, exact: true });
  await expect(hit).toBeVisible();
  const q = mobile ? sample.name : sample.query;
  const [list] = await Promise.all([
    waitCampaign(listParams("campaigns", q)),
    mobile ? hit.tap() : input.press("Enter"),
  ]);
  const listTotal = await verifyResponse(list, 25);
  await expect(page).toHaveURL(
    (url) => url.origin === base && url.pathname === "/campaigns" && !url.hash && sameParams(url.searchParams, { q }),
  );
  await expect(dialog).toHaveCount(0);
  const table = page.getByTestId("object-list-campaigns");
  const link = table
    .getByRole("link", { name: sample.name, exact: true })
    .and(table.locator(`a[href="/campaigns/${sample.id}"]`));
  await expect(link).toBeVisible();
  const labels = JSON.parse(readSafeBytes(resolve(root, "web/src/locales/zh-CN.json")));
  requireCheck(typeof labels["ui.of"] === "string" && labels["ui.of"].length > 0);
  await expect(table.getByTestId("campaigns-pagination").locator("p").first()).toHaveText(
    `1 - ${Math.min(25, listTotal)} ${labels["ui.of"]} ${listTotal}`,
  );
  await context.close();
  return {
    name: mobile ? "mobile-search-focus-result-and-filter" : "desktop-search-enter-filter-and-count",
    status: 0,
    searchTotal,
    listTotal,
  };
}

async function main() {
  const started = performance.now();
  const {
    LOCAL_STAGE_BASE_URL: base,
    LOCAL_STAGE_HEAD: head,
    LOCAL_STAGE_TREE: tree,
    LOCAL_STAGE_EVIDENCE_FILE: evidence,
    MOBILE_SEARCH_STAGE_SAMPLE_FILE: sampleFile,
    MOBILE_SEARCH_STAGE_CREDENTIAL_FILE: credentialFile,
  } = process.env;
  let server,
    browser,
    abandoned = false,
    sampleSha256,
    configurationSha256,
    denied = false;
  const configPath = resolve(root, ".wrangler.dev-remote.jsonc");
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key))),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
  const verifySource = () =>
    requireCheck(
      git("rev-parse", "HEAD") === head && git("rev-parse", "HEAD^{tree}") === tree && !git("status", "--porcelain"),
    );
  const step = async (label, run) => {
    console.log(`[mobile-search-stage] ${label}`);
    try {
      return await run();
    } catch {
      throw new Error(label);
    }
  };
  await finishMobileSearchStage({
    async run() {
      const { sample, username, password } = await step("inputs", () => {
        requireCheck(
          validBase(base) &&
            sha.test(head ?? "") &&
            sha.test(tree ?? "") &&
            evidence &&
            sampleFile &&
            credentialFile &&
            !existsSync(evidence),
        );
        requireCheck(process.env.LOCAL_STAGE_FIXTURE === undefined && process.env.LOCAL_STAGE_SCOPE === undefined);
        const bytes = readSafeBytes(sampleFile);
        sampleSha256 = digest(bytes);
        const { ADMIN_USERNAME: username, ADMIN_PASSWORD: password } = parseEnv(
          readSafeBytes(credentialFile).toString("utf8"),
        );
        requireCheck(username && password);
        return { sample: readSample(JSON.parse(bytes)), username, password };
      });
      const sourceConfig = await step("source", () => {
        verifySource();
        const parsed = ts.parseConfigFileTextToJson(
          "wrangler.jsonc",
          readSafeBytes(resolve(root, "wrangler.jsonc")).toString("utf8"),
        );
        requireCheck(!parsed.error);
        return parsed.config;
      });
      await step("vite-start", async () => {
        const { createServer } = await import("vite");
        const creating = createServer({
          root,
          configFile: resolve(root, "vite.config.ts"),
          mode: "remote",
          logLevel: "silent",
          server: { host: "127.0.0.1", port: Number(new URL(base).port), strictPort: true, ws: false, watch: null },
          plugins: [
            {
              name: "mobile-search-stage-cleanup",
              enforce: "pre",
              configureServer(instance) {
                server = instance;
              },
            },
          ],
        });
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
      });
      await step("bindings", () => {
        const config = readSafeBytes(configPath);
        const remote = JSON.parse(config);
        verifyBindings(sourceConfig, remote);
        requireCheck(
          sourceConfig.analytics?.binding === "ANALYTICS_SQL" &&
            remote.analytics?.binding === "ANALYTICS_SQL" &&
            remote.analytics.remote === true,
        );
        configurationSha256 = digest(config);
      });
      const request = async (path, init) => {
        const response = await fetch(base + path, { ...init, redirect: "error", signal: AbortSignal.timeout(30_000) });
        requireCheck(response.status === 200);
        return response.json();
      };
      const health = await step("remote-health", async () => {
        const value = await request("/api/health");
        requireCheck(value.status === "ok" && value.environment === "prod" && /^\d+\.\d+\.\d+$/u.test(value.db));
        return value;
      });
      const token = await step("admin-login", async () => {
        const login = await request("/api/admin/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username, password }),
        });
        requireCheck(typeof login.token === "string" && login.token.length > 0);
        return login.token;
      });
      const expect = await step("browser-start", async () => {
        const { chromium } = await import("playwright");
        const { expect } = await import("@playwright/test");
        browser = await chromium.launch({ headless: true, timeout: 20_000 });
        return expect.configure({ timeout: 15_000 });
      });
      const checks = [{ name: "candidate-remote-bindings", status: 0, schema: health.db, configurationSha256 }];
      for (const mobile of [true, false]) {
        checks.push(
          await step(mobile ? "mobile-journey" : "desktop-journey", async () => {
            const result = await deadline(
              journey({
                browser,
                expect,
                base,
                token,
                sample,
                mobile,
                onDenied: () => {
                  denied = true;
                },
              }),
              85_000,
            );
            requireCheck(!denied);
            return result;
          }),
        );
      }
      return {
        base,
        environment: "remote",
        sourceTree: tree,
        remoteBindings: true,
        mocked: false,
        executesCandidateBackend: true,
        sampleSha256,
        configurationSha256,
        checks,
      };
    },
    closes: [
      () => step("browser-close", () => deadline(Promise.resolve(browser?.close()), 15_000)),
      () =>
        step("vite-close", () => {
          abandoned = true;
          return deadline(Promise.resolve(server?.close()), 20_000);
        }),
    ],
    verify: () =>
      step("final-source", () => {
        requireCheck(
          !denied &&
            digest(readSafeBytes(configPath)) === configurationSha256 &&
            digest(readSafeBytes(sampleFile)) === sampleSha256,
        );
        verifySource();
      }),
    publish: (record) =>
      step("publish", () => durableJson(evidence, { ...record, elapsedMs: Math.round(performance.now() - started) })),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    () => process.exit(0),
    (error) => {
      const phases =
        /^(inputs|source|vite-start|bindings|remote-health|admin-login|browser-start|mobile-journey|desktop-journey|browser-close|vite-close|final-source|publish)$/u;
      console.error(`[mobile-search-stage] FAIL ${phases.test(error?.message) ? error.message : "internal"}`);
      process.exit(1);
    },
  );
}
