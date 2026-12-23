/**
 * @module shared/smart-subid
 * Smart affiliate network Sub ID matcher and Offer-ID-anchored URL injector.
 * Shared across Worker runtime, frontend preview UI, and generated landing tracking scripts.
 */

export type SubIdPlacement = "after_offer_id" | "append";

export interface AffiliateSubIdRule {
  id: string;
  name: string;
  subIdParam: string;
  hostPatterns: readonly string[];
  queryHints?: readonly string[];
  offerIdKeys: readonly string[];
}

export interface DetectedSubIdMatch {
  networkId: string;
  networkName: string;
  subIdParam: string;
  matchedBy: "override" | "network" | "url_host" | "url_query" | "fallback";
  offerIdKeys: readonly string[];
}

export const OFFER_ID_PARAM_KEYS: readonly string[] = [
  "offer_id",
  "offerid",
  "oid",
  "offid",
  "offer",
  "o",
  "awinmid",
  "pid",
  "aid",
  "adid",
  "m",
  "c",
  "mid",
  "vendor",
  "tag",
  "campaign_id",
  "id",
];

export const AFFILIATE_SUBID_RULES: readonly AffiliateSubIdRule[] = [
  {
    id: "impact",
    name: "Impact",
    subIdParam: "subId1",
    hostPatterns: ["impact.com", "sjv.io", "evyy.net", "pxf.io", "7eer.net", "ojrq.net", "irclickid"],
    queryHints: ["irclickid", "irgwc"],
    offerIdKeys: ["offer_id", "adid", "campaign_id", "c"],
  },
  {
    id: "cj-affiliate",
    name: "CJ Affiliate",
    subIdParam: "sid",
    hostPatterns: ["anrdoezrs.net", "dpbolvw.net", "jdoqocy.com", "kqzyfj.com", "tkqlhce.com", "cj.com", "emjcd.com"],
    queryHints: ["cjsku", "cjevent"],
    offerIdKeys: ["offer_id", "pid", "aid"],
  },
  {
    id: "awin",
    name: "Awin",
    subIdParam: "clickref",
    hostPatterns: ["awin1.com", "zenaps.com", "dwin1.com"],
    queryHints: ["awinmid", "awinaffid"],
    offerIdKeys: ["awinmid", "offer_id", "awinaffid"],
  },
  {
    id: "shareasale",
    name: "ShareASale",
    subIdParam: "afftrack",
    hostPatterns: ["shareasale.com", "shareasale-analytics.com"],
    queryHints: ["urllink", "b"],
    offerIdKeys: ["m", "offer_id"],
  },
  {
    id: "clickbank",
    name: "ClickBank",
    subIdParam: "tid",
    hostPatterns: ["hop.clickbank.net", "clickbank.net"],
    queryHints: ["vendor"],
    offerIdKeys: ["vendor", "offer_id", "pid"],
  },
  {
    id: "maxbounty",
    name: "MaxBounty",
    subIdParam: "s2",
    hostPatterns: ["maxbounty.com", "mb103.com", "mb104.com", "afflat3d2.com"],
    queryHints: ["offid"],
    offerIdKeys: ["o", "offid", "offer_id"],
  },
  {
    id: "partnerboost",
    name: "PartnerBoost",
    subIdParam: "uid",
    hostPatterns: ["partnerboost.com", "pbtrack.com", "go.pb.com"],
    offerIdKeys: ["offer_id", "oid", "pid"],
  },
  {
    id: "hasoffers-tune",
    name: "HasOffers / TUNE",
    subIdParam: "aff_sub",
    hostPatterns: ["go2cloud.org", "hasoffers.com", "tune.com"],
    queryHints: ["aff_id", "aff_sub"],
    offerIdKeys: ["offer_id", "aff_id"],
  },
  {
    id: "everflow",
    name: "Everflow",
    subIdParam: "sub1",
    hostPatterns: ["everflowclient.io", "eflow.team"],
    queryHints: ["oid", "affid"],
    offerIdKeys: ["oid", "offer_id"],
  },
  {
    id: "affise",
    name: "Affise",
    subIdParam: "clickid",
    hostPatterns: ["g2afse.com", "affise.com"],
    queryHints: ["slid"],
    offerIdKeys: ["offer_id", "pid"],
  },
  {
    id: "admitad",
    name: "Admitad",
    subIdParam: "subid",
    hostPatterns: ["ad.admitad.com", "admitad.com", "alitems.com", "fas.st"],
    queryHints: ["ulp"],
    offerIdKeys: ["offer_id", "ulp"],
  },
  {
    id: "rakuten-advertising",
    name: "Rakuten Advertising",
    subIdParam: "u1",
    hostPatterns: ["click.linksynergy.com", "linksynergy.com", "rakuten.com"],
    queryHints: ["offerid", "mid"],
    offerIdKeys: ["offerid", "offer_id", "mid"],
  },
  {
    id: "partnerstack",
    name: "PartnerStack",
    subIdParam: "subid",
    hostPatterns: ["partnerstack.com", "grsm.io"],
    queryHints: ["ps_partner_key", "psxid"],
    offerIdKeys: ["offer_id", "ps_partner_key"],
  },
  {
    id: "cake",
    name: "CAKE",
    subIdParam: "s1",
    hostPatterns: ["cktrk.com", "c2strack.com"],
    queryHints: ["a", "c"],
    offerIdKeys: ["c", "offer_id", "o"],
  },
  {
    id: "amazon",
    name: "Amazon Associates",
    subIdParam: "ascsubtag",
    hostPatterns: ["amazon.com", "amazon.co.uk", "amazon.de", "amazon.co.jp", "amzn.to"],
    queryHints: ["tag"],
    offerIdKeys: ["tag", "offer_id"],
  },
  {
    id: "generic-s2s",
    name: "Generic S2S",
    subIdParam: "subid",
    hostPatterns: [],
    offerIdKeys: ["offer_id", "offerid", "oid", "id"],
  },
];

