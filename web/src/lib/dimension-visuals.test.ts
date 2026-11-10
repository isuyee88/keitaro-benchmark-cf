import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import DimensionValue from "../components/DimensionValue";
import { dimensionKindForColumn, dimensionVisual } from "./dimension-visuals";

describe("graphical report dimensions", () => {
  it.each([
    ["browser", "Chrome", "chrome"],
    ["browser", " Google Chrome ", "chrome"],
    ["browser", "Microsoft Edge", "edge"],
    ["browser", "Firefox", "firefox"],
    ["browser", "Mobile Safari", "safari"],
    ["browser", "Opera", "opera"],
    ["os", "Windows", "windows"],
    ["os", "iOS", "apple"],
    ["os", "Mac OS X", "apple"],
    ["os", "Android", "android"],
    ["os", "Linux", "linux"],
    ["device", "mobile", "mobile"],
    ["device", "Desktop", "desktop"],
    ["device", "Tablet", "tablet"],
    ["device", "bot", "bot"],
  ])("maps %s / %s without changing visible data", (kind, value, icon) => {
    expect(dimensionVisual(kind, value)).toMatchObject({ label: value.trim(), icon: { key: icon } });
  });

  it.each(["US", "gb", " CN ", "JP", "DE", "BR", "ZA", "NZ", "XK"])("resolves a local flag for %s", (value) => {
    const visual = dimensionVisual("country", value);
    expect(visual).toMatchObject({ label: value.trim(), icon: { type: "flag", key: value.trim().toLowerCase() } });
    expect(existsSync(`public/icons/flags/${visual.icon?.key}.svg`)).toBe(true);
  });

  it.each(["ZZ", "XX", "T1", "USA", "../../us", "<img src=x>", "https://example.com/us.svg", "constructor"])(
    "does not build flag URLs from unknown or unsafe country %s",
    (value) => {
      expect(dimensionVisual("country", value)).toEqual({ label: value, icon: null });
    },
  );

  it.each(["country", "browser", "os", "device", "campaignId"])("handles missing and unknown %s", (kind) => {
    for (const value of [null, undefined, "", "   "]) {
      expect(dimensionVisual(kind, value)).toEqual({ label: "—", icon: null });
    }
    for (const value of ["other", "Unknown", "—", "__proto__", "constructor", "new-unrecognized-value"]) {
      expect(dimensionVisual(kind, value)).toEqual({ label: value, icon: null });
    }
  });

  it("maps optional log aliases while leaving ordinary columns alone", () => {
    for (const key of ["country", "countryName"]) expect(dimensionKindForColumn(key)).toBe("country");
    for (const key of ["browser", "browserName", "browserLogo"]) expect(dimensionKindForColumn(key)).toBe("browser");
    for (const key of ["os", "operatingSystem"]) expect(dimensionKindForColumn(key)).toBe("os");
    expect(dimensionKindForColumn("device")).toBe("device");
    for (const key of ["campaignId", "cost", "deviceModel", "constructor", "__proto__"]) {
      expect(dimensionKindForColumn(key)).toBeUndefined();
    }
  });

  it("renders decorative icons once alongside accessible unchanged text", () => {
    const country = renderToStaticMarkup(createElement(DimensionValue, { kind: "country", value: "US" }));
    expect(country).toContain('src="/icons/flags/us.svg"');
    expect(country).toContain('alt=""');
    expect(country).toContain('aria-hidden="true"');
    expect(country).toContain('width="20"');
    expect(country).toContain(">US</span>");
    for (const [kind, value] of [
      ["browser", "Chrome"],
      ["os", "iOS"],
      ["device", "mobile"],
    ]) {
      const markup = renderToStaticMarkup(createElement(DimensionValue, { kind, value }));
      expect(markup).toContain("<svg");
      expect(markup).toContain('aria-hidden="true"');
      expect(markup).toContain(`>${value}</span>`);
      expect(markup).not.toContain("https://");
    }
  });

  it("escapes unexpected labels and never invents metadata for missing values", () => {
    const markup = renderToStaticMarkup(createElement(DimensionValue, { kind: "country", value: '<img src="x">' }));
    expect(markup).not.toContain("<img");
    expect(markup).toContain("&lt;img");
    const missing = renderToStaticMarkup(createElement(DimensionValue, { kind: "os", value: null }));
    expect(missing).not.toContain("<svg");
    expect(missing).toContain("—");
  });

  it("ships asset attribution with the application", () => {
    const notices = readFileSync("public/icons/NOTICE.txt", "utf8");
    expect(notices).toContain("flag-icons 7.6.0");
    expect(notices).toContain("Font Awesome Free 7.3.1");
  });
});
