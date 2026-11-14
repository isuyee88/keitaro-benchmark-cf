/** Shared reference catalog. Availability is supplied by each log's read model. */
import { parseStrictTimestamp } from "./strict-timestamp";
const DIMENSIONS = [
  ["eventType", "Event type"],
  ["campaignName", "Campaign"],
  ["campaignGroup", "Campaign group"],
  ["landingGroup", "Landing page group"],
  ["offerGroup", "Offer group"],
  ["flowName", "Flow"],
  ["site", "Site"],
  ["requestedWith", "X-Requested-With"],
  ["referrer", "Referrer"],
  ["searchEngine", "Search engine"],
  ["keyword", "Keyword"],
  ["visitorCode", "Visitor code"],
  ["campaignGroupId", "Campaign group ID"],
  ["offerGroupId", "Offer group ID"],
  ["landingGroupId", "Landing group ID"],
  ["landingPageId", "LP ID"],
  ["offerEntityId", "Offer ID"],
  ["affiliateNetworkId", "Aff. Network ID"],
  ["trafficSourceId", "TS ID"],
  ["adCampaignId", "Ad Campaign ID"],
  ["externalId", "External ID"],
  ["mobileOperator", "Mobile operator"],
  ["isp", "ISP"],
  ["countryName", "Country"],
  ["language", "Language"],
  ["userAgent", "User agent"],
  ["operatingSystem", "Operational system"],
  ["osVersion", "OS version"],
  ["browserName", "Browser"],
  ["browserVersion", "Browser version"],
  ["ipMask16", "IP 1.2.*.*"],
  ["ipMask24", "IP 1.2.3.*"],
  ["cost", "Cost"],
  ["domain", "Domain"],
  ["domainGroupId", "Domain group ID"],
  ["domainGroup", "Domain group"],
  ["year", "Year"],
  ["month", "Month"],
  ["day", "Day"],
  ["hour", "Hour"],
] as const;

type SubIdNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
export type LogDimensionKey = (typeof DIMENSIONS)[number][0] | `subId${SubIdNumber}`;
export interface LogColumn<R, K extends string = string> {
  key: K;
  label: string;
  missing?: boolean;
  value: (row: R) => string | number;
}

/** Existing labels win, preserving stored keys and avoiding duplicate selector choices. */
export function optionalLogColumns<R>(
  existing: ReadonlyArray<LogColumn<R>>,
  values: Partial<Record<LogDimensionKey, (row: R) => string | number>>,
): Array<LogColumn<R, LogDimensionKey>> {
  const subIds = Array.from({ length: 10 }, (_, i) => [`subId${i + 1}` as LogDimensionKey, `Sub ID ${i + 1}`] as const);
  const dimensions = [...DIMENSIONS.slice(0, 21), ...subIds, ...DIMENSIONS.slice(21)];
  return dimensions
    .filter(([key, label]) => !existing.some((c) => c.key === key || c.label === label))
    .map(([key, label]) => ({
      key,
      label,
      missing: !values[key],
      value: values[key] ?? (() => "—"),
    }));
}

/** Date parts use UTC, matching the stored event timestamp; invalid timestamps stay unavailable.
 * #288：与 fmtDateTime 共用 strict-timestamp 解析，分列与完整时间必然同源。 */
export function logDatePart(timestamp: string, part: "year" | "month" | "day" | "hour"): string {
  return parseStrictTimestamp(timestamp)?.[part] ?? "—";
}
