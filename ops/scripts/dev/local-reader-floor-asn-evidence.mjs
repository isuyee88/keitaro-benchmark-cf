// Recompute the fixed controlled-input ASN contract, without network or a remote write adapter.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import ts from "typescript";
import { canonical, digest } from "./local-upload-confirmation-evidence.mjs";

export const ASN_SOURCE_FILES = Object.freeze([
  "shared/ip-reputation.ts",
  "shared/ip-db-sources.ts",
  "src/lib/ip-reputation-index.ts",
  "src/lib/ip-reputation.ts",
  "shared/countries.ts",
  "shared/inbound-parameters.ts",
  "shared/custom-metrics.ts",
  "src/lib/settings.ts",
  "src/lib/runtime-settings.ts",
  "src/lib/ip-reputation-lookup.ts",
]);
const same = (a, b, label) => assert.equal(canonical(a), canonical(b), label);
const COLLECTOR = "ops/scripts/dev/reader-floor-asn-contract.mjs";
// Only reviewed Git modules enter this process. The VM has no process, fetch, filesystem or external require.
// The child bounds execution and isolates the original module's memo state for each reader invocation.
const REPLAY = `
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const data=JSON.parse(readFileSync(0,'utf8')), loaded=new Map();
for(const [name,version] of Object.entries(data.dependencies))if(require(name+'/package.json').version!==version)throw Error('dependency version mismatch');
const sandbox=vm.createContext({URL,Date:class extends Date { static now(){return 1795766400000;} }});
function load(path){
 if(loaded.has(path))return loaded.get(path).exports;
 if(!Object.hasOwn(data.modules,path))throw Error('module outside fixed closure');
 const module={exports:{}};loaded.set(path,module);
 const localRequire=name=>['ipaddr.js','zod'].includes(name)?require(name):load(posix.normalize(posix.join(posix.dirname(path),name))+'.ts');
 vm.runInContext('(function(module,exports,require){'+data.modules[path]+'\\n})',sandbox,{timeout:1000})(module,module.exports,localRequire);
 return module.exports;
}
const {classifyClickIp}=load('src/lib/ip-reputation-lookup.ts');
let cursor=0;const calls=[];
const binding={IP_DB_CACHE:{get:async key=>{
 const row=data.rows[cursor++];if(!row||row.key!==key)throw Error('KV sequence mismatch');
 calls.push(key);return row.response.status===404?null:row.response.body;
}}};
const firstResult=await classifyClickIp(binding,data.input),boundary=calls.length;
const secondResult=await classifyClickIp(binding,data.input);
if(cursor!==data.rows.length)throw Error('unused KV rows');
process.stdout.write(JSON.stringify({first:{result:firstResult,reads:calls.slice(0,boundary)},second:{result:secondResult,reads:calls.slice(boundary)}}));
`;

