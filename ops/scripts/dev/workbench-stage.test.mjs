import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { runApiJourney } from "./workbench-stage-journey.mjs";
import { finishWorkbenchStage, guardWorkbenchRoute } from "./workbench-stage.mjs";
import {
  allowedBrowserRequest,
  assertListPage,
  assertReport,
  listPath,
  readManifest,
  reportPath,
  sortedIds,
  validBase,
} from "./workbench-stage-contract.mjs";

const window = { since: "2026-11-01T00:00:00Z", until: "2026-11-02T00:00:00Z" };
const members = Array.from({ length: 26 }, (_, index) => ({
  id: String(index + 1),
  clicks: index === 0 ? 10 : index < 3 ? 2 : index < 5 ? 0 : 1,
}));
const manifest = () => ({
  version: 1,
  observedAt: "2026-11-03T00:00:00Z",
  sources: { ...window, q: "stage source", group: "stage", members },
  networks: { ...window, q: "stage network", members },
});
const scope = () => readManifest(manifest()).sources;
const base = "http://127.0.0.1:8822";
const request = (path, method = "GET", type = "fetch") => ({
  url: () => new URL(path, base).href,
  method: () => method,
  resourceType: () => type,
});

test("browser forwarding refuses redirects and transport errors without following a target", async () => {
  for (const status of [200, 301, 302, 307, 308, "network-error", "denied"]) {
    const calls = [];
    const route = {
      request: () => request(status === "denied" ? "/api/admin/sources/1" : "/api/admin/sources?limit=25"),
      fetch: async (options) => {
        calls.push("fetch");
        assert.deepEqual(options, { maxRedirects: 0, maxRetries: 0, timeout: 30_000 });
        if (status === "network-error") throw Error("sensitive transport diagnostics");
        return { status: () => status };
      },
      fulfill: async () => calls.push("fulfill"),
      abort: async () => calls.push("abort"),
    };
    let denied = false;
    await guardWorkbenchRoute(route, base, () => {
      denied = true;
    });
    assert.equal(denied, status !== 200);
    assert.deepEqual(calls, status === "denied" ? ["abort"] : ["fetch", status === 200 ? "fulfill" : "abort"]);
  }
});

test("stage accepts only an explicit loopback HTTP port", () => {
  assert.equal(validBase(base), true);
  for (const value of [
    "http://localhost:8822",
    `${base}/`,
    `${base}?x=1`,
    "http://127.0.0.1:65536",
    "https://127.0.0.1:8822",
    "http://127.0.0.1:8822@outside.example",
  ])
    assert.equal(validBase(value), false);
});

test("fixed manifest requires two pages, exact unique members, metric diversity and historical bounds", () => {
  assert.equal(scope().since, "2026-11-01T00:00:00.000Z");
  assert.equal(scope().members.length, 26);
  assert.equal(
    readManifest({ ...manifest(), sources: { ...manifest().sources, q: "", state: "active" } }).sources.q,
    "",
  );
  for (const patch of [
    { members: members.slice(1) },
    { members: [...members.slice(1), members[1]] },
    { members: members.map((member) => ({ ...member, clicks: 0 })) },
    { members: members.map((member) => ({ ...member, clicks: 1 })) },
    { until: "2026-11-04T00:00:00Z" },
    { since: window.until },
    { q: "", group: undefined },
    { state: "paused" },
    { state: "archived" },
    { group: "stage\nsecret" },
    { members: members.map((member) => ({ ...member, id: Number(member.id) })) },
    { members: members.map((member) => ({ ...member, clicks: NaN })) },
  ]) {
    assert.throws(() => readManifest({ ...manifest(), sources: { ...manifest().sources, ...patch } }));
  }
});

