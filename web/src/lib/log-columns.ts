/** Shared reference catalog. Availability is supplied by each log's read model. */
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

type SubIdNumber =
  | 1
  | 2
  | 3
  | 4
  | 5
  | 6
  | 7
  | 8
  | 9
  | 10
  | 11
  | 12
  | 13
  | 14
  | 15
  | 16
  | 17
  | 18
  | 19
  | 20
  | 21
  | 22
  | 23
  | 24
  | 25
  | 26
  | 27
  | 28
  | 29
  | 30;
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
  const subIds = Array.from({ length: 30 }, (_, i) => [`subId${i + 1}` as LogDimensionKey, `Sub ID ${i + 1}`] as const);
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

/** Date parts use UTC, matching the stored event timestamp; invalid timestamps stay unavailable. */
export function logDatePart(timestamp: string, part: "year" | "month" | "day" | "hour"): string {
  if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return "—";
  const iso = new Date(timestamp).toISOString();
  const ranges = { year: [0, 4], month: [5, 7], day: [8, 10], hour: [11, 13] } as const;
  return iso.slice(...ranges[part]);
}
