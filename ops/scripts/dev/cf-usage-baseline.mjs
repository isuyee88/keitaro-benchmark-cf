// cf-usage-baseline.mjs — read-only Cloudflare usage baseline + FinOps 3-tier projection for the tracker Worker.
// node --use-env-proxy ops/scripts/dev/cf-usage-baseline.mjs [--days N] [--env production|preview]
//   [--budget-usd N] [--budget-strict]
// Auth: CLOUDFLARE_API_TOKEN (read access to Analytics/GraphQL, Workers, D1, AE SQL).
// Output: one JSON object { window, usage, costs, costBreakdown, projection, budget, missing, sources }.
//   projection = projectTiers(usage): 1M/10M/100M monthly clicks, fixed vs variable, free-inclusion breakpoints.
//   fixedRatio values in CLASSIFICATION are estimates, not measured facts (see cf-usage-pricing.mjs).
// Budget guardrail: --budget-usd N (or env CF_BUDGET_USD) compares every projected tier with N USD.
//   Default is warning-only (stderr, exit 0); add --budget-strict to exit 3 when any tier exceeds.
// Exit: 0 ok (missing metrics are listed, never fabricated), 1 request failure, 2 invalid arguments,
//   3 a projected tier exceeds the budget under --budget-strict.
import { readFileSync } from "node:fs";

import { budgetGuardrail, costBreakdown, projectTiers, unitCosts } from "./cf-usage-pricing.mjs";

const API = "https://api.cloudflare.com/client/v4";
const args = process.argv.slice(2);
const daysArg = args.includes("--days") ? Number(args[args.indexOf("--days") + 1]) : 7;
const envArg = args.includes("--env") ? args[args.indexOf("--env") + 1] : "production";
const budgetFlagIndex = args.indexOf("--budget-usd");
const budgetRaw = budgetFlagIndex >= 0 ? args[budgetFlagIndex + 1] : process.env.CF_BUDGET_USD;
const budgetFlagMissingValue = budgetFlagIndex >= 0 && (budgetRaw === undefined || budgetRaw.startsWith("--"));
const budgetStrict = args.includes("--budget-strict");
const budgetUsd = budgetRaw === undefined || budgetRaw === "" ? null : Number(budgetRaw);
const usageLine =
  "usage: node cf-usage-baseline.mjs [--days 1..30] [--env production|preview] [--budget-usd N] [--budget-strict]";
if (
  !Number.isInteger(daysArg) ||
  daysArg < 1 ||
  daysArg > 30 ||
  !["production", "preview"].includes(envArg) ||
  budgetFlagMissingValue ||
  (budgetUsd !== null && (!Number.isFinite(budgetUsd) || budgetUsd < 0)) ||
  (budgetStrict && budgetUsd === null)
) {
  console.error(usageLine);
  process.exit(2);
}
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) {
  console.error("CLOUDFLARE_API_TOKEN is required");
  process.exit(2);
}

