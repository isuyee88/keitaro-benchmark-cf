// Offline, reviewable source ingestion. Never runs on a visitor's click request.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const SOURCES = [
  { id: "arcjet", name: "Arcjet well-known-bots", url: "https://github.com/arcjet/well-known-bots", license: "MIT" },
  {
    id: "bad-bot-blocker",
    name: "NGINX Ultimate Bad Bot Blocker (selected scanner identities)",
    url: "https://github.com/mitchellkrogza/nginx-ultimate-bad-bot-blocker",
    license: "MIT",
  },
];
const SCANNERS = new Set([
  "acunetix",
  "arachni",
  "nikto",
  "sqlmap",
  "masscan",
  "nuclei",
  "zgrab",
  "nessus",
  "openvas",
  "havij",
]);
const STRONG_IDENTITY =
  /bot|spider|crawler|python|urllib|undici|node-fetch|aiohttp|httpx|scrapy|curl|wget|headless|httpclient|http-client|zgrab|acunetix|nikto|sqlmap|nuclei|phantomjs|selenium|playwright|puppeteer|axios|guzzlehttp/i;

export function literalUaPattern(raw) {
  if (typeof raw !== "string") return null;
  const starts = raw.startsWith("^");
  const ends = starts && raw.endsWith("$");
  let content = raw.slice(starts ? 1 : 0, ends ? -1 : undefined);
  let literal = "";
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch === "\\") {
      const next = content[++i];
      if (!next || !"/ .+()_-".includes(next)) return null;
      literal += next;
    } else {
      if (".*+?^${}()|[]".includes(ch)) return null;
      literal += ch;
    }
  }
  if (literal.length < (ends ? 2 : 5) || literal.length > 256 || /[\u0000-\u001f\u007f]/.test(literal)) return null;
  return { match: ends ? "exact" : starts ? "prefix" : "contains", pattern: literal };
}

export function buildUaSeed(arcjetText, badAgentsText, version) {
  const rows = JSON.parse(arcjetText);
  if (!Array.isArray(rows) || !rows.length || rows.length > 5000) throw new Error("Invalid upstream catalog");
  const rules = [];
  for (const entry of rows) {
    if (
      !/^[a-z0-9-]+$/.test(entry.id) ||
      !Array.isArray(entry.categories) ||
      !entry.categories.length ||
      entry.categories.every((category) => category === "unknown") ||
      !Array.isArray(entry.pattern?.accepted) ||
      !Array.isArray(entry.pattern.forbidden) ||
      entry.pattern.forbidden.length
    )
      continue;
    for (const [index, pattern] of entry.pattern.accepted.entries()) {
      const literal = literalUaPattern(pattern);
      if (!literal) continue;
      const enabled = literal.match !== "contains" || STRONG_IDENTITY.test(literal.pattern);
      rules.push({
        id: `arcjet:${entry.id}:${index}`,
        ...literal,
        enabled,
        category: entry.categories.join(", "),
        source: "arcjet",
        comment: enabled
          ? "Public automation identity; not proof of malicious activity."
          : "Review before enabling: this identity may also appear in app or browser traffic.",
      });
    }
  }
  for (const raw of badAgentsText.split(/\r?\n/)) {
    const pattern = raw.trim();
    if (!SCANNERS.has(pattern.toLowerCase())) continue;
    if (rules.some((rule) => rule.pattern.toLowerCase() === pattern.toLowerCase())) continue;
    rules.push({
      id: `bad-bot-blocker:${pattern.toLowerCase()}`,
      pattern,
      match: "contains",
      enabled: true,
      category: "scanner",
      source: "bad-bot-blocker",
      comment: "Selected scanner identity; UA can be spoofed.",
    });
  }
  rules.push({
    id: "local:b2b-shared-flow",
    pattern: "Mozilla/5.0 B2bSharedFlow",
    match: "exact",
    enabled: true,
    category: "test",
    source: "local-confirmed",
    comment: "User-confirmed automated test UA from the 2026-11-27 click audit.",
  });
  if (rules.length > 900 || new Set(rules.map((rule) => rule.id)).size !== rules.length)
    throw new Error("Catalog exceeds reviewed bounds or has duplicate IDs");
  return {
    version,
    sources: SOURCES.map((source, i) => ({
      ...source,
      sha256: createHash("sha256")
        .update(i ? badAgentsText : arcjetText)
        .digest("hex"),
    })),
    rules,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length !== 3)
    throw new Error("Usage: node build-bot-ua-seed.mjs <arcjet.json> <bad-user-agents.list> <snapshot-date>");
  const [arcjetText, badAgentsText] = await Promise.all(args.slice(0, 2).map((path) => readFile(path, "utf8")));
  const seed = buildUaSeed(arcjetText, badAgentsText, args[2]);
  await writeFile(
    new URL("../../../shared/bot-ua-seed.json", import.meta.url),
    JSON.stringify(seed, null, 2) + "\n",
    "utf8",
  );
  console.log(
    JSON.stringify({
      rules: seed.rules.length,
      enabled: seed.rules.filter((rule) => rule.enabled).length,
      sources: seed.sources,
    }),
  );
}