test("queries carry the same filters and date bounds with a fresh metric sort", () => {
  const list = new URL(listPath("sources", scope(), "asc", 25, 25), base);
  assert.equal(list.pathname, "/api/admin/sources");
  assert.equal(list.searchParams.get("group"), "stage");
  assert.equal(list.searchParams.get("sort"), "clicks");
  assert.equal(list.searchParams.get("fresh"), "1");
  assert.equal(list.searchParams.get("offset"), "25");
  const report = new URL(reportPath("sources", scope()), base);
  assert.equal(report.pathname, "/api/report/over");
  assert.equal(report.searchParams.get("dim"), "sourceId");
  assert.equal(report.searchParams.get("metrics"), "1");
  assert.equal(report.searchParams.get("entity_scope"), "sources");
  for (const key of ["q", "group", "since_iso", "until_iso"])
    assert.equal(list.searchParams.get(key), report.searchParams.get(key));
  assert.equal(
    new URL(reportPath("networks", readManifest(manifest()).networks), base).pathname,
    "/api/report/networks",
  );
  assert.equal(
    new URL(reportPath("networks", readManifest(manifest()).networks), base).searchParams.get("entity_scope"),
    "networks",
  );
  assert.throws(() => listPath("campaigns", scope(), "desc", 0, 25));
  assert.throws(() => listPath("sources", scope(), "arbitrary", 0, 25));
});

test("numeric metric order uses stable ID ties and checks both pages and exact total", () => {
  const current = scope();
  const ascending = sortedIds(current, "asc");
  assert.deepEqual(ascending.slice(0, 2), ["4", "5"]);
  assert.deepEqual(ascending.slice(-3), ["2", "3", "1"]);
  assert.deepEqual(sortedIds(current, "desc").slice(0, 3), ["1", "2", "3"]);
  const rows = ascending.slice(0, 25).map((id) => ({ id, name: "not logged" }));
  assertListPage({ ok: true, total: 26, rows }, current, "asc", 0, 25);
  assert.throws(() => assertListPage({ ok: true, total: 25, rows }, current, "asc", 0, 25));
  assert.throws(() => assertListPage({ ok: true, total: 26, rows: [...rows].reverse() }, current, "asc", 0, 25));
  assert.throws(() => assertListPage({ ok: true, total: 26, rows: rows.slice(1) }, current, "asc", 0, 25));
});

test("report verifies per-ID metrics, matching-set totals and rejects archived/unmatched contamination", () => {
  const current = scope();
  const report = { ok: true, rows: members.filter((m) => m.clicks).map((m) => ({ sourceId: m.id, clicks: m.clicks })) };
  assert.equal(assertReport(report, "sources", current), 35);
  assert.throws(() =>
    assertReport({ ...report, rows: [...report.rows, { sourceId: "100", clicks: 1 }] }, "sources", current),
  );
  assert.throws(() => assertReport({ ...report, rows: [...report.rows, report.rows[0]] }, "sources", current));
  assert.throws(() => assertReport({ ...report, rows: report.rows.slice(1) }, "sources", current));
  assert.throws(() =>
    assertReport({ ...report, rows: [{ sourceId: "1", clicks: "not numeric" }] }, "sources", current),
  );
});

test("API journey traverses the full observed set and zero-match scope using reads only", async () => {
  const current = {
    ...scope(),
    q: "",
    state: "active",
    members: [...members, ...Array.from({ length: 51 }, (_, index) => ({ id: String(index + 27), clicks: 0 }))],
  };
  const calls = [];
  const result = await runApiJourney(
    async (path) => {
      const url = new URL(path, base);
      calls.push(url);
      assert.equal(url.searchParams.get("state"), "active");
      const selected = url.searchParams.get("q").startsWith("__workbench_empty_")
        ? { ...current, members: [] }
        : current;
      if (url.pathname.startsWith("/api/admin/"))
        return {
          ok: true,
          total: selected.members.length,
          rows: sortedIds(selected, url.searchParams.get("order"))
            .slice(
              Number(url.searchParams.get("offset")),
              Number(url.searchParams.get("offset")) + Number(url.searchParams.get("limit")),
            )
            .map((id) => ({ id })),
        };
      return { ok: true, rows: selected.members.map((member) => ({ sourceId: member.id, clicks: member.clicks })) };
    },
    "sources",
    current,
  );
  assert.equal(result.status, 0);
  assert.equal(result.rows, 77);
  assert.equal(result.clicks, 35);
  assert.equal(result.observations.length, 10);
  assert.equal(result.observations.filter((record) => record.fresh === false).length, 2);
  assert.equal(calls.filter((url) => url.searchParams.get("offset") === "75").length, 2);
  assert.equal(calls.filter((url) => url.searchParams.get("fresh") === "1").length, 10);
  assert.equal(calls.filter((url) => url.searchParams.get("entity_scope") === "sources").length, 2);
  assert.doesNotMatch(JSON.stringify(result), /stage source|stage network|group|members/);
});

