import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import ts from "typescript";
import { digest, durableJson, readSafeBytes } from "./local-upload-confirmation-evidence.mjs";
import { verifyBindings } from "./shared-flow-stage.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const kinds = ["clicks", "conversions"];
const sha = /^[0-9a-f]{40}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const iso = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value));
const requireCheck = (condition) => {
  if (!condition) throw new Error("stage assertion failed");
};

export function validBase(base) {
  return /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(base ?? "") && Number(base.split(":").at(-1)) <= 65535;
}

const readApi = new Set(["/api/health", "/api/branding", "/api/runtime/currency", "/api/admin/auth/me"]);
const logQueryKeys = new Set([
  "since_iso",
  "until_iso",
  "filters",
  "limit",
  "before",
  "before_id",
  "context_snapshot_iso",
  "sort",
  "order",
  "offset",
]);
const viteEntries = new Set([
  "/@vite/client",
  "/@react-refresh",
  "/node_modules/vite/dist/client/env.mjs",
  "/node_modules/@mantine/core/styles.layer.css",
  "/node_modules/mantine-datatable/dist/styles.layer.css",
  "/src/lib/conversion-context-view.ts",
]);
export function allowedBrowserRequest(base, request) {
  const url = new URL(request.url());
  if (url.origin !== base || url.username || url.password || request.method() !== "GET") return false;
  const { pathname, search, searchParams } = url;
  const type = request.resourceType();
  if (type === "document") return /^\/reports\/(clicks|conversions)$/.test(pathname);
  if (type === "fetch" || type === "xhr") {
    if (readApi.has(pathname)) return search === "";
    return (
      /^\/api\/admin\/(clicks|conversions)$/.test(pathname) &&
      [...searchParams.keys()].every((key) => logQueryKeys.has(key))
    );
  }
  if (type === "image") return /^\/api\/branding\/(logo|favicon)$/.test(pathname) && /^\?v=[0-9a-f]{32}$/.test(search);
  if (type !== "script" && type !== "stylesheet") return false;
  if (viteEntries.has(pathname)) return search === "";
  return (
    /^\/(?:web\/src|shared|\.wrangler\/vite-cache\/deps)\/(?:[\w@-]+\/)*[\w@.-]+\.(?:[cm]?js|jsx|tsx?|json|css|svg)$/.test(
      pathname,
    ) && [...searchParams.keys()].every((key) => ["import", "t", "v"].includes(key))
  );
}

export function readManifest(manifest) {
  requireCheck(manifest?.version === 1 && iso(manifest.observedAt));
  return Object.fromEntries(
    kinds.map((kind) => {
      const scope = manifest[kind];
      requireCheck(iso(scope?.since) && iso(scope?.until) && Date.parse(scope.since) < Date.parse(scope.until));
      requireCheck(
        Array.isArray(scope.expectedIds) &&
          scope.expectedIds.length >= (kind === "clicks" ? 26 : 3) &&
          scope.expectedIds.length <= 100,
      );
      requireCheck(
        new Set(scope.expectedIds).size === scope.expectedIds.length &&
          scope.expectedIds.every((id) =>
            kind === "clicks" ? typeof id === "string" && uuid.test(id) : Number.isSafeInteger(id) && id > 0,
          ),
      );
      requireCheck(scope.campaignId == null || /^\d{1,12}$/.test(scope.campaignId));
      // Normalize to the representation used by the browser and candidate API.
      return [
        kind,
        { ...scope, since: new Date(scope.since).toISOString(), until: new Date(scope.until).toISOString() },
      ];
    }),
  );
}

const rowKey = (kind, row) => (kind === "clicks" ? row.clickId : row.id);
const keys = (kind, rows) => rows.map((row) => rowKey(kind, row));
const sameRows = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const filter = (scope) =>
  scope.campaignId
    ? JSON.stringify([{ field: "campaignId", operator: "EQUALS", values: [String(scope.campaignId)] }])
    : null;

