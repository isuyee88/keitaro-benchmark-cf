import type { QueryClient } from "@tanstack/react-query";
import { GEO_PROFILE_LIMITS, type GeoProfileOption } from "../../../shared/geo-profiles";
import { apiFetch, ApiError } from "./api";

export const geoProfilesQueryKey = ["runtime", "geo-profiles", "v1"] as const;
const exact = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max && value.trim() === value;

/** Strict independent wire parser; no Settings fallback or frontend runtime Zod. */
export function parseGeoProfiles(value: unknown): GeoProfileOption[] {
  if (
    !exact(value, ["ok", "items"]) ||
    value.ok !== true ||
    !Array.isArray(value.items) ||
    value.items.length > GEO_PROFILE_LIMITS.items
  )
    throw new ApiError("Invalid Geo profiles response", 502, "invalid_geo_profiles_response");
  return value.items.map((item: unknown) => {
    if (
      !exact(item, ["id", "name", "countries"]) ||
      !text(item.id, GEO_PROFILE_LIMITS.id) ||
      !text(item.name, GEO_PROFILE_LIMITS.name) ||
      !Array.isArray(item.countries) ||
      item.countries.length > GEO_PROFILE_LIMITS.countries ||
      !item.countries.every((country: unknown) => text(country, GEO_PROFILE_LIMITS.country))
    )
      throw new ApiError("Invalid Geo profiles response", 502, "invalid_geo_profiles_response");
    return { id: item.id, name: item.name, countries: [...item.countries] };
  });
}
export async function fetchGeoProfiles(signal?: AbortSignal): Promise<GeoProfileOption[]> {
  return parseGeoProfiles(await apiFetch<unknown>("/api/runtime/geo-profiles", { cache: "no-store", signal }));
}
export function invalidateGeoProfiles(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: geoProfilesQueryKey });
}
