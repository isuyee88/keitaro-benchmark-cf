import { GEO_PROFILES_MAX_STORED_CHARS, type GeoProfileOption } from "../../shared/geo-profiles";
import { geoProfilesSchema } from "./settings";
import type { Env } from "../types";
import { prepareStmt } from "../infra/db";

/** Reads only the fixed Geo profile setting. No runtime snapshot/KV access. */
export async function readGeoProfileOptions(env: Env): Promise<GeoProfileOption[]> {
  const row = await prepareStmt(env.DB, "SELECT value FROM app_settings WHERE key = ? LIMIT 1", [
    "geo_profiles",
  ]).first<{ value: unknown }>();
  let stored: unknown;
  if (row === null) stored = {};
  else {
    if (typeof row?.value !== "string" || row.value.length > GEO_PROFILES_MAX_STORED_CHARS)
      throw new Error("Invalid Geo profile storage");
    stored = JSON.parse(row.value) as unknown;
    // items has a schema default for initial setup. An existing malformed row
    // must not silently acquire that default. Explicit [] remains empty.
    if (stored === null || typeof stored !== "object" || !Object.hasOwn(stored, "items"))
      throw new Error("Invalid Geo profile storage");
  }
  const parsed = geoProfilesSchema.parse(stored);
  return parsed.items.map(({ id, name, countries }) => ({ id, name, countries: [...countries] }));
}