async function main() {
  let phase = "inputs";
  let server, browser, report;
  let failure;
  const started = performance.now();
  const {
    LOCAL_STAGE_BASE_URL: base,
    LOCAL_STAGE_HEAD: head,
    LOCAL_STAGE_TREE: tree,
    LOCAL_STAGE_EVIDENCE_FILE: evidence,
    LOGS_STAGE_MANIFEST: manifestFile,
    LOGS_STAGE_CREDENTIAL_FILE: credentialsFile,
  } = process.env;
  const progress = (name) => {
    phase = name;
    console.log(`[logs-stage] ${phase}`);
  };
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const verifySource = () =>
    requireCheck(
      git("rev-parse", "HEAD") === head && git("rev-parse", "HEAD^{tree}") === tree && !git("status", "--porcelain"),
    );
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
    verifySource();
    const manifest = readSafeBytes(manifestFile);
    const scopes = readManifest(JSON.parse(manifest));
    const { ADMIN_USERNAME: username, ADMIN_PASSWORD: password } = parseEnv(
      readSafeBytes(credentialsFile).toString("utf8"),
    );
    requireCheck(username && password);
    const { config, error } = ts.parseConfigFileTextToJson(
      "wrangler.jsonc",
      readSafeBytes(resolve(root, "wrangler.jsonc")).toString("utf8"),
    );
    requireCheck(!error);
    const { createServer } = await import("vite");
    const { chromium } = await import("playwright");
    progress("vite-start");
    server = await createServer({
      root,
      configFile: resolve(root, "vite.config.ts"),
      mode: "remote",
      logLevel: "silent",
      server: { host: "127.0.0.1", port: Number(base.split(":").at(-1)), strictPort: true, ws: false, watch: null },
      plugins: [
        {
          name: "logs-stage-cleanup",
          enforce: "pre",
          configureServer(instance) {
            server = instance;
          },
        },
      ],
    });
    await server.listen();
    const configPath = resolve(root, ".wrangler.dev-remote.jsonc");
    const remote = readSafeBytes(configPath);
    progress("remote-health");
    verifyBindings(config, JSON.parse(remote));
    const request = async (path, init) => {
      const response = await fetch(base + path, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) });
      requireCheck(response.status === 200);
      return response.json();
    };
    const health = await request("/api/health");
    requireCheck(health.status === "ok" && health.environment === "prod" && /^\d+\.\d+\.\d+$/.test(health.db));
    progress("admin-login");
    const login = await request("/api/admin/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    requireCheck(typeof login.token === "string" && login.token.length > 0);
    const headers = { authorization: `Bearer ${login.token}` };
    const checks = [
      { name: "candidate-remote-bindings", status: 0, schema: health.db, configurationSha256: digest(remote) },
    ];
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
    let denied = false;
    await context.route("**/*", (route) => {
      if (allowedBrowserRequest(base, route.request())) return route.continue();
      denied = true;
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.setDefaultNavigationTimeout(25_000);
    for (const kind of kinds) {
      const scope = scopes[kind];
      const click = kind === "clicks";
      const table = page.getByTestId(click ? "click-table" : "conversion-table");
      const path = `/api/admin/${kind}`;
      const bounds = { since_iso: scope.since, until_iso: scope.until };
      const rules = filter(scope);
      if (rules) bounds.filters = rules;
      const data = (query) => request(`${path}?${new URLSearchParams({ ...bounds, ...query })}`, { headers });
      progress(`${kind}-api`);
      const size = click ? 25 : 2;
      const first = await data({ limit: String(size) });
      requireCheck(
        first.ok === true && first.rows.length === size && first.next_before && first.next_before_id != null,
      );
      if (!click) requireCheck(iso(first.context_snapshot_iso));
      const cursor = { before: first.next_before, before_id: String(first.next_before_id) };
      if (!click) cursor.context_snapshot_iso = first.context_snapshot_iso;
      const second = await data({ limit: String(size), ...cursor });
      const ids = keys(kind, [...first.rows, ...second.rows]);
      const expected = new Set(scope.expectedIds);
      requireCheck(
        second.ok === true &&
          second.rows.length > 0 &&
          new Set(ids).size === ids.length &&
          ids.every((id) => expected.has(id)),
      );
      if (click) requireCheck(ids.length === expected.size);
      else requireCheck(second.context_snapshot_iso === first.context_snapshot_iso);
      checks.push({ name: `${kind}-api-cursor`, status: 0, pageCounts: [first.rows.length, second.rows.length] });
      progress(`${kind}-browser`);
      const orderKey = click ? "cost" : "revenue";
      const params = new URLSearchParams({
        since: scope.since,
        until: scope.until,
        cols: `${click ? "clickId" : "conversionId"},${orderKey}`,
      });
      if (rules) params.set("filters", rules);
      if (!click) params.set("context_snapshot", first.context_snapshot_iso);
      const response = (pred) =>
        page.waitForResponse((res) => {
          const url = new URL(res.url());
          return (
            url.origin === base && url.pathname === path && res.request().method() === "GET" && pred(url.searchParams)
          );
        });
      const readRows = async (pending) => {
        const res = await pending;
        requireCheck(res.status() === 200);
        const url = new URL(res.url());
        requireCheck(Object.entries(bounds).every(([name, value]) => url.searchParams.get(name) === value));
        const json = await res.json();
        requireCheck(json.ok === true && json.rows.length > 0 && keys(kind, json.rows).every((id) => expected.has(id)));
        const observation = url.searchParams.get("context_snapshot_iso");
        if (!click) requireCheck(iso(observation) && Date.parse(json.context_snapshot_iso) === Date.parse(observation));
        return { rows: json.rows, observation };
      };
      const label = (row) => `View ${click ? "click" : "conversion"} details ${click ? row.clickId : row.conversionId}`;
      const show = async (rows) => {
        await page.waitForFunction(
          ({ testId, labels }) => {
            const table = globalThis.document.querySelector(`[data-testid="${testId}"]`);
            const controls = [...(table?.querySelectorAll("button[data-log-detail]") ?? [])];
            return (
              controls.length === labels.length &&
              controls.every((control, index) => control.getAttribute("aria-label") === labels[index])
            );
          },
          { testId: click ? "click-table" : "conversion-table", labels: rows.map(label) },
        );
      };
      const [{ rows: initial, observation: initialObservation }] = await Promise.all([
        readRows(response(() => true)),
        page.goto(`${base}/reports/${kind}?${params}`, { waitUntil: "domcontentloaded" }),
      ]);
      await show(initial);
      if (!click) requireCheck(Date.parse(initialObservation) === Date.parse(first.context_snapshot_iso));
      requireCheck(sameRows(keys(kind, initial).slice(0, size), keys(kind, first.rows)));
      if (click) {
        const [{ rows: secondPage }] = await Promise.all([
          readRows(response((p) => p.get("before_id") === cursor.before_id)),
          page.getByRole("button", { name: "下一页", exact: true }).click(),
        ]);
        await show(secondPage);
        requireCheck(sameRows(keys(kind, secondPage), keys(kind, second.rows)));
        await page.goBack();
        await show(initial);
        await page.goForward();
        await show(secondPage);
      } else requireCheck(initial.length === expected.size);
      const sortedResponse = () =>
        response(
          (p) =>
            p.get("sort") === orderKey && p.get("order") === "asc" && !p.has("before") && Number(p.get("offset")) === 0,
        );
      const [{ rows: sorted, observation: sortedObservation }] = await Promise.all([
        readRows(sortedResponse()),
        page.getByRole("button", { name: `按 ${click ? "Cost" : "Revenue"} 排序`, exact: true }).click(),
      ]);
      await show(sorted);
      const [{ rows: reloaded, observation: reloadedObservation }] = await Promise.all([
        readRows(sortedResponse()),
        page.reload({ waitUntil: "domcontentloaded" }),
      ]);
      await show(reloaded);
      requireCheck(sameRows(keys(kind, reloaded), keys(kind, sorted)) && reloadedObservation === sortedObservation);
      const [{ rows: refreshed, observation: refreshedObservation }] = await Promise.all([
        readRows(sortedResponse()),
        page.getByRole("button", { name: "刷新", exact: true }).click(),
      ]);
      await show(refreshed);
      requireCheck(sameRows(keys(kind, refreshed), keys(kind, sorted)));
      if (!click) requireCheck(Date.parse(refreshedObservation) >= Date.parse(sortedObservation));
      await table.getByRole("button", { name: label(refreshed[0]), exact: true }).click();
      await page.getByRole("dialog", { name: `${click ? "Click" : "Conversion"} details`, exact: true }).waitFor();
      await page.keyboard.press("Escape");
      checks.push({
        name: `${kind}-browser-${click ? "pagination-history-" : ""}sort-reload-refresh-details`,
        status: 0,
        rows: expected.size,
      });
    }
    requireCheck(!denied && digest(readSafeBytes(configPath)) === digest(remote));
    verifySource();
    report = {
      base,
      environment: "remote",
      sourceTree: tree,
      remoteBindings: true,
      mocked: false,
      checks,
      manifestSha256: digest(manifest),
      elapsedMs: Math.round(performance.now() - started),
    };
  } catch {
    failure = phase;
  } finally {
    for (const [label, close] of [
      ["browser-close", () => browser?.close()],
      ["vite-close", () => server?.close()],
    ]) {
      progress(label);
      try {
        await close();
      } catch {
        failure ??= label;
      }
    }
  }
  if (failure) throw new Error(failure);
  progress("publish");
  try {
    durableJson(evidence, report);
  } catch {
    throw new Error("publish");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    () => process.exit(0),
    (error) => {
      console.error(
        `[logs-stage] FAIL ${/^(?:inputs|vite-start|remote-health|admin-login|(?:clicks|conversions)-(?:api|browser)|browser-close|vite-close|publish)$/.test(error.message) ? error.message : "internal"}`,
      );
      process.exit(1);
    },
  );
}
