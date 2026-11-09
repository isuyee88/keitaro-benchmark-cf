/** Mirrors the existing persisted Geo profile schema; countries are not ISO2-only. */
export const GEO_PROFILE_LIMITS = { items: 200, id: 64, name: 100, countries: 300, country: 80 } as const;
// Includes the existing schema's worst-case escaped strings before JSON decoding.
export const GEO_PROFILES_MAX_STORED_CHARS = 32 * 1024 * 1024;
export interface GeoProfileOption {
  id: string;
  name: string;
  countries: string[];
}