export function validateAsnContract(report, { context, gitRead, readBytes, observedAt }) {
  assert.ok(
    report?.kind === "installed-asn-remote-kv-contract" &&
      report.environment === "production" &&
      report.remoteBindings === true &&
      report.mocked === false &&
      report.controlledInput === true &&
      report.cacheApiAvailable === false &&
      report.execution === "original-installed-source/node/real-kv-rest-adapter",
    "recovery_asn_contract",
  );
  same(
    report.target,
    { accountId: context.expectedRemote.accountId, namespaceId: "6be399cf7b0944ce9304b74a346cf64c" },
    "recovery_asn_binding",
  );
  same(
    report.collector,
    { path: COLLECTOR, sha256: digest(gitRead(["show", `${context.tool.sha}:${COLLECTOR}`], false)) },
    "recovery_asn_collector",
  );
  same(
    { sha: report.source?.sha, tree: report.source?.tree },
    context.installed.sha ? { sha: context.installed.sha, tree: context.installed.tree } : null,
    "recovery_asn_source",
  );
  const texts = Object.fromEntries(
    ASN_SOURCE_FILES.map((path) => [path, gitRead(["show", `${context.installed.sha}:${path}`], false)]),
  );
  const locks = [context.installed.sha, context.tool.sha].map((sha) =>
    JSON.parse(gitRead(["show", `${sha}:package-lock.json`], false)),
  );
  for (const dependency of ["ipaddr.js", "zod"]) {
    assert.ok(
      typeof locks[0].packages[`node_modules/${dependency}`]?.version === "string" &&
        typeof locks[0].packages[`node_modules/${dependency}`]?.integrity === "string",
      "recovery_asn_dependency_identity",
    );
    same(
      locks[0].packages[`node_modules/${dependency}`],
      locks[1].packages[`node_modules/${dependency}`],
      "recovery_asn_locked_dependency",
    );
  }
  const dependencies = Object.fromEntries(
    ["ipaddr.js", "zod"].map((name) => [name, locks[0].packages[`node_modules/${name}`].version]),
  );
  same(
    report.source.files,
    ASN_SOURCE_FILES.map((path) => ({ path, sha256: digest(texts[path]) })),
    "recovery_asn_source_closure",
  );
  assert.ok(
    /^[A-Za-z0-9_-]+$/.test(report.generation) && Number.isSafeInteger(report.input?.asn) && report.input.asn > 0,
    "recovery_asn_input",
  );
  same(
    report.input,
    {
      ip: "203.0.113.1",
      asn: report.input.asn,
      settings: {
        enabled: true,
        proxyClasses: ["tor", "vpn", "hosting", "abuse"],
        useTrustedLists: false,
        observeOnly: false,
      },
      bots: { enableTrustedBotList: false, trustedIpList: [], trustedAsnList: [] },
      cacheBase: "https://p.isuyee.com",
    },
    "recovery_asn_controlled_input",
  );
  const time = Date.parse(report.observedAt);
  assert.ok(Number.isFinite(time) && time <= observedAt, "recovery_asn_time");
  assert.ok(Array.isArray(report.files) && report.files.length === 8, "recovery_asn_observations");
  const rows = report.files.map((f, i) => {
    assert.equal(f.path, `kv-${i}.json`, "recovery_asn_file_order");
    const bytes = readBytes(f.path);
    assert.ok(bytes.length === f.bytes && digest(bytes) === f.sha256, "recovery_asn_raw_hash");
    const row = JSON.parse(bytes);
    assert.ok(
      Number.isFinite(Date.parse(row.observedAt)) &&
        Date.parse(row.observedAt) <= time &&
        Date.parse(row.observedAt) >= Date.parse("2026-11-27T01:50:06.261Z"),
      "recovery_asn_raw_time",
    );
    same(
      row.request,
      {
        method: "GET",
        origin: "https://api.cloudflare.com",
        path: `/accounts/${report.target.accountId}/storage/kv/namespaces/${report.target.namespaceId}/values/${encodeURIComponent(row.key)}`,
      },
      "recovery_asn_raw_request",
    );
    assert.ok(
      [200, 404].includes(row.response?.status) && typeof row.response.body === "string" && !row.response.headers,
      "recovery_asn_raw_response",
    );
    return row;
  });
  const prefix = `ipdb:idx:${report.generation}:`;
  same(
    rows.map((r) => r.key),
    [
      "ipdb:idx:gen",
      prefix + "asn:hosting",
      "ipdb:idx:gen",
      prefix + "meta",
      prefix + "v4:203",
      prefix + "asn:hosting",
      prefix + "asn:vpn",
      prefix + "v4:203",
    ],
    "recovery_asn_keys",
  );
  assert.ok(
    rows[0].response.status === 200 &&
      rows[0].response.body === report.generation &&
      rows[2].response.body === report.generation &&
      rows[1].response.status === 200 &&
      rows[1].response.body === rows[5].response.body &&
      JSON.parse(rows[1].response.body).includes(report.input.asn),
    "recovery_asn_real_positive",
  );
  const modules = Object.fromEntries(
    Object.entries(texts).map(([path, source]) => [
      path,
      ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    ]),
  );
  let replay;
  try {
    replay = JSON.parse(
      execFileSync(process.execPath, ["--input-type=module", "-e", REPLAY], {
        input: JSON.stringify({ modules, rows: rows.slice(2), input: report.input, dependencies }),
        encoding: "utf8",
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
        env: Object.fromEntries(
          Object.entries(process.env).filter(([k]) => ["SystemRoot", "WINDIR", "PATH"].includes(k)),
        ),
      }),
    );
  } catch {
    // Never expose provider observations through child diagnostics.
    throw Error("recovery_asn_replay_failed");
  }
  same(replay, { first: report.first, second: report.second }, "recovery_asn_recomputed");
  same(replay.first.result, replay.second.result, "recovery_asn_memo_result");
  assert.ok(
    replay.first.result.reasons.includes("dc:asn") &&
      replay.first.reads.filter((k) => /:asn:(hosting|vpn)$/.test(k)).length === 2 &&
      replay.second.reads.every((k) => !/:asn:(hosting|vpn)$/.test(k)),
    "recovery_asn_memo_reads",
  );
  return true;
}