/** Pull resource identifiers from wrangler.jsonc so the baseline follows the deployed topology. */
function topology(environment) {
  const raw = readFileSync("wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, "");
  const config = JSON.parse(raw.replace(/,(\s*[}\]])/g, "$1"));
  const scope = environment === "preview" ? (config.env?.preview ?? config) : config;
  return {
    scriptName: config.name,
    d1DatabaseIds: (scope.d1_databases ?? []).map((d) => d.database_id),
    kvNamespaceIds: (scope.kv_namespaces ?? []).map((k) => k.id),
    clickDataset: (scope.analytics_engine_datasets ?? []).find((d) => d.binding === "CLICK_AE")?.dataset,
    aeDatasets: (scope.analytics_engine_datasets ?? []).map((d) => d.dataset),
  };
}

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} -> ${res.status}`);
  return text;
}

async function gql(query, variables) {
  const body = JSON.parse(await api("/graphql", { method: "POST", body: JSON.stringify({ query, variables }) }));
  if (body.errors?.length) throw new Error(`graphql: ${body.errors.map((e) => e.message).join("; ")}`);
  return body.data;
}

const sumRows = (rows, pick) => (rows ?? []).reduce((total, row) => total + (Number(pick(row)) || 0), 0);

/** Run one GraphQL metric per UTC day (adaptive datasets cap the queryable range per request). */
async function perDay(window, build) {
  let total = 0;
  for (let t = window.start; t < window.end; t += 86_400_000) {
    const start = new Date(t).toISOString();
    const end = new Date(Math.min(t + 86_400_000, window.end)).toISOString();
    total += await build(start, end);
  }
  return total;
}

async function safe(name, missing, fn) {
  try {
    return await fn();
  } catch (error) {
    missing.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

const topo = topology(envArg);
const end = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
const window = { start: end - daysArg * 86_400_000, end };
const missing = [];

const accountId = JSON.parse(await api("/accounts?per_page=5")).result?.[0]?.id;
if (!accountId) {
  console.error("no account visible to token");
  process.exit(1);
}
const doNamespaces = await safe("doNamespaces", missing, async () =>
  JSON.parse(await api(`/accounts/${accountId}/workers/durable_objects/namespaces?per_page=100`))
    .result.filter((n) => n.script === topo.scriptName)
    .map((n) => n.id),
);

const workers = await safe("workerRequests", missing, () =>
  perDay(window, async (start, finish) => {
    const d = await gql(
      `query($a:String!,$s:Time!,$e:Time!,$n:String!){viewer{accounts(filter:{accountTag:$a}){workersInvocationsAdaptive(limit:10000,filter:{datetime_geq:$s,datetime_lt:$e,scriptName:$n}){sum{requests}}}}}`,
      { a: accountId, s: start, e: finish, n: topo.scriptName },
    );
    return sumRows(d.viewer.accounts[0]?.workersInvocationsAdaptive, (r) => r.sum.requests);
  }),
);
const workerCpuMs = await safe("workerCpu", missing, () =>
  perDay(window, async (start, finish) => {
    const d = await gql(
      `query($a:String!,$s:Time!,$e:Time!,$n:String!){viewer{accounts(filter:{accountTag:$a}){workersInvocationsAdaptive(limit:10000,filter:{datetime_geq:$s,datetime_lt:$e,scriptName:$n}){sum{cpuTimeUs}}}}}`,
      { a: accountId, s: start, e: finish, n: topo.scriptName },
    );
    return sumRows(d.viewer.accounts[0]?.workersInvocationsAdaptive, (r) => r.sum.cpuTimeUs) / 1000;
  }),
);
const doRequests = await safe("doRequests", missing, () =>
  perDay(window, async (start, finish) => {
    const d = await gql(
      `query($a:String!,$s:Time!,$e:Time!,$n:String!){viewer{accounts(filter:{accountTag:$a}){durableObjectsInvocationsAdaptiveGroups(limit:10000,filter:{datetime_geq:$s,datetime_lt:$e,scriptName:$n}){sum{requests}}}}}`,
      { a: accountId, s: start, e: finish, n: topo.scriptName },
    );
    return sumRows(d.viewer.accounts[0]?.durableObjectsInvocationsAdaptiveGroups, (r) => r.sum.requests);
  }),
);
const doRows = doNamespaces?.length
  ? await safe("doRows", missing, async () => {
      let read = 0;
      let written = 0;
      await perDay(window, async (start, finish) => {
        const d = await gql(
          `query($a:String!,$s:Time!,$e:Time!,$ns:[String!]){viewer{accounts(filter:{accountTag:$a}){durableObjectsPeriodicGroups(limit:10000,filter:{datetime_geq:$s,datetime_lt:$e,namespaceId_in:$ns}){sum{rowsRead rowsWritten}}}}}`,
          { a: accountId, s: start, e: finish, ns: doNamespaces },
        );
        const rows = d.viewer.accounts[0]?.durableObjectsPeriodicGroups;
        read += sumRows(rows, (r) => r.sum.rowsRead);
        written += sumRows(rows, (r) => r.sum.rowsWritten);
        return 0;
      });
      return { read, written };
    })
  : null;
const kv = await safe("kvOperations", missing, async () => {
  const totals = { read: 0, write: 0 };
  await perDay(window, async (start, finish) => {
    const d = await gql(
      `query($a:String!,$s:Time!,$e:Time!,$ns:[String!]){viewer{accounts(filter:{accountTag:$a}){kvOperationsAdaptiveGroups(limit:10000,filter:{datetime_geq:$s,datetime_lt:$e,namespaceId_in:$ns}){dimensions{actionType} sum{requests}}}}}`,
      { a: accountId, s: start, e: finish, ns: topo.kvNamespaceIds },
    );
    for (const row of d.viewer.accounts[0]?.kvOperationsAdaptiveGroups ?? []) {
      const action = String(row.dimensions.actionType).toLowerCase();
      if (action === "read") totals.read += Number(row.sum.requests) || 0;
      else totals.write += Number(row.sum.requests) || 0; // write, delete and list share the $5/M rate
    }
    return 0;
  });
  return totals;
});
const d1 = await safe("d1Rows", missing, async () => {
  const totals = { read: 0, written: 0 };
  await perDay(window, async (start, finish) => {
    const d = await gql(
      `query($a:String!,$s:Time!,$e:Time!,$db:[String!]){viewer{accounts(filter:{accountTag:$a}){d1AnalyticsAdaptiveGroups(limit:10000,filter:{datetime_geq:$s,datetime_lt:$e,databaseId_in:$db}){sum{rowsRead rowsWritten}}}}}`,
      { a: accountId, s: start, e: finish, db: topo.d1DatabaseIds },
    );
    const rows = d.viewer.accounts[0]?.d1AnalyticsAdaptiveGroups;
    totals.read += sumRows(rows, (r) => r.sum.rowsRead);
    totals.written += sumRows(rows, (r) => r.sum.rowsWritten);
    return 0;
  });
  return totals;
});

async function aeCount(dataset) {
  const sql = `SELECT SUM(_sample_interval) AS n FROM ${dataset} WHERE timestamp >= toDateTime(${Math.floor(window.start / 1000)}) AND timestamp < toDateTime(${Math.floor(window.end / 1000)}) FORMAT JSON`;
  const body = JSON.parse(
    await api(`/accounts/${accountId}/analytics_engine/sql`, {
      method: "POST",
      body: sql,
      headers: { "content-type": "text/plain" },
    }),
  );
  return Number(body.data?.[0]?.n) || 0;
}
const clicks = topo.clickDataset ? await safe("aeClicks", missing, () => aeCount(topo.clickDataset)) : null;
const aeWrites = await safe("aeWrites", missing, async () => {
  let total = 0;
  for (const dataset of topo.aeDatasets) total += await aeCount(dataset);
  return total;
});

const usage = {
  days: daysArg,
  workerRequests: workers === null ? null : Math.round(workers),
  workerCpuMs,
  doRequests,
  doRowsRead: doRows?.read ?? null,
  doRowsWritten: doRows?.written ?? null,
  kvReads: kv?.read ?? null,
  kvWrites: kv?.write ?? null,
  d1RowsRead: d1?.read ?? null,
  d1RowsWritten: d1?.written ?? null,
  // Workers Logs event counts are not exposed through GraphQL; read them from the Observability dashboard.
  logsEvents: null,
  aeWrites,
  clicks,
};
const projection = projectTiers(usage);
const budget = { ...budgetGuardrail(projection, budgetUsd), strict: budgetStrict };
console.log(
  JSON.stringify(
    {
      window: {
        start: new Date(window.start).toISOString(),
        end: new Date(window.end).toISOString(),
        environment: envArg,
      },
      usage,
      costs: unitCosts(usage),
      costBreakdown: costBreakdown(usage), // 固定/变动拆分 + 按金额降序的 perMetric，便于 FinOps 决策
      projection, // 1M/10M/100M 三档投影（fixedRatio 为估算；见 cf-usage-pricing.mjs）
      budget, // --budget-usd / CF_BUDGET_USD 护栏；默认仅告警，--budget-strict 时超额 exit 3
      missing,
      sources: {
        workers: "workersInvocationsAdaptive",
        durableObjects: ["durableObjectsInvocationsAdaptiveGroups", "durableObjectsPeriodicGroups"],
        kv: "kvOperationsAdaptiveGroups",
        d1: "d1AnalyticsAdaptiveGroups",
        ae: "analytics_engine/sql SUM(_sample_interval)",
      },
    },
    null,
    2,
  ),
);
if (budget.configured && budget.exceeded) {
  const first = projection.tiers.find((tier) => tier.clicksPerMonth === budget.firstExceededTier);
  console.error(
    `[budget] projected ${budget.firstExceededTier} clicks/month costs $${first?.totalUsd ?? "?"} > budget $${budget.budgetUsd}` +
      ` (fixed $${first?.fixedUsd ?? 0} + variable $${first?.variableUsd ?? 0}); fixedRatio are estimates.`,
  );
  if (budgetStrict) process.exit(3);
}
