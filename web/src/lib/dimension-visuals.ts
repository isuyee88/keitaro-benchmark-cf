import { COUNTRY_FLAGS } from "./country-flags";

export type DimensionKind = "country" | "browser" | "device" | "os";
export type BrandIconKey =
  "chrome" | "edge" | "firefox" | "safari" | "opera" | "windows" | "apple" | "android" | "linux";
export type DeviceIconKey = "desktop" | "mobile" | "tablet" | "bot";
export type DimensionIcon =
  { type: "flag"; key: string } | { type: "brand"; key: BrandIconKey } | { type: "device"; key: DeviceIconKey };

const BROWSERS: Readonly<Record<string, BrandIconKey>> = {
  chrome: "chrome",
  "google chrome": "chrome",
  chromium: "chrome",
  edge: "edge",
  "microsoft edge": "edge",
  firefox: "firefox",
  "mozilla firefox": "firefox",
  safari: "safari",
  "mobile safari": "safari",
  opera: "opera",
};
const SYSTEMS: Readonly<Record<string, BrandIconKey>> = {
  windows: "windows",
  "windows phone": "windows",
  android: "android",
  ios: "apple",
  ipados: "apple",
  macos: "apple",
  "mac os": "apple",
  "mac os x": "apple",
  linux: "linux",
  ubuntu: "linux",
};
const DEVICES: Readonly<Record<string, DeviceIconKey>> = {
  desktop: "desktop",
  pc: "desktop",
  computer: "desktop",
  mobile: "mobile",
  phone: "mobile",
  smartphone: "mobile",
  tablet: "tablet",
  ipad: "tablet",
  bot: "bot",
  robot: "bot",
};
const COLUMN_KINDS: Readonly<Record<string, DimensionKind>> = {
  country: "country",
  countryName: "country",
  browser: "browser",
  browserName: "browser",
  browserLogo: "browser",
  os: "os",
  operatingSystem: "os",
  device: "device",
};

function ownValue<T>(map: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

export function dimensionKindForColumn(key: string): DimensionKind | undefined {
  return ownValue(COLUMN_KINDS, key);
}

/** Presentation only: retain the supplied label; never infer missing event metadata. */
export function dimensionVisual(
  kind: string,
  value: string | number | null | undefined,
): { label: string; icon: DimensionIcon | null } {
  const label = value == null ? "—" : String(value).trim() || "—";
  const normalized = label.toLowerCase();
  if (kind === "country" && COUNTRY_FLAGS.has(normalized)) return { label, icon: { type: "flag", key: normalized } };
  if (kind === "browser" || kind === "os") {
    const key = ownValue(kind === "browser" ? BROWSERS : SYSTEMS, normalized);
    if (key) return { label, icon: { type: "brand", key } };
  }
  if (kind === "device") {
    const key = ownValue(DEVICES, normalized);
    if (key) return { label, icon: { type: "device", key } };
  }
  return { label, icon: null };
}
