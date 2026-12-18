import { expect } from "@playwright/test";
import { setTimeout as sleep } from "node:timers/promises";
import { isUnifiedClickId } from "../../../shared/click-id.ts";
import { decodeOutboundSubIdToUuid } from "../../../src/lib/crockford-base32.ts";
import { createJourneyTransport } from "./shared-flow-stage-transport.mjs";

export class JourneyFailure extends Error {
  constructor(phase, status) {
    super(phase);
    this.status = status;
  }
}

// Only a well-formed list missing the target identity can still be converging.
export async function pollAttributionReadback({
  kind,
  attribution,
  read,
  localFixture = false,
  now = () => performance.now(),
  wait = sleep,
}) {
  const identityKey = kind === "click" ? "clickId" : "conversionId";
  const budgetMs = localFixture ? 12_000 : kind === "click" ? 180_000 : 60_000;
  const maxAttempts = localFixture ? 1 : budgetMs / 5_000;
  const started = now();
  const deadline = started + budgetMs;
  let attempts = 0;
  let status;
  let rowCount;
  const diagnostics = () => ({ attempts, readbackElapsedMs: Math.round(now() - started), status, rowCount });
  const failure = (reason) => Object.assign(new JourneyFailure(`${kind}_readback_${reason}`, status), diagnostics());

  while (attempts < maxAttempts && now() < deadline) {
    attempts++;
    status = undefined;
    rowCount = undefined;
    let response;
    try {
      const remaining = Math.max(1, Math.floor(deadline - now()));
      response = await read(Math.min(60_000, remaining));
    } catch {
      throw failure("request");
    }
    status = response.status;
    if (status !== 200) throw failure("http");
    let body;
    try {
      body = await response.json();
    } catch {
      throw failure("json");
    }
    if (
      body?.ok !== true ||
      !Array.isArray(body.rows) ||
      body.rows.some((row) => typeof row?.[identityKey] !== "string")
    ) {
      throw failure("schema");
    }
    rowCount = body.rows.length;
    const targets = body.rows.filter((row) => row[identityKey] === attribution[identityKey]);
    if (targets.length) {
      const required = ["clickId", "campaignId", "flowId", "offerId"];
      if (targets.some((row) => required.some((key) => row[key] !== attribution[key]))) throw failure("mismatch");
      if (now() < deadline) return diagnostics();
      throw failure("deadline");
    }
    const remaining = deadline - now();
    if (attempts < maxAttempts && remaining > 0) await wait(Math.min(5_000, remaining));
  }
  throw failure("not_visible");
}

const identifier = (value) => typeof value === "string" && /^[1-9]\d{0,18}$/.test(value);
const need = (value) => {
  if (!value) throw new Error("journey_assertion");
};
const members = (row, ...ids) =>
  row.campaign_count === ids.length && JSON.stringify([...row.campaign_ids].sort()) === JSON.stringify(ids.sort());

const LOGIN_QUERY = "?next=%2Fflows%2Fnew";

export async function closeJourneyContext(context) {
  try {
    await context.close();
  } catch {
    throw new JourneyFailure("browser_close");
  }
}

const browserReadQueries = new Map([
  ["/api/admin/flows", ["limit", "offset", "campaign_id", "q", "fresh", "sort", "order"]],
  ["/api/admin/offers", ["limit", "offset", "q", "state", "sort", "order"]],
  ["/api/admin/campaigns", ["limit", "offset", "q", "state", "sort", "order"]],
  ["/api/admin/sources", ["limit", "offset", "q", "state", "sort", "order"]],
  ["/api/admin/domains", ["limit", "offset", "q", "state", "sort", "order"]],
  ["/api/admin/groups", ["limit", "offset", "q", "state", "sort", "order"]],
  ["/api/admin/templates", ["limit", "offset", "q"]],
  ["/api/report/group", ["dims", "since_iso", "limit", "filter_campaignId"]],
]);
const viteEntryPaths = new Set([
  "/@vite/client",
  "/@react-refresh",
  "/node_modules/vite/dist/client/env.mjs",
  "/node_modules/@mantine/core/styles.layer.css",
  "/node_modules/@mantine/dates/styles.layer.css",
  "/node_modules/@mantine/notifications/styles.layer.css",
  "/node_modules/@mantine/spotlight/styles.layer.css",
  // mantine-datatable's `./styles.layer.css` export maps to `./dist/styles.layer.css`, so on a
  // checkout where node_modules sits inside the project root (CI) Vite requests the `/dist/` path.
  // Without this entry the Login page's lazy TcMantineProvider chunk never resolves (async-e2e).
  "/node_modules/mantine-datatable/dist/styles.layer.css",
]);

