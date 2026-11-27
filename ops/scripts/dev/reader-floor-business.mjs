#!/usr/bin/env node
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  openSync,
  closeSync,
  unlinkSync,
  renameSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { canonical } from "./local-upload-confirmation-evidence.mjs";
import { RECOVERY_COLLECTORS, validateRecoveryBusiness } from "./local-reader-floor-business-evidence.mjs";
import { collectAsnContract, reserveAsnDirectory, checkInstalledCheckout } from "./reader-floor-asn-contract.mjs";
import { collectLandingContract, checkBrowserJournal } from "./reader-floor-landing.mjs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BASE = "https://p.isuyee.com";
const VERSION = "08cf8f61-8845-44d9-a1cc-1bb5e7bb0fbc";
const SHA = "3eaad254fd6957fae919115dfabd561494315144";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const ACCOUNT = "d1215a30b84b673ef0367010b0e78c10";
const DEPLOYMENT = "0f1e3d9e-ec98-4e2e-8fbe-02bf7dab7ecc";
const TREE = "f3de711b45981749b6870f9665f67b14888a60fd";
const ARTIFACT = "d71d815786b9b7502e4bce8831b3c62c532347d736d1e2abe1e4a30ff45a3567";
const RELEASE_MESSAGE = `commit=${SHA} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/585 release=e517e6f1-b89e-4125-8595-64067be7d82c`;
export function sanitize(value, secrets = []) {
  if (Array.isArray(value)) return value.map((item) => sanitize(item, secrets));
  if (typeof value === "string")
    return secrets.reduce((text, secret) => (secret ? text.replaceAll(secret, "[redacted]") : text), value);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (key.toLowerCase() === "location") {
        try {
          clickIdentity(item);
        } catch {
          return [key, "[redacted]"];
        }
      }
      const sensitive =
        /^(?:api|postback|admin|cloudflare|access|refresh|cf)?(?:token|key|password|secret|authorization|cookie|setcookie)$/i.test(
          key.replace(/[-_]/g, ""),
        );
      return [sanitize(key, secrets), sensitive ? "[redacted]" : sanitize(item, secrets)];
    }),
  );
}
export function writeObservation(file, value) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + "\n");
  writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
  return bytes;
}
function replaceJournal(file, value) {
  const temp = `${file}.${randomUUID()}.tmp`;
  writeObservation(temp, value);
  renameSync(temp, file);
}
export function reuseObservation(dir, name, prior, request) {
  if (prior.status !== "complete") throw Error(`Uncertain operation ${name}; reconcile by case ID before proceeding`);
  const filename = `${name}.json`;
  if (!/^[a-z0-9-]+$/.test(name) || prior.file !== filename || prior.path !== filename)
    throw Error("Journal response manifest mismatch");
  const bytes = readFileSync(join(dir, filename));
  if (digest(bytes) !== prior.sha256 || bytes.length !== prior.bytes) throw Error("Journal response hash mismatch");
  const observation = JSON.parse(bytes);
  if (
    canonical(observation.request) !== canonical(request) ||
    (prior.requestHash !== undefined && prior.requestHash !== digest(canonical(request)))
  )
    throw Error("Journal request mismatch");
  return observation;
}
export function clickIdentity(location) {
  const url = new URL(location);
  if (
    url.origin !== "https://example.com" ||
    url.pathname !== "/reader-floor" ||
    url.username ||
    url.password ||
    url.hash
  )
    throw Error("Unexpected synthetic offer");
  const costs = url.searchParams.getAll("cost");
  if (
    costs.length > 1 ||
    costs.some((cost) => cost !== "0") ||
    [...url.searchParams.keys()].some((key) => key !== "subid" && key !== "cost")
  )
    throw Error("Unexpected synthetic offer parameters");
  const values = url.searchParams.getAll("subid");
  const subid = values[0];
  if (values.length !== 1 || !subid || !/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(subid))
    throw Error("Invalid short click reference");
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let value = 0n;
  for (const ch of subid) value = (value << 5n) | BigInt(alphabet.indexOf(ch));
  const hex = value.toString(16).padStart(32, "0");
  return {
    subid,
    clickId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
  };
}
export function cacheSources(header) {
  const read = (prefix, allowed) => {
    const matches = [...header.matchAll(new RegExp(`(?:^|,\\s*)${prefix}:([a-z0-9]+);dur=[0-9.]+`, "g"))];
    if (matches.length !== 1 || !allowed.includes(matches[0][1])) throw Error("Missing or conflicting cache source");
    return matches[0][1];
  };
  const config = read("cfg-src", ["memo", "cache", "kv", "d1"]);
  const capacity = read("cap-src", ["memo", "cache", "kv", "d1", "none"]);
  return {
    config,
    capacity,
    d1From: [...(config === "d1" ? ["cfg-src:d1"] : []), ...(capacity === "d1" ? ["cap-src:d1"] : [])].join(","),
  };
}

