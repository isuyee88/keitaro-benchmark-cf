/**
 * @module shared/countries
 * ISO 3166-1 alpha-2 country catalog, lookup helpers, and Geo profile insertion validation.
 */
/** ISO 3166-1 alpha-2 countries, plus XK used by the existing Geo/flag data.
 * Display names come from the platform's English CLDR data via ECMA-402.
 * Region-only flag assets (EU, UN, etc.) are deliberately not country choices.
 */
export const COUNTRY_CODES: readonly string[] = Object.freeze(
  (
    "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
    "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
    "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
    "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS " +
    "MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS " +
    "RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW " +
    "TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW"
  ).split(" "),
);

const codes = new Set(COUNTRY_CODES);
const displayNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "code" });
/** Frozen catalog of country `{ code, name }` pairs sorted by English name. */
export const COUNTRIES: readonly Readonly<{ code: string; name: string }>[] = Object.freeze(
  COUNTRY_CODES.map((code) => Object.freeze({ code, name: displayNames.of(code) ?? code })).sort((a, b) =>
    a.name.localeCompare(b.name, "en"),
  ),
);
const names = new Map<string, string | null>();
for (const country of COUNTRIES) {
  const key = country.name.toLocaleLowerCase("en");
  names.set(key, names.has(key) && names.get(key) !== country.code ? null : country.code);
}

/** Exact codes or unambiguous English catalog names only; never guess unknown regions. */
export function countryCode(value: string): string | null {
  const trimmed = value.trim();
  const code = trimmed.toUpperCase();
  return codes.has(code) ? code : (names.get(trimmed.toLocaleLowerCase("en")) ?? null);
}

/**
 * Formats a country code or alias into its English display name.
 * @param value - Country code or name.
 * @returns Display label.
 */
export function countryLabel(value: string): string {
  const code = countryCode(value);
  return code ? (displayNames.of(code) ?? code) : `${value} (Unknown country)`;
}

/** Preserve unknown legacy values; known name/code aliases collapse to one canonical code. */
export function normalizeCountryValues(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => countryCode(value) ?? value.trim()))];
}

/** Geo groups can be larger than a Flow row; insertion must be atomic rather than truncated. */
export type GeoProfileLabelResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

/**
 * Atomically validates and merges a Geo profile's countries into an existing Flow filter list (max 50).
 * @param current - Currently selected country values.
 * @param countries - Countries from the Geo profile.
 * @param t - Optional i18n label resolver.
 * @returns Merged country list or validation error.
 */
export function countryProfileInsertion(
  current: readonly string[],
  countries: readonly string[],
  t?: GeoProfileLabelResolver,
): { ok: true; values: string[] } | { ok: false; error: string } {
  const normalized = normalizeCountryValues(countries);
  const unknown = normalized.filter((value) => countryCode(value) === null);
  if (unknown.length)
    return {
      ok: false,
      error: t
        ? t(
            "flowFilters.error.geoUnknownCountries",
            `Unknown country in Geo profile: ${unknown.join(", ")}. Edit the profile before inserting it.`,
            { countries: unknown.join(", ") },
          )
        : `Unknown country in Geo profile: ${unknown.join(", ")}. Edit the profile before inserting it.`,
    };
  const values = [...new Set([...current, ...normalized])];
  if (values.length > 50)
    return {
      ok: false,
      error: t
        ? t(
            "flowFilters.error.geoTooMany",
            "This Geo profile would exceed the Flow condition limit of 50 country values. Use a smaller profile.",
          )
        : "This Geo profile would exceed the Flow condition limit of 50 country values. Use a smaller profile.",
    };
  return { ok: true, values };
}
