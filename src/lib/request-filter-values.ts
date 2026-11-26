import type { ClickInputValue } from "./click-input";
import type { ClickRequestContext } from "./click-request-context";

/**
 * Map request-time click evidence into Flow filter values. Only fields available before the
 * routing decision are exposed; missing or wrong-typed values stay unavailable (three-state
 * filter semantics skip the Flow rather than pretending a default).
 */
const NUMERIC_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  client_tcp_rtt: "clientTcpRtt",
  client_quic_rtt: "clientQuicRtt",
  edge_delivery_rate: "edgeDeliveryRate",
  asn_number: "asn",
  // Computed risk score (0–100, high = bot-like), published before filter evaluation.
  bot_score: "bot_score",
  // Raw Cloudflare Bot Management score (1–99, low = bot-like).
  bot_management_score: "score",
  client_trust_score: "clientTrustScore",
});

const TEXT_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  as_organization: "asOrganization",
  verified_bot_category: "verifiedBotCategory",
  ja3_hash: "ja3Hash",
  ja4: "ja4",
  colo: "colo",
  http_protocol: "httpProtocol",
  tls_version: "tlsVersion",
  tls_cipher: "tlsCipher",
  ip_timezone: "timezone",
  continent_code: "continent",
  postal_code: "postalCode",
  region_code: "regionCode",
  request_priority: "requestPriority",
  client_accept_encoding: "clientAcceptEncoding",
  sec_ch_ua: "secChUa",
  sec_ch_ua_platform: "secChUaPlatform",
  sec_ch_ua_mobile: "secChUaMobile",
});

const BOOLEAN_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  is_eu_country: "isEuCountry",
});

const available = (value: string): ClickInputValue => ({ state: "available", value });

export function requestFilterValues(context: ClickRequestContext): Record<string, ClickInputValue> {
  const out: Record<string, ClickInputValue> = {};
  for (const [filter, source] of Object.entries(NUMERIC_FIELDS)) {
    const raw = context[source];
    if (typeof raw === "number" && Number.isFinite(raw)) out[filter] = available(String(raw));
    else if (typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw)))
      out[filter] = available(raw.trim());
  }
  for (const [filter, source] of Object.entries(TEXT_FIELDS)) {
    const raw = context[source];
    if (typeof raw === "string" && raw !== "") out[filter] = available(raw);
  }
  for (const [filter, source] of Object.entries(BOOLEAN_FIELDS)) {
    const raw = context[source];
    if (typeof raw === "boolean") out[filter] = available(String(raw));
  }
  return out;
}
