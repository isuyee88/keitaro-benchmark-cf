import { describe, expect, it } from "vitest";

import { APP_NAME, pageTitleFor } from "./page-title";

const ROUTES = [
  { label: "Dashboard", to: "/" },
  { label: "Campaigns", to: "/campaigns" },
  { label: "Clicks log · Reports", to: "/reports/clicks" },
  { label: "Main · Settings", to: "/settings/main" },
];

describe("pageTitleFor", () => {
  it("uses the page label followed by the app name", () => {
    expect(pageTitleFor("/", ROUTES)).toBe(`Dashboard · ${APP_NAME}`);
    expect(pageTitleFor("/campaigns", ROUTES)).toBe(`Campaigns · ${APP_NAME}`);
    expect(pageTitleFor("/reports/clicks", ROUTES)).toBe(`Clicks log · Reports · ${APP_NAME}`);
  });

  it("matches detail pages by the longest route prefix", () => {
    expect(pageTitleFor("/campaigns/41", ROUTES)).toBe(`Campaigns · ${APP_NAME}`);
    expect(pageTitleFor("/settings/main/aliases", ROUTES)).toBe(`Main · Settings · ${APP_NAME}`);
  });

  it("does not let the root route or partial segments match other pages", () => {
    expect(pageTitleFor("/unknown", ROUTES)).toBe(APP_NAME);
    expect(pageTitleFor("/campaignsx", ROUTES)).toBe(APP_NAME);
  });
});
