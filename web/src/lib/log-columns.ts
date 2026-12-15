import i18n from "./i18n";
import { fmtDateTime } from "./report";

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

/** Existing labels win, preserving stored keys and avoiding duplicate selector choices.
 * `omit` drops dimensions a given log type cannot render (no data source, or duplicate of a base column). */
export function optionalLogColumns<R>(
  existing: ReadonlyArray<LogColumn<R>>,
  values: Partial<Record<LogDimensionKey, (row: R) => string | number>>,
  options: { omit?: ReadonlyArray<LogDimensionKey> } = {},
): Array<LogColumn<R, LogDimensionKey>> {
  const subIds = Array.from({ length: 10 }, (_, i) => [`subId${i + 1}` as LogDimensionKey, `Sub ID ${i + 1}`] as const);
  const anchor = DIMENSIONS.findIndex(([key]) => key === "externalId") + 1;
  const dimensions = [...DIMENSIONS.slice(0, anchor), ...subIds, ...DIMENSIONS.slice(anchor)];
  const omit = new Set<string>(options.omit ?? []);
  return dimensions
    .filter(([key, label]) => !omit.has(key) && !existing.some((c) => c.key === key || c.label === label))
    .map(([key, label]) => ({
      key,
      label,
      missing: !values[key],
      value: values[key] ?? (() => "—"),
    }));
}

/** #1549: UI label for a log column follows the active locale; `fallback` stays the canonical
 * English source label (also the stable CSV header). Unknown/future columns keep the fallback. */
export function logColumnLabel(key: string, fallback: string): string {
  return i18n.t(`log.col.${key}`, { defaultValue: fallback });
}

/** #1549: localized group heading in the log details dialog. */
export function logGroupLabel(key: string, fallback: string): string {
  return i18n.t(`log.group.${key}`, { defaultValue: fallback });
}

const YES_NO_COLUMNS = new Set(["isBot", "isUnique", "unique", "attributed", "isEuCountry"]);

/**
 * #1549: display-layer localization for log cell/detail values whose data-layer contract stays
 * English (unit tests + CSV values). Headers stay canonical English; only rendered text follows UI.
 */
export function logCellText(key: string, value: string): string {
  if (YES_NO_COLUMNS.has(key)) {
    if (value === "Yes") return i18n.t("common.yes", { defaultValue: "Yes" });
    if (value === "No") return i18n.t("common.no", { defaultValue: "No" });
    return value;
  }
  if (key === "status" || key === "contextState") {
    if (value === "Collection disabled (privacy)") {
      return i18n.t("logs.detail.privacyDisabled", { defaultValue: value });
    }
    return i18n.t(`ui.${value}`, { defaultValue: value });
  }
  return value;
}

/** Date parts slice the exact same Settings → Main clock as the primary "Date and time" column.
 * The default report timezone is UTC, but a non-UTC timezone must never disagree with the full
 * timestamp at midnight (the `(UTC)` labels were removed for the same reason in #1538). */
export function logDatePart(timestamp: string, part: "year" | "month" | "day" | "hour"): string {
  const formatted = fmtDateTime(timestamp);
  if (!formatted) return "—";
  const ranges = { year: [0, 4], month: [5, 7], day: [8, 10], hour: [11, 13] } as const;
  return formatted.slice(...ranges[part]);
}