test("first API failure stops the acceptance journey", async () => {
  let calls = 0;
  await assert.rejects(
    runApiJourney(
      async () => {
        calls++;
        return { ok: false };
      },
      "sources",
      scope(),
    ),
  );
  assert.equal(calls, 1);
});

test("cleanup precedes success publication and every closer runs after failure", async () => {
  const events = [];
  await finishWorkbenchStage({
    run: async () => {
      events.push("run");
      return "record";
    },
    closes: [
      async () => {
        events.push("browser");
      },
      async () => {
        events.push("vite");
      },
    ],
    publish: async (value) => {
      events.push(value);
    },
  });
  assert.deepEqual(events, ["run", "browser", "vite", "record"]);
  for (const failRun of [false, true]) {
    const events = [];
    await assert.rejects(
      finishWorkbenchStage({
        run: async () => {
          if (failRun) throw Error("run failed");
          return {};
        },
        closes: [
          async () => {
            events.push("browser");
            throw Error("close failed");
          },
          async () => {
            events.push("vite");
          },
        ],
        publish: async () => {
          events.push("published");
        },
      }),
    );
    assert.deepEqual(events, ["browser", "vite"]);
  }
});

test("browser guard forwards only read APIs, workbench pages and static resources", () => {
  for (const allowed of [
    request("/sources?q=stage", "GET", "document"),
    request("/networks", "GET", "document"),
    request("/api/admin/sources?limit=25&fresh=1&sort=clicks"),
    request("/api/admin/groups?limit=250&offset=0"),
    request("/api/report/over?dim=sourceId&metrics=1&entity_scope=sources"),
    request("/api/runtime/currency"),
    request("/@vite/client", "GET", "script"),
    request("/web/src/main.tsx?t=12", "GET", "script"),
    request("/node_modules/mantine-datatable/dist/styles.layer.css", "GET", "stylesheet"),
  ])
    assert.equal(allowedBrowserRequest(base, allowed), true);
  for (const blocked of [
    request("/api/admin/sources/1"),
    request("/api/admin/sources", "PUT"),
    request("/api/admin/auth/login", "POST"),
    request("/api/admin/sources?unknown=1"),
    request("/api/admin/sources?limit=25&limit=500"),
    request("/api/report/over?dim=campaignId"),
    request("/api/report/over?dim=sourceId&entity_scope=offers"),
    request("/api/admin/campaigns?limit=25"),
    request("/c/live-click", "GET", "image"),
    request("https://outside.example/api/admin/sources"),
    request("/sources", "POST", "document"),
    request("/web/src/main.tsx?token=secret", "GET", "script"),
  ])
    assert.equal(allowedBrowserRequest(base, blocked), false);
});

test("invalid entrypoint input cannot expose manifest paths or credentials", () => {
  const secret = "business-credential-must-not-appear";
  const run = spawnSync(process.execPath, ["ops/scripts/dev/workbench-stage.mjs"], {
    cwd: new URL("../../../", import.meta.url),
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, LOCAL_STAGE_BASE_URL: `https://${secret}.example`, WORKBENCH_STAGE_CREDENTIAL_FILE: secret },
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^\[workbench-stage\] FAIL inputs\r?\n$/);
  assert.doesNotMatch(run.stdout + run.stderr, new RegExp(secret));
});
