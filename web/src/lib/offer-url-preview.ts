/**
 * @module web/src/lib/offer-url-preview
 * Pure helpers for Offer URL outbound parameter preview (merging selected Network's
 * `offer_parameters`) and auto-detecting the affiliate network from pasted tracking URLs.
 */
import type { EntityRow } from "./entities";

export interface OfferParamPair {
  name: string;
  value: string;
}

export interface OfferOutboundPreview {
  previewUrl: string;
  addedParams: OfferParamPair[];
  duplicateParams: string[];
}

export interface DetectedNetworkMatch {
  networkId: string;
  networkName: string;
  matchedTemplate: string;
}

const RESERVED_PARAM_NAMES = new Set(["subid", "token", "__proto__", "constructor", "prototype"]);

const HOST_TO_NETWORK_TEMPLATE: ReadonlyArray<{ suffix: string; template: string }> = [
  { suffix: "partnerboost.com", template: "partnerboost" },
  { suffix: "pboost.me", template: "partnerboost" },
  { suffix: "impact.com", template: "impact" },
  { suffix: "sjv.io", template: "impact" },
  { suffix: "evyy.net", template: "impact" },
  { suffix: "anrdoezrs.net", template: "cj-affiliate" },
  { suffix: "dpbolvw.net", template: "cj-affiliate" },
  { suffix: "tkqlhce.com", template: "cj-affiliate" },
  { suffix: "jdoqocy.com", template: "cj-affiliate" },
  { suffix: "awin1.com", template: "awin" },
  { suffix: "linksynergy.com", template: "rakuten-advertising" },
  { suffix: "clickbank.net", template: "clickbank" },
  { suffix: "shareasale.com", template: "shareasale" },
  { suffix: "everflowclient.io", template: "everflow" },
];

function parseSingleOfferParamRow(row: unknown): OfferParamPair | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const { name, value } = row as Partial<OfferParamPair>;
  const cleanName = typeof name === "string" ? name.trim() : "";
  if (!cleanName || cleanName.length > 100 || RESERVED_PARAM_NAMES.has(cleanName.toLowerCase())) return null;
  if (typeof value !== "string" || value.length > 2048) return null;
  return { name: cleanName, value };
}

/**
 * Parses a Network's `offer_parameters` JSON string into valid `{name, value}` rows,
 * mirroring the runtime rules in `src/lib/network-offer-parameters.ts`.
 */
export function parsePreviewOfferParameters(raw: unknown): OfferParamPair[] {
  let rows = raw;
  if (typeof raw === "string") {
    if (!raw.trim() || raw.length > 20_000) return [];
    try {
      rows = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(rows) || rows.length > 50) return [];
  return rows.map(parseSingleOfferParamRow).filter((item): item is OfferParamPair => item !== null);
}

/**
 * Builds a live preview of the final outbound Offer URL after merging the selected
 * Network's `offer_parameters`. Flags any parameter already present in the Offer URL
 * so operators know they do not need to manually duplicate `&uid={click_id}`.
 */
export function buildOfferOutboundPreview(
  offerUrl: string,
  networkOfferParameters: unknown,
): OfferOutboundPreview | null {
  const trimmed = offerUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const params = parsePreviewOfferParameters(networkOfferParameters);
  if (params.length === 0) return null;

  const existingLower = new Set<string>();
  for (const key of parsed.searchParams.keys()) existingLower.add(key.toLowerCase());

  const addedParams: OfferParamPair[] = [];
  const duplicateParams: string[] = [];
  const appendedSegments: string[] = [];

  for (const pair of params) {
    if (existingLower.has(pair.name.toLowerCase())) {
      duplicateParams.push(pair.name);
      continue;
    }
    addedParams.push(pair);
    appendedSegments.push(`${encodeURIComponent(pair.name)}=${pair.value}`);
  }

  let previewUrl = trimmed;
  if (appendedSegments.length > 0) {
    const hashIdx = previewUrl.indexOf("#");
    const base = hashIdx >= 0 ? previewUrl.slice(0, hashIdx) : previewUrl;
    const hash = hashIdx >= 0 ? previewUrl.slice(hashIdx) : "";
    const sep = base.includes("?") ? (base.endsWith("?") || base.endsWith("&") ? "" : "&") : "?";
    previewUrl = `${base}${sep}${appendedSegments.join("&")}${hash}`;
  }

  return { previewUrl, addedParams, duplicateParams };
}

/**
 * Detects an Affiliate Network from a pasted Offer URL's hostname and matches it
 * against the workspace's existing active Networks (by `template` or `name`).
 */
export function detectNetworkFromOfferUrl(
  offerUrl: string,
  networks: readonly EntityRow[],
): DetectedNetworkMatch | null {
  const trimmed = offerUrl.trim();
  if (!trimmed) return null;
  let hostname = "";
  try {
    hostname = new URL(trimmed).hostname.toLowerCase();
  } catch {
    return null;
  }
  const hit = HOST_TO_NETWORK_TEMPLATE.find(
    (entry) => hostname === entry.suffix || hostname.endsWith(`.${entry.suffix}`),
  );
  if (!hit) return null;

  const needle = hit.template.toLowerCase();
  const shortNeedle = needle.split("-")[0];
  const matched =
    networks.find(
      (n) =>
        String(n.template ?? "")
          .trim()
          .toLowerCase() === needle,
    ) ??
    networks.find((n) =>
      String(n.name ?? "")
        .trim()
        .toLowerCase()
        .includes(shortNeedle),
    );

  if (!matched) return null;
  return {
    networkId: String(matched.id),
    networkName: String(matched.name ?? matched.id),
    matchedTemplate: hit.template,
  };
}