// HTTP method alone is not a read boundary: GET /api/admin/archive can purge old entries.
function isJourneyBrowserRead(request, { pathname, search, searchParams }) {
  if (request.method() !== "GET") return false;
  const type = request.resourceType();
  if (type === "document") {
    return (
      (pathname === "/login" && (search === "" || search === LOGIN_QUERY)) ||
      (search === "" && (pathname === "/flows/new" || /^\/campaigns\/[1-9]\d*$/.test(pathname)))
    );
  }
  if (type === "fetch" || type === "xhr") {
    const query = browserReadQueries.get(pathname);
    if (query) return [...searchParams.keys()].every((key) => query.includes(key));
    return (
      search === "" &&
      (pathname === "/api/branding" ||
        pathname === "/api/runtime/currency" ||
        pathname === "/api/admin/bootstrap" ||
        pathname === "/api/admin/auth/me" ||
        pathname === "/api/admin/notifications" ||
        pathname === "/api/admin/settings" ||
        /^\/api\/admin\/campaigns\/[1-9]\d*(?:\/click-api-token)?$/.test(pathname) ||
        /^\/api\/admin\/flows\/[1-9]\d*(?:\/monitoring-tasks)?$/.test(pathname) ||
        /^\/api\/admin\/offers\/[1-9]\d*$/.test(pathname) ||
        /^\/api\/admin\/sources\/[1-9]\d*$/.test(pathname))
    );
  }
  if (type === "image") {
    return (
      (pathname === "/api/branding/logo" || pathname === "/api/branding/favicon") && /^\?v=[0-9a-f]{32}$/.test(search)
    );
  }
  if (type !== "script" && type !== "stylesheet") return false;
  if (viteEntryPaths.has(pathname)) return search === "";
  // Vite dev on Windows/Linux serves client env + dependency CSS layer imports through
  // `/@fs/<abs>/node_modules/...` (env.mjs, @mantine/*/styles.layer.css, mantine-datatable CSS).
  // They are read-only dev assets required to boot the SPA; blocking them leaves the fixture journey
  // on a blank page (async-e2e login field timeout). Only allow node_modules JS/CSS, never arbitrary `/@fs`.
  if (pathname.startsWith("/@fs/") && /\/node_modules\/[\w@./-]+\.(?:m?js|css)$/.test(pathname) && search === "") {
    return true;
  }
  return (
    /^\/(?:web\/src|shared|\.wrangler\/vite-cache\/deps)\/(?:[\w@-]+\/)*[\w@.-]+\.(?:[cm]?js|jsx|tsx?|json|css|svg)$/.test(
      pathname,
    ) && [...searchParams.keys()].every((key) => ["import", "t", "v"].includes(key))
  );
}

const rumMetricNames = new Set(["CLS", "INP", "LCP", "FCP", "TTFB"]);
const rumReportKeys = new Set(["name", "value", "id", "delta", "path"]);

