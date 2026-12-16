/**
 * @module shared/conversion-visitor-fields
 * Whitelisted visitor context fields projected onto conversion rows.
 */
/** Original visitor evidence only. Conversion business attribution is defined separately. */
export const CONVERSION_VISITOR_FIELDS = [
  { key: "country", label: "Country", source: "dimensions", path: "country" },
  { key: "device", label: "Device", source: "dimensions", path: "device" },
  { key: "os", label: "OS", source: "dimensions", path: "os" },
  { key: "browser", label: "Browser", source: "dimensions", path: "browser" },
  { key: "referrer", label: "Referrer", source: "dimensions", path: "referrer" },
  { key: "ip", label: "IP address", source: "network", path: "ip" },
  { key: "asn", label: "ASN", source: "network", path: "asn" },
  { key: "asOrganization", label: "AS organization", source: "network", path: "asOrganization" },
  { key: "colo", label: "Cloudflare node", source: "network", path: "colo" },
  { key: "region", label: "Region", source: "network", path: "region" },
  { key: "city", label: "City", source: "network", path: "city" },
  { key: "timezone", label: "IP timezone", source: "network", path: "timezone" },
  { key: "httpProtocol", label: "HTTP protocol", source: "network", path: "httpProtocol" },
  { key: "tlsVersion", label: "TLS version", source: "network", path: "tlsVersion" },
  { key: "tlsCipher", label: "TLS cipher", source: "network", path: "tlsCipher" },
  { key: "xRequestedWith", label: "X-Requested-With", source: "network", path: "xRequestedWith" },
  { key: "language", label: "Language", source: "network", path: "acceptLanguage" },
  { key: "keyword", label: "Keyword", source: "client", path: "keyword" },
  { key: "searchEngine", label: "Search engine", source: "client", path: "searchEngine" },
  { key: "userAgent", label: "User agent", source: "client", path: "userAgent" },
] as const;