export const AFFILIATE_NETWORK_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "auto", label: "智能自动匹配 (按 Offer URL / 联盟特征)" },
  ...AFFILIATE_SUBID_RULES.map((r) => ({ value: r.id, label: `${r.name} (${r.subIdParam})` })),
];

const FALLBACK_RULE = AFFILIATE_SUBID_RULES[AFFILIATE_SUBID_RULES.length - 1];
const SAFE_PARAM_NAME_RE = /^[a-zA-Z0-9_.-]{1,32}$/;
const SUBID_MACRO_RE = /\{(?:subid|click_id)\}/gi;

function findRuleByHint(networkHint: string | undefined): AffiliateSubIdRule | undefined {
  const clean = (networkHint ?? "").trim().toLowerCase();
  if (!clean || clean === "auto") return undefined;
  return AFFILIATE_SUBID_RULES.find((r) => r.id === clean || r.name.toLowerCase() === clean);
}

function matchRuleByUrl(parsed: URL): { rule: AffiliateSubIdRule; matchedBy: "url_host" | "url_query" } | null {
  const host = parsed.hostname.toLowerCase();
  const fullPath = `${host}${parsed.pathname.toLowerCase()}`;
  for (const rule of AFFILIATE_SUBID_RULES) {
    if (rule.hostPatterns.some((pat) => host === pat || host.endsWith(`.${pat}`) || fullPath.includes(pat))) {
      return { rule, matchedBy: "url_host" };
    }
  }
  const paramNames = new Set<string>();
  for (const key of parsed.searchParams.keys()) paramNames.add(key.toLowerCase());
  for (const rule of AFFILIATE_SUBID_RULES) {
    if (rule.queryHints && rule.queryHints.length > 0 && rule.queryHints.every((h) => paramNames.has(h))) {
      return { rule, matchedBy: "url_query" };
    }
  }
  for (const rule of AFFILIATE_SUBID_RULES) {
    if (
      rule.queryHints &&
      rule.queryHints.some((h) => h.length >= 4 && paramNames.has(h))
    ) {
      return { rule, matchedBy: "url_query" };
    }
  }
  return null;
}