function readCredentialFile(path) {
  try {
    return parseEnv(readFileSync(path, "utf8"));
  } catch {
    throw Error("Unable to read credential file");
  }
}

export async function collect({
  output = process.env.READER_FLOOR_OUTPUT_DIR,
  credentialsFile = process.env.READER_FLOOR_CREDENTIAL_FILE,
  cloudflareCredentialsFile = process.env.READER_FLOOR_CLOUDFLARE_CREDENTIAL_FILE,
  installedRoot = process.env.READER_FLOOR_ARTIFACT_ROOT,
  accountId,
} = {}) {
  if (!output || !credentialsFile || !installedRoot)
    throw Error("Explicit output, installed checkout and credential file paths are required");
  installedRoot = resolve(installedRoot);
  const dir = resolve(output);
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, "collector.lock");
  const fd = openSync(lock, "wx", 0o600);
  try {
    const config = readCredentialFile(credentialsFile);
    if (!config.ADMIN_USERNAME || !config.ADMIN_PASSWORD || !config.POSTBACK_KEY)
      throw Error("Existing credential file is incomplete");
    const cf = cloudflareCredentialsFile
      ? readCredentialFile(cloudflareCredentialsFile)
      : {
          CLOUDFLARE_ACCOUNT_ID: config.CLOUDFLARE_ACCOUNT_ID ?? process.env.CLOUDFLARE_ACCOUNT_ID,
          CLOUDFLARE_API_TOKEN: config.CLOUDFLARE_API_TOKEN ?? process.env.CLOUDFLARE_API_TOKEN,
        };
    if ((accountId ?? cf.CLOUDFLARE_ACCOUNT_ID) !== ACCOUNT) throw Error("Cloudflare account mismatch");
    const cloudflareToken = cf.CLOUDFLARE_API_TOKEN;
    if (!cloudflareToken) throw Error("Cloudflare read credential unavailable");
    checkInstalledCheckout(installedRoot);
    const journalFile = join(dir, "journal.json");
    const existingJournal = existsSync(journalFile);
    let journal = existingJournal
      ? JSON.parse(readFileSync(journalFile, "utf8"))
      : {
          caseId: `rf-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`,
          startedAt: new Date().toISOString(),
          operations: {},
        };
    if (
      !/^rf-[a-z0-9-]{1,20}$/.test(journal.caseId) ||
      !Number.isFinite(Date.parse(journal.startedAt)) ||
      !journal.operations ||
      typeof journal.operations !== "object" ||
      Array.isArray(journal.operations)
    )
      throw Error("Invalid collector journal");
    for (const [name, prior] of Object.entries(journal.operations)) {
      if (prior?.status !== "complete")
        throw Error(`Uncertain operation ${name}; reconcile by case ID before proceeding`);
    }
    checkBrowserJournal(dir, clickIdentity);
    const saveJournal = () => replaceJournal(journalFile, journal);
    const files = [];
    let token = "";
    const secretValues = () => [config.ADMIN_PASSWORD, config.POSTBACK_KEY, cloudflareToken, token];
    const sanitizeRecord = (value) => sanitize(value, secretValues());
    async function request(
      name,
      path,
      { method = "GET", body, auth = true, sideEffect = false, postback = false, secret = false } = {},
    ) {
      if (
        !/^[a-z0-9-]+$/.test(name) ||
        !/^\/(?!\/)[^#\r\n\\]*$/.test(path) ||
        /[?&](?:token|key|password|secret|authorization)=/i.test(path)
      )
        throw Error("Invalid fixed origin request");
      const requestRecord = { method, origin: BASE, path, ...(body === undefined ? {} : { body }) };
      const recordedRequest = sanitizeRecord(requestRecord);
      const prior = journal.operations[name];
      if (sideEffect && prior) {
        const observation = reuseObservation(dir, name, prior, recordedRequest);
        files.push({ path: prior.file, sha256: prior.sha256, bytes: prior.bytes });
        return observation.response;
      }
      const filename = `${name}.json`;
      if (!secret && existsSync(join(dir, filename)))
        throw Error("Observation filename already exists; reconcile before proceeding");
      const requestHash = digest(canonical(recordedRequest));
      if (sideEffect) {
        journal = {
          ...journal,
          operations: { ...journal.operations, [name]: { status: "pending", method, path, requestHash } },
        };
        saveJournal();
      }
      const headers = { "user-agent": "reader-floor-recovery/1" };
      if (auth) headers.authorization = `Bearer ${token}`;
      if (postback) headers["x-postback-key"] = config.POSTBACK_KEY;
      if (body !== undefined) headers["content-type"] = "application/json";
      const response = await fetch(BASE + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(25000),
      });
      const text = await response.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
      const result = {
        status: response.status,
        headers: Object.fromEntries(
          ["content-type", "location", "server-timing", "cf-ray"].flatMap((key) =>
            response.headers.has(key) ? [[key, response.headers.get(key)]] : [],
          ),
        ),
        body: data,
      };
      if (secret) return result;
      const record = sanitizeRecord({
        observedAt: new Date().toISOString(),
        redactedFields: ["token", "key", "password", "secret", "authorization", "cookie", "set-cookie"],
        request: requestRecord,
        response: result,
      });
      const bytes = writeObservation(join(dir, filename), record);
      const manifest = { path: filename, sha256: digest(bytes), bytes: bytes.length };
      files.push(manifest);
      if (sideEffect) {
        journal = {
          ...journal,
          operations: {
            ...journal.operations,
            [name]: { status: "complete", ...manifest, file: filename, requestHash },
          },
        };
        saveJournal();
      }
      return result;
    }
    if (!existingJournal) writeObservation(journalFile, journal);
    const run = randomUUID();
    const health = await request(`health-${run}`, "/api/health", { auth: false });
    if (
      health.status !== 200 ||
      health.body.status !== "ok" ||
      health.body.cloudflareVersion?.id !== VERSION ||
      health.body.cloudflareVersion?.tag !== `gh-${SHA}`
    )
      throw Error("Installed version changed or unavailable");
    const login = await request("login", "/api/admin/auth/login", {
      method: "POST",
      auth: false,
      secret: true,
      body: { username: config.ADMIN_USERNAME, password: config.ADMIN_PASSWORD },
    });
    if (login.status !== 200 || typeof login.body.token !== "string")
      throw Error("Existing administrator login failed");
    token = login.body.token;
    async function create(kind, body) {
      const response = await request(`create-${kind}`, `/api/admin/${kind}`, {
        method: "POST",
        body,
        sideEffect: true,
      });
      if (response.status !== 201 || !response.body.ok || !/^[1-9][0-9]*$/.test(String(response.body.row?.id)))
        throw Error(`Synthetic ${kind} creation failed (${response.status})`);
      return String(response.body.row.id);
    }
    const offerId = await create("offers", {
      name: `${journal.caseId}-offer`,
      url: "https://example.com/reader-floor?subid={subid}",
      status: "active",
      offer_type: "redirect",
      redirect_type: "302",
      payout: 0,
    });
    const campaignId = await create("campaigns", {
      name: `${journal.caseId}-campaign`,
      state: "active",
      default_offer_id: offerId,
      cost: 0,
    });
    const flowId = await create("flows", {
      name: `${journal.caseId}-flow`,
      campaign_id: campaignId,
      offer_id: offerId,
      state: "active",
      collect_clicks: 1,
    });
    const clicked = [];
    for (let index = 0; index < 2; index++) {
      const response = await request(`click-${index}`, `/c/${campaignId}`, { auth: false, sideEffect: true });
      if (response.status !== 302) throw Error(`Synthetic click status ${response.status}`);
      clicked.push({
        ...clickIdentity(response.headers.location),
        file: `click-${index}.json`,
        cache: cacheSources(response.headers["server-timing"] ?? ""),
      });
    }
    const conversionId = `${journal.caseId}-conversion`;
    const postback = await request("postback", "/api/postback", {
      method: "POST",
      auth: false,
      postback: true,
      sideEffect: true,
      body: { clickId: clicked[0].subid, conversionId, status: "sale", revenue: 0 },
    });
    if (postback.status !== 200 || postback.body.meta?.clickId !== clicked[0].clickId)
      throw Error("Postback did not resolve the short click reference");
    const since = encodeURIComponent(new Date(Date.parse(journal.startedAt) - 60000).toISOString());
    const conversionPath = `/api/admin/conversions?since_iso=${since}&conversion_id=${encodeURIComponent(conversionId)}&limit=1`;
    const conversionName = `conversion-query-${run}`;
    const converted = await request(conversionName, conversionPath);
    const conversion = converted.body.rows?.find((row) => row.conversionId === conversionId);
    if (converted.status !== 200 || !conversion || conversion.clickId !== clicked[0].clickId)
      throw Error("Persisted conversion mismatch");
    let rows = [];
    let clickQueryFile;
    for (let attempt = 0; attempt < 12; attempt++) {
      const name = `click-query-${run}-${attempt}`;
      const query = await request(name, `/api/admin/clicks?since_iso=${since}&campaign_id=${campaignId}&limit=200`);
      rows = query.status === 200 && Array.isArray(query.body.rows) ? query.body.rows : [];
      clickQueryFile = `${name}.json`;
      if (clicked.every((item) => rows.some((row) => row.clickId === item.clickId))) break;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    const persisted = clicked.map((item) => rows.find((row) => row.clickId === item.clickId));
    if (persisted.some((row) => !row)) throw Error("Synthetic clicks did not materialize in query");
    const fields = ["campaignId", "offerId", "flowId", "landingId", "sourceId"];
    if (fields.some((field) => String(conversion[field] ?? "") !== String(persisted[0][field] ?? "")))
      throw Error("Persisted click and conversion attribution mismatch");
    for (let i = 0; i < persisted.length; i++) {
      const row = persisted[i];
      if (
        String(row.campaignId) !== campaignId ||
        String(row.offerId) !== offerId ||
        String(row.flowId) !== flowId ||
        row.context?.workerVersion !== VERSION
      )
        throw Error("Click fixture or installed version mismatch");
      if ((row.context?.d1From ?? "") !== clicked[i].cache.d1From) throw Error("Cache cohort persistence mismatch");
    }
    if (clicked[0].clickId === clicked[1].clickId || clicked.every((item) => item.cache.capacity === "d1"))
      throw Error("Cache cohort needs distinct clicks and at least one warm capacity source");
    const asnRow = persisted.find((row) =>
      row.requestContext?.ip_reason?.some((reason) => ["dc:asn", "vpn:asn"].includes(reason)),
    );
    const asnReason = asnRow?.requestContext.ip_reason.find((reason) => ["dc:asn", "vpn:asn"].includes(reason));
    let asn = asnRow && {
      file: clickQueryFile,
      clickId: asnRow.clickId,
      expectedAsn: Number(asnRow.requestContext.asn),
      expectedReason: asnReason,
    };
    if (!asn) {
      const live = persisted.find(
        ({ requestContext: c }) =>
          Number.isSafeInteger(Number(c?.asn)) &&
          Number(c.asn) > 0 &&
          ["clean", "hosting", "vpn", "tor", "abuse"].includes(c.ip_class) &&
          typeof c.ip_proxy === "boolean" &&
          Number.isFinite(c.ip_score),
      );
      if (!live) throw Error("Installed click has no usable live ASN classification");
      const { path: prefix, output: outputDirectory } = reserveAsnDirectory(dir);
      const contract = await collectAsnContract({
        installedRoot,
        outputDirectory,
        accountId: ACCOUNT,
        token: cloudflareToken,
      });
      const file = `${prefix}/asn-contract.json`;
      const bytes = readFileSync(join(dir, file));
      files.push(
        { path: file, sha256: digest(bytes), bytes: bytes.length },
        ...contract.files.map((entry) => ({ ...entry, path: `${prefix}/${entry.path}` })),
      );
      asn = { mode: "original-source-real-kv", file, liveClickId: live.clickId };
    }
    const landing = await collectLandingContract({
      request,
      dir,
      run,
      caseId: journal.caseId,
      installedRoot,
      clickIdentity,
      cloudflareToken,
      sanitizeRecord,
      replaceJournal,
    });
    const conversionFile = `${conversionName}.json`;
    const collectorFiles = RECOVERY_COLLECTORS.map((path) => ({
      path,
      sha256: digest(readFileSync(new URL(`./${path.split("/").at(-1)}`, import.meta.url))),
    }));
    const evidence = {
      "click-persisted": [clicked[0].file, clickQueryFile],
      "postback-attributed": ["postback.json", conversionFile],
      "query-persisted": [clickQueryFile, conversionFile],
      "cache-cohort": [...clicked.map((row) => row.file), clickQueryFile],
      "asn-hit": [asn.file],
      "landing-reader-capture": landing.evidence,
    };
    const checks = Object.entries(evidence).map(([name, paths]) => ({ name, caseId: journal.caseId, evidence: paths }));
    const result = {
      schemaVersion: 1,
      kind: "installed-reader-floor-business",
      source: {
        sha: SHA,
        tree: TREE,
        artifactSha256: ARTIFACT,
      },
      target: {
        accountId: ACCOUNT,
        workerName: "keitaro-benchmark-cf",
        deploymentId: DEPLOYMENT,
        versionId: VERSION,
      },
      collector: collectorFiles[0],
      collectorFiles,
      environment: "production",
      remoteBindings: true,
      mocked: false,
      observedAt: new Date().toISOString(),
      checks,
      files: [...files, ...landing.files],
      observations: {
        fixture: { campaignId, flowId, offerId },
        click: clicked[0],
        clickQuery: { file: clickQueryFile },
        postback: { file: "postback.json", conversionId },
        conversionQuery: { file: `${conversionName}.json` },
        cacheCohort: {
          coldFile: clicked[0].file,
          warmFile: clicked[1].file,
          clickIds: clicked.map((row) => row.clickId),
        },
        asn,
        landing: landing.observation,
      },
      incomplete: [],
    };
    const toolRoot = fileURLToPath(new URL("../../../", import.meta.url));
    const target = { ...result.target, versionTag: `gh-${SHA}`, versionMessage: RELEASE_MESSAGE };
    validateRecoveryBusiness(result, {
      context: {
        installed: { sha: SHA, tree: TREE },
        tool: { sha: "collector-working-tree" },
        artifactSha256: ARTIFACT,
        expectedRemote: target,
      },
      gitRead(args) {
        const [sha, path] = args[1].split(":");
        if (sha === "collector-working-tree") return readFileSync(join(toolRoot, path), "utf8");
        if (sha !== SHA) throw Error("Unexpected source for local evidence validation");
        return execFileSync("git", args, {
          cwd: installedRoot,
          env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
          encoding: "utf8",
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
      },
      readObservationBytes: (path) => readFileSync(join(dir, path)),
    });
    const file = join(dir, `business-${run}.json`);
    writeObservation(file, result);
    return { file, caseId: journal.caseId, checks: checks.map(({ name }) => name) };
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  collect()
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