// The SPA sends best-effort RUM beacons (`POST /api/rum`) on navigation and Core Web Vitals events.
// They are telemetry, not journey effects: drop the beacon (never forward it) so the stage keeps
// "exactly one scoped UI mutation per recorded step". Any other write, or a malformed beacon,
// still falls through to the fail-closed denial path.
function isJourneyTelemetryBeacon(request, { pathname, search }) {
  if (request.method() !== "POST" || pathname !== "/api/rum" || search !== "") return false;
  const type = request.resourceType();
  if (type !== "fetch" && type !== "xhr") return false;
  try {
    if (!(request.headers()["content-type"] ?? "").toLowerCase().startsWith("application/json")) return false;
    const payload = request.postDataJSON();
    const items = Array.isArray(payload) ? payload : [payload];
    if (items.length === 0 || items.length > 50) return false;
    return items.every(
      (item) =>
        item !== null &&
        typeof item === "object" &&
        rumMetricNames.has(item.name) &&
        Number.isFinite(item.value) &&
        Number.isFinite(item.delta) &&
        typeof item.id === "string" &&
        typeof item.path === "string" &&
        Object.keys(item).every((key) => rumReportKeys.has(key)),
    );
  } catch {
    return false;
  }
}

// No external navigation, and exactly one scoped UI mutation per recorded step.
export async function runSharedFlowJourney({
  base,
  runId,
  username,
  password,
  postbackKey,
  browser,
  journal,
  localFixture = false,
}) {
  need(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(base) && new URL(base).origin === base);
  const transport = createJourneyTransport(base);
  const requestTimeout = localFixture ? 12_000 : 60_000;
  // Local fixture reloads re-boot every Vite dev module, so the first UI action after navigation
  // can wait on locator readiness before any request is even sent; keep the response wait above the
  // 60s local locator budget so readiness waits surface as ui_action rather than ui_wait_response.
  const responseTimeout = localFixture ? 75_000 : 70_000;
  if (localFixture) {
    const response = await transport.request(`${base}/__fixture/identity`, {
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    const identity = await response.json();
    need(
      response.ok &&
        identity.environment === "local-fixture" &&
        identity.remoteBindings === false &&
        identity.outbound === "blocked",
    );
  }
  const prefix = `B2b-stage-${runId}`;
  const offerTarget = localFixture ? new URL("/__fixture/offer", base) : new URL("https://p.isuyee.com/api/health");
  const offerUrl = `${offerTarget.href}?subid={subid}`;
  const checks = [];
  const record = (name, details = {}) => checks.push({ name, status: 0, ...details });
  const context = await browser.newContext({ locale: "en-US", serviceWorkers: "block" });
  let failure;
  let settingUp = true;
  let unexpectedRequest = false;
  try {
    const page = await context.newPage();
    // Local fixture runs a cold single-process Vite server that compiles route/modal chunks on demand;
    // the default 12s shard timeout is not enough for the first Create Flow / schema chunk (async-e2e log).
    page.setDefaultTimeout(localFixture ? 60_000 : 12_000);
    // A newly owned Vite server must compile the SPA on its first navigation.
    page.setDefaultNavigationTimeout(45_000);
    let allowed;
    const noteDenial = (category) => {
      unexpectedRequest = true;
      journal?.recordBrowserDenial?.(category);
    };
    let token;
    const fixtureCampaigns = new Set();
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== base) return route.abort();
      if (isJourneyBrowserRead(request, url)) return route.continue();
      // The Campaign screen requests its stable link with POST. This route only reads
      // routing state and returns a URL. Allow it for our newly created Campaigns.
      if (url.pathname === "/api/admin/tracking-links" && url.search === "" && request.method() === "POST") {
        const payload = request.postDataJSON();
        if (payload && Object.keys(payload).length === 1 && fixtureCampaigns.has(payload.campaignId))
          return route.continue();
      }
      if (
        allowed &&
        !allowed.sent &&
        url.pathname === allowed.path &&
        url.search === "" &&
        request.method() === allowed.method
      ) {
        const payload = request.postData() ? request.postDataJSON() : undefined;
        if (allowed.payload(payload)) {
          const permission = allowed;
          permission.sent = true;
          let phase = "ui_route_fetch";
          try {
            const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: requestTimeout });
            if (response.status() >= 300 && response.status() < 400) {
              noteDenial("local_redirect");
              permission.reject(new JourneyFailure("ui_route_redirect", response.status()));
              return await route.abort().catch(() => {});
            }
            phase = "ui_route_fulfill";
            return await route.fulfill({ response });
          } catch {
            permission.reject(new JourneyFailure(phase));
            return await route.abort().catch(() => {});
          }
        }
      }
      if (isJourneyTelemetryBeacon(request, url)) return route.abort();
      const method = request.method();
      if (method !== "GET" && method !== "HEAD") noteDenial("local_write");
      else if (request.resourceType() === "document") noteDenial("local_document");
      else if (url.pathname.startsWith("/api/")) noteDenial("local_api_read");
      else noteDenial("local_resource");
      return route.abort();
    });
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en"));
    page.on("dialog", (dialog) => void (allowed && dialog.type() === "confirm" ? dialog.accept() : dialog.dismiss()));

    const adminRequest = (path, { method = "GET", body, timeout = requestTimeout } = {}) =>
      transport.request(`${base}/api/admin/${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      });
    const admin = async (path, { status = 200, ...options } = {}) => {
      const response = await adminRequest(path, options);
      need(response.status === status);
      const json = await response.json();
      need(json.ok === status < 400);
      return json;
    };
    const effect = async (name, subject, execute, permission) => {
      const result = await journal.effect(
        name,
        permission ? () => transport.withWrite(permission, execute) : execute,
        subject,
      );
      record(name, result);
      return result;
    };
    const ui = async (method, path, status, payload, action) => {
      const routeFailure = new Promise((_, reject) => {
        allowed = { method, path, payload, sent: false, reject };
      });
      const permission = allowed;
      try {
        const [response] = await Promise.race([
          routeFailure,
          Promise.all([
            page
              .waitForResponse(
                (result) => new URL(result.url()).pathname === path && result.request().method() === method,
                { timeout: responseTimeout },
              )
              .catch(() => {
                throw new JourneyFailure("ui_wait_response");
              }),
            Promise.resolve()
              .then(action)
              .catch(() => {
                throw new JourneyFailure("ui_action");
              }),
          ]),
        ]);
        const received = response.status();
        if (!permission.sent) throw new JourneyFailure("ui_request_scope", received);
        if (received !== status) throw new JourneyFailure("ui_response_status", received);
        const json = await response.json().catch(() => {
          throw new JourneyFailure("ui_response_json", received);
        });
        if (json?.ok !== status < 400) throw new JourneyFailure("ui_response_schema", received);
        return json;
      } finally {
        allowed = undefined;
      }
    };
    const create = async (name, entity, data) =>
      effect(
        name,
        { name: data.name },
        async () => {
          const { row } = await admin(entity, { method: "POST", body: data, status: 201 });
          need(identifier(row.id) && row.name === data.name);
          return { id: row.id };
        },
        { method: "POST", path: `/api/admin/${entity}`, body: JSON.stringify(data) },
      );
    const flowDetail = async (id) => (await admin(`flows/${id}`)).row;
    const listed = async (campaignId, flowId) => {
      const { rows, total } = await admin(`flows?campaign_id=${campaignId}`);
      need(rows.length === total);
      return rows.find((row) => row.id === flowId);
    };
    const panelInput = (id, field) => page.getByTestId(`campaign-flow-${field}-${id}`);
    // Detach/Archive actions are confirmed through the shared ConfirmDialog (Mantine portal).
    const confirmDetach = () =>
      page.getByRole("dialog", { name: "Detach flow", exact: true }).getByTestId("confirm-accept").click();

    settingUp = false;
    await page.goto(`${base}/login${LOGIN_QUERY}`);
    // 冷启动的新 Vite 服务首屏需按需编译 Login/Mantine chunk（导航超时已放宽到 45s）；
    // 首屏控件等待同样覆盖冷编译窗口，否则异步 E2E 会误报 username fill timeout。
    const loginFieldTimeout = localFixture ? 60_000 : 12_000;
    await page.locator('input[autocomplete="username"]').fill(username, { timeout: loginFieldTimeout });
    await page.locator('input[autocomplete="current-password"]').fill(password, { timeout: loginFieldTimeout });
    token = (
      await ui(
        "POST",
        "/api/admin/auth/login",
        200,
        (body) => body?.username === username && body?.password === password,
        () => page.locator('button[type="submit"]').click(),
      )
    ).token;
    need(typeof token === "string" && token.length > 0);
    await page.waitForURL(`${base}/flows/new`).catch(() => {
      throw new JourneyFailure("browser_login_redirect");
    });
    record("admin-login");
    const { id: offer } = await create("create-offer", "offers", { name: `${prefix} O`, url: offerUrl });
    const { id: a } = await create("create-campaign-a", "campaigns", { name: `${prefix} A`, state: "inactive" });
    const { id: b } = await create("create-campaign-b", "campaigns", { name: `${prefix} B`, state: "inactive" });

    fixtureCampaigns.add(a);
    fixtureCampaigns.add(b);

    const newFlow = async (label, campaign) => {
      await page.goto(`${base}${campaign ? `/campaigns/${campaign}` : "/flows/new"}`);
      // "Create Flow" 按钮 disabled={isNew}：campaign 实体尚未从 API 加载完前保持禁用，
      // Playwright .click() 会等其可点；冷启动单进程 workerd 上 campaign 实体加载曾实测超过 60s，
      // 放宽到 120s（#1094 冷启动 flake；对应 spec 总预算同步抬到 240s）。
      if (campaign) await page.getByRole("button", { name: "Create Flow", exact: true }).click({ timeout: 120_000 });
      // Campaign-scoped creation uses the inline "Create Flow" dialog; `/flows/new` is the full-page
      // EntityEditor (no dialog role) with the same Flow fields/tabs and an "Apply" submit button.
      const editor = campaign ? page.getByRole("dialog", { name: "Create Flow", exact: true }) : page;
      const name = `${prefix} ${label}`;
      await editor.getByLabel("Flow name", { exact: true }).fill(name);
      await editor.getByLabel("Status", { exact: true }).selectOption("active");
      await editor.getByRole("button", { name: "Schema", exact: true }).click();
      const input = editor.getByRole("combobox", { name: "Offer", exact: true });
      await input.click();
      await input.fill(`${prefix} O`);
      // RelationSelect renders its Combobox dropdown in a portal (`withinPortal`), so the listbox is
      // outside the dialog DOM subtree (Mantine v9 portalled overlay); locate it at page level.
      await page
        .getByRole("listbox", { name: "Offer options", exact: true })
        .getByRole("option", { name: new RegExp(`^${prefix} O(?:\\s+#|$)`) })
        .click();
      const { id } = await effect(
        `create-flow-${label.toLowerCase()}`,
        { name, campaignId: campaign, offerId: offer },
        async () => {
          const { row } = await ui(
            "POST",
            "/api/admin/flows",
            201,
            (body) =>
              body?.name === name &&
              String(body.offer_id) === offer &&
              (body.campaign_id || null) === campaign &&
              body.state === "active",
            () => editor.getByRole("button", { name: "Apply", exact: true }).click(),
          );
          if (!identifier(row?.id)) throw new JourneyFailure("ui_response_schema", 201);
          return { id: row.id };
        },
      );
      // Inline modal closes on Apply; the full-page `/flows/new` editor navigates back to the list.
      if (campaign) await expect(editor).toBeHidden();
      const saved = await flowDetail(id);
      need(saved.name === name && saved.offer_id === offer && members(saved, ...(campaign ? [campaign] : [])));
      return id;
    };
    const flow = await newFlow("F", a);
    const spare = await newFlow("S", null);
    await page.goto(`${base}/campaigns/${b}`);
    const attach = async (id, name, label) => {
      await page.getByRole("button", { name: "Attach Flow", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Attach Flow", exact: true });
      await dialog.getByLabel("Search Flows").fill(name);
      await dialog.getByRole("button", { name: "Search", exact: true }).click();
      await dialog.getByTestId(`flow-attach-select-${id}`).check();
      await effect(label, { id, campaignId: b }, async () => {
        const body = await ui(
          "POST",
          `/api/admin/flows/${id}/attach`,
          201,
          (data) => data?.campaign_ids?.length === 1 && data.campaign_ids[0] === b,
          () => dialog.getByTestId("flow-attach-submit").click(),
        );
        need(body.attached === 1 && body.skipped === 0);
        return { id, campaignId: b };
      });
      await expect(dialog.getByTestId("flow-attach-result")).toContainText("Attached 1 Flow");
      await dialog.getByRole("button", { name: "Done", exact: true }).click();
      await expect(page.getByTestId(`campaign-flow-row-${id}`)).toBeVisible();
    };
    await attach(flow, `${prefix} F`, "attach-shared-flow");
    need(members(await flowDetail(flow), a, b) && (await listed(a, flow)) && (await listed(b, flow)));
    for (const [id, label] of [
      [a, "A"],
      [b, "B"],
    ]) {
      await effect(
        `activate-campaign-${label.toLowerCase()}`,
        { id },
        async () => {
          await admin(`campaigns/${id}`, { method: "PUT", body: { name: `${prefix} ${label}`, state: "active" } });
          need((await admin(`campaigns/${id}`)).row.state === "active");
          return { id };
        },
        {
          method: "PUT",
          path: `/api/admin/campaigns/${id}`,
          body: JSON.stringify({ name: `${prefix} ${label}`, state: "active" }),
        },
      );
    }
    const assocPath = `/api/admin/flows/${flow}/attach/${b}`;
    const input = (field) => panelInput(flow, field);
    const patch = (label, field, value, status, action) =>
      effect(label, { id: flow, campaignId: b, [field]: value }, async () => {
        const response = await ui("PATCH", assocPath, status, (body) => body?.[field] === value, action);
        if (status === 409) need(response.error?.includes("retain an executable route"));
        return { httpStatus: status, [field]: value };
      });
    const setNumber = async (field, value) => {
      await input(field).fill(String(value));
      await input(field).blur();
    };
    // A reload re-boots every Vite dev module; wait for the row controls before timing the edits.
    const reloadCampaign = async () => {
      await page.reload();
      await input("weight").waitFor({ state: "visible" });
    };
    await reloadCampaign();
    await patch("edit-weight", "weight", 42, 200, () => setNumber("weight", 42));
    await patch("edit-position", "position", 7, 200, () => setNumber("position", 7));
    await reloadCampaign();
    await expect(input("weight")).toHaveValue("42");
    await expect(input("position")).toHaveValue("7");
    const [aRoute, bRoute] = await Promise.all([listed(a, flow), listed(b, flow)]);
    need(
      aRoute.weight === 100 &&
        aRoute.position === 0 &&
        bRoute.weight === 42 &&
        bRoute.position === 7 &&
        members(bRoute, a, b),
    );
    await patch("reject-disable", "state", "inactive", 409, () => input("active").click());
    await expect(input("active")).toBeChecked();
    await patch("reject-zero-weight", "weight", 0, 409, () => setNumber("weight", 0));
    await expect(input("weight")).toHaveValue("42");
    await effect("reject-detach", { id: flow, campaignId: b }, async () => {
      need(
        (
          await ui(
            "DELETE",
            assocPath,
            409,
            () => true,
            // Detach asks for an in-app ConfirmDialog before sending DELETE; confirm it.
            async () => {
              await input("detach").click();
              await confirmDetach();
            },
          )
        ).error?.includes("retain an executable route"),
      );
      return { httpStatus: 409 };
    });
    await expect(input("active")).toBeChecked();

    await input("edit").click();
    // Campaign-side Edit opens the shared Flow editor inline (`?flow=<id>`), not as a modal dialog.
    const editor = page.getByTestId("fullpage-entity-editor");
    await expect(editor.getByRole("heading", { name: `Flow #${flow}`, exact: true })).toBeVisible();
    const renamed = `${prefix} saved`;
    await editor.getByLabel("Flow name", { exact: true }).fill(renamed);
    await effect("rename-shared-flow", { id: flow, name: renamed }, async () => {
      await ui(
        "PUT",
        `/api/admin/flows/${flow}`,
        200,
        (body) => body?.name === renamed,
        async () => {
          await editor.getByRole("button", { name: "Save", exact: true }).click();
          // The Flow is shared by both Campaigns, so saving confirms the impact first.
          await page
            .getByRole("dialog", { name: "Update shared Flow", exact: true })
            .getByRole("button", { name: "Save", exact: true })
            .click();
        },
      );
      return { id: flow };
    });
    // Saving keeps the inline editor open; go back and re-open it to verify the persisted rename.
    await editor.getByRole("button", { name: "← Back", exact: true }).click();
    await expect(editor).toBeHidden();
    await input("edit").click();
    await expect(editor.getByRole("heading", { name: `Flow #${flow}`, exact: true })).toBeVisible();
    await expect(editor.getByLabel("Flow name", { exact: true })).toHaveValue(renamed);
    await editor.getByRole("button", { name: "← Back", exact: true }).click();
    await expect(editor).toBeHidden();
    const renamedRoute = await listed(b, flow);
    need(
      renamedRoute.name === renamed &&
        renamedRoute.weight === 42 &&
        renamedRoute.position === 7 &&
        (await listed(a, flow)).name === renamed &&
        (await flowDetail(flow)).name === renamed,
    );
    const { id: clone } = await effect("clone-flow-in-b", { sourceId: flow, campaignId: b }, async () => {
      const { row } = await ui(
        "POST",
        "/api/admin/flows",
        201,
        (body) => body?.campaign_id === b && body.state === "inactive" && body.name?.startsWith(prefix),
        () => input("clone").click(),
      );
      need(identifier(row.id) && row.id !== flow);
      return { id: row.id };
    });
    const cloned = await flowDetail(clone);
    need(members(cloned, b) && cloned.state === "inactive" && members(await flowDetail(flow), a, b));

    const since = new Date(Date.now() - 60_000).toISOString();
    let subid;
    const { clickId } = await effect(
      "tracked-click",
      { campaignId: b, flowId: flow, offerId: offer },
      async () => {
        const response = await transport.request(`${base}/c/${b}`, {
          redirect: "manual",
          signal: AbortSignal.timeout(requestTimeout),
          headers: { "user-agent": "Mozilla/5.0 B2bSharedFlow" },
        });
        need(response.status === 302);
        const url = new URL(response.headers.get("location"));
        need(url.origin === offerTarget.origin && url.pathname === offerTarget.pathname);
        subid = url.searchParams.get("subid");
        // #UnifiedClickId: with CLICK_ID_FORMAT=unified the outbound subid IS the click id; legacy
        // deployments still emit the 26-char Crockford reference that maps to a UUID click id.
        const clickId = subid && (isUnifiedClickId(subid) ? subid : decodeOutboundSubIdToUuid(subid));
        need(clickId);
        return { clickId, httpStatus: 302 };
      },
      { method: "GET", path: `/c/${b}` },
    );
    const conversionId = `b2b-${runId}`;
    await effect(
      "conversion-postback",
      { clickId, conversionId },
      async () => {
        const response = await transport.request(`${base}/api/postback`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(requestTimeout),
          headers: { "x-postback-key": postbackKey, "content-type": "application/json" },
          body: JSON.stringify({ clickId: subid, conversionId, revenue: 3.5, status: "sale" }),
        });
        need(response.status === 200);
        const { meta } = await response.json();
        need(meta.inserted === true && meta.clickId === clickId && meta.campaignId === b);
        return { conversionId, clickId };
      },
      {
        method: "POST",
        path: "/api/postback",
        body: JSON.stringify({ clickId: subid, conversionId, revenue: 3.5, status: "sale" }),
      },
    );
    const attribution = { clickId, conversionId, campaignId: b, flowId: flow, offerId: offer };
    const conversionReadback = await pollAttributionReadback({
      kind: "conversion",
      attribution,
      localFixture,
      read: (timeout) => adminRequest(`conversions?campaign_id=${b}&conversion_id=${conversionId}`, { timeout }),
    });
    journal?.recordReadback?.("conversion", conversionReadback);
    if (localFixture) {
      record("fixture-conversion-attribution", { ...attribution, conversionReadback });
    } else {
      const clickReadback = await pollAttributionReadback({
        kind: "click",
        attribution,
        read: (timeout) =>
          adminRequest(`clicks?since_iso=${encodeURIComponent(since)}&campaign_id=${b}&limit=200`, { timeout }),
      });
      journal?.recordReadback?.("click", clickReadback);
      record("click-conversion-attribution", { ...attribution, conversionReadback, clickReadback });
    }

    await effect(
      "reject-transfer-edit",
      { id: flow, campaignId: b },
      async () => {
        const response = await admin(`flows/${flow}`, {
          method: "PUT",
          status: 409,
          body: { offer_id: null, action_type: "send_to_campaign", action_payload: b },
        });
        const current = await flowDetail(flow);
        need(
          response.error?.includes("self") &&
            !current.action_type &&
            members(current, a, b) &&
            current.offer_id === offer,
        );
        return { httpStatus: 409 };
      },
      {
        method: "PUT",
        path: `/api/admin/flows/${flow}`,
        body: JSON.stringify({ offer_id: null, action_type: "send_to_campaign", action_payload: b }),
      },
    );

    await attach(spare, `${prefix} S`, "attach-spare-flow");
    await patch("disable-with-fallback", "state", "inactive", 200, () => input("active").click());
    await reloadCampaign();
    await expect(input("active")).not.toBeChecked();
    await patch("restore-with-fallback", "state", "active", 200, () => input("active").click());
    await effect("detach-with-fallback", { id: flow, campaignId: b }, async () => {
      await ui(
        "DELETE",
        assocPath,
        200,
        () => true,
        async () => {
          await input("detach").click();
          await confirmDetach();
        },
      );
      return { id: flow, campaignId: b };
    });
    await expect(page.getByTestId(`campaign-flow-row-${flow}`)).toHaveCount(0);
    need(members(await flowDetail(flow), a) && !(await listed(b, flow)) && (await listed(b, spare)));
    await effect(
      "reject-archive",
      { id: flow },
      async () => {
        const response = await admin(`flows/${flow}`, { method: "DELETE", status: 409 });
        need(response.referencedBy?.map(String).includes(a));
        return { httpStatus: 409 };
      },
      { method: "DELETE", path: `/api/admin/flows/${flow}` },
    );
    const { id: transfer } = await create("create-transfer", "flows", {
      name: `${prefix} T`,
      action_type: "send_to_campaign",
      action_payload: b,
      state: "active",
    });
    await effect(
      "reject-transfer-attach",
      { id: transfer, campaignId: b },
      async () => {
        const response = await admin(`flows/${transfer}/attach`, {
          method: "POST",
          status: 409,
          body: { campaign_ids: [b] },
        });
        need(response.error?.includes("self") && members(await flowDetail(transfer)));
        return { httpStatus: 409 };
      },
      { method: "POST", path: `/api/admin/flows/${transfer}/attach`, body: JSON.stringify({ campaign_ids: [b] }) },
    );
    transport.assertClean();
  } catch (error) {
    if (error?.message === "journey_request_scope") failure = new JourneyFailure("node_request_scope");
    else if (settingUp) failure = new JourneyFailure("browser_setup");
    else failure = error ?? new JourneyFailure("stage_unavailable");
  }
  try {
    await closeJourneyContext(context);
  } catch (error) {
    if (!unexpectedRequest) failure ??= error;
  }
  if (failure) throw failure;
  if (unexpectedRequest) throw new JourneyFailure("browser_request_scope");
  return checks;
}