export function detectAffiliateSubIdRule(
  offerUrl: string,
  options?: { networkHint?: string; customSubIdParam?: string },
): DetectedSubIdMatch {
  const custom = (options?.customSubIdParam ?? "").trim();
  const hinted = findRuleByHint(options?.networkHint);
  let urlMatch: { rule: AffiliateSubIdRule; matchedBy: "url_host" | "url_query" } | null = null;
  try {
    urlMatch = matchRuleByUrl(new URL(offerUrl));
  } catch {
    urlMatch = null;
  }
  const baseRule = hinted ?? urlMatch?.rule ?? FALLBACK_RULE;
  if (custom && SAFE_PARAM_NAME_RE.test(custom)) {
    return {
      networkId: baseRule.id,
      networkName: baseRule.name,
      subIdParam: custom,
      matchedBy: "override",
      offerIdKeys: baseRule.offerIdKeys,
    };
  }
  if (hinted) {
    return {
      networkId: hinted.id,
      networkName: hinted.name,
      subIdParam: hinted.subIdParam,
      matchedBy: "network",
      offerIdKeys: hinted.offerIdKeys,
    };
  }
  if (urlMatch) {
    return {
      networkId: urlMatch.rule.id,
      networkName: urlMatch.rule.name,
      subIdParam: urlMatch.rule.subIdParam,
      matchedBy: urlMatch.matchedBy,
      offerIdKeys: urlMatch.rule.offerIdKeys,
    };
  }
  return {
    networkId: FALLBACK_RULE.id,
    networkName: FALLBACK_RULE.name,
    subIdParam: FALLBACK_RULE.subIdParam,
    matchedBy: "fallback",
    offerIdKeys: FALLBACK_RULE.offerIdKeys,
  };
}

function findOfferIdParamIndex(entries: Array<[string, string]>, preferredKeys: readonly string[]): number {
  const keyOrder = [...preferredKeys, ...OFFER_ID_PARAM_KEYS];
  const lowerOrder = [...new Set(keyOrder.map((k) => k.toLowerCase()))];
  for (const key of lowerOrder) {
    const idx = entries.findIndex(([name]) => name.toLowerCase() === key);
    if (idx >= 0) return idx;
  }
  return -1;
}

export interface InjectSubIdOptions {
  networkHint?: string;
  customSubIdParam?: string;
  placement?: SubIdPlacement;
}

export interface InjectSubIdResult {
  url: string;
  match: DetectedSubIdMatch;
  insertedAfterKey: string | null;
  replacedMacro: boolean;
}

/**
 * Intelligently resolves the affiliate Sub ID parameter and injects `subIdValue`
 * immediately after the Offer ID parameter (or replaces `{subid}`/`{click_id}` in-place).
 */
export function injectSubIdAfterOfferId(
  offerUrl: string,
  subIdValue: string,
  options: InjectSubIdOptions = {},
): InjectSubIdResult {
  const match = detectAffiliateSubIdRule(offerUrl, options);
  const cleanSubId = subIdValue.trim();
  if (!cleanSubId) {
    return { url: offerUrl, match, insertedAfterKey: null, replacedMacro: false };
  }
  if (SUBID_MACRO_RE.test(offerUrl)) {
    SUBID_MACRO_RE.lastIndex = 0;
    const replaced = offerUrl.replace(SUBID_MACRO_RE, encodeURIComponent(cleanSubId));
    return { url: replaced, match, insertedAfterKey: null, replacedMacro: true };
  }
  try {
    const parsed = new URL(offerUrl);
    const paramName = match.subIdParam;
    const lowerParam = paramName.toLowerCase();
    const filtered: Array<[string, string]> = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      if (k.toLowerCase() !== lowerParam) filtered.push([k, v]);
    }
    const placement = options.placement ?? "after_offer_id";
    const anchorIdx = placement === "after_offer_id" ? findOfferIdParamIndex(filtered, match.offerIdKeys) : -1;
    const nextParams = new URLSearchParams();
    let insertedAfterKey: string | null = null;
    if (anchorIdx >= 0) {
      for (let i = 0; i < filtered.length; i++) {
        nextParams.append(filtered[i][0], filtered[i][1]);
        if (i === anchorIdx) {
          nextParams.append(paramName, cleanSubId);
          insertedAfterKey = filtered[i][0];
        }
      }
    } else {
      for (const [k, v] of filtered) nextParams.append(k, v);
      nextParams.append(paramName, cleanSubId);
    }
    parsed.search = nextParams.toString();
    return { url: parsed.toString(), match, insertedAfterKey, replacedMacro: false };
  } catch {
    return { url: offerUrl, match, insertedAfterKey: null, replacedMacro: false };
  }
}
