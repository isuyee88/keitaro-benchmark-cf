import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";

import EntityRefLink from "../components/EntityRefLink";
import { entityHref, entityCreateHref, filteredListHref, logEntityForColumn, dimensionEntity } from "./entity-link";

describe("entityHref", () => {
  it("maps each entity to its router edit URL", () => {
    expect(entityHref("offers", 42)).toBe("/offers/42");
    expect(entityHref("campaigns", "7")).toBe("/campaigns/7");
    expect(entityHref("networks", "3")).toBe("/networks/3");
    expect(entityHref("flows", "12")).toBe("/flows/12");
    expect(entityHref("landings", 5)).toBe("/landings/5");
    expect(entityHref("sources", 9)).toBe("/sources/9");
  });

  it("returns null for empty / sentinel ids so callers render plain text", () => {
    for (const id of [null, undefined, "", "   ", "0", "undefined", "null"]) {
      expect(entityHref("offers", id)).toBeNull();
    }
  });

  it("encodes ids so a URL-shaped value cannot break the route", () => {
    expect(entityHref("offers", "a/b c")).toBe("/offers/a%2Fb%20c");
  });

  it("builds create hrefs from the same entity path", () => {
    expect(entityCreateHref("offers")).toBe("/offers/new");
    expect(entityCreateHref("campaigns")).toBe("/campaigns/new");
  });
});

describe("logEntityForColumn", () => {
  it("maps only entity-bearing log columns", () => {
    expect(logEntityForColumn("campaignId")).toBe("campaigns");
    expect(logEntityForColumn("flowId")).toBe("flows");
    expect(logEntityForColumn("offerId")).toBe("offers");
    expect(logEntityForColumn("landingId")).toBe("landings");
    expect(logEntityForColumn("sourceId")).toBe("sources");
    expect(logEntityForColumn("clickId")).toBeUndefined();
    expect(logEntityForColumn("country")).toBeUndefined();
  });
});

describe("filteredListHref", () => {
  it("builds encoded list filter links and rejects empty ids", () => {
    expect(filteredListHref("/offers", "network", 3)).toBe("/offers?network=3");
    expect(filteredListHref("/campaigns", "group", "a b")).toBe("/campaigns?group=a%20b");
    expect(filteredListHref("/offers", "network", "")).toBeNull();
    expect(filteredListHref("/offers", "network", null)).toBeNull();
  });
});

describe("dimensionEntity", () => {
  it("maps report entity dimensions to their entity, non-entity dims to undefined", () => {
    expect(dimensionEntity("campaignId")).toBe("campaigns");
    expect(dimensionEntity("offerId")).toBe("offers");
    expect(dimensionEntity("flowId")).toBe("flows");
    expect(dimensionEntity("landingId")).toBe("landings");
    expect(dimensionEntity("sourceId")).toBe("sources");
    expect(dimensionEntity("country")).toBeUndefined();
    expect(dimensionEntity("subId1")).toBeUndefined();
  });
});

describe("EntityRefLink", () => {
  const render = (props: Parameters<typeof EntityRefLink>[0]) =>
    renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(EntityRefLink, props)));

  it("renders a real anchor to the entity editor with the supplied label", () => {
    const html = render({ entity: "offers", id: 42, label: "My Offer" });
    expect(html).toContain('href="/offers/42"');
    expect(html).toContain('data-entity-ref="offers"');
    expect(html).toContain("My Offer");
    expect(html).toContain("tc-entity-ref");
  });

  it("falls back to the id when no label is supplied", () => {
    expect(render({ entity: "campaigns", id: 7 })).toContain(">7<");
  });

  it("renders plain text (no anchor) when the id is empty, avoiding dead links", () => {
    const html = render({ entity: "offers", id: "", label: "Missing" });
    expect(html).not.toContain("<a");
    expect(html).toContain("Missing");
  });

  it("honours an explicit `to` override (e.g. a filtered list)", () => {
    const html = render({ entity: "offers", id: 3, label: "3", to: "/offers?network=3" });
    expect(html).toContain('href="/offers?network=3"');
  });
});
