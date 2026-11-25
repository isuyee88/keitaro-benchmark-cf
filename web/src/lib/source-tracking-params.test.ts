import { describe, expect, it } from "vitest";
import { appendSourceParams, sourceParamRows, sourceParamMapping } from "./source-tracking-params";

describe("source tracking params", () => {
  it("parses template rows and drops invalid, removed and duplicate names", () => {
    const raw = JSON.stringify([
      { name: "sub_id_1", value: "{zoneid}" },
      { name: "external_id", value: "{clickid}" },
      { name: "sub_id_12", value: "{removed}" },
      { name: "", value: "{x}" },
      { name: "bad name", value: "{x}" },
      { name: "sub_id_1", value: "{dup}" },
      { name: "cost", value: "" },
    ]);
    expect(sourceParamRows(raw)).toEqual([
      { name: "sub_id_1", value: "{zoneid}" },
      { name: "external_id", value: "{clickid}" },
    ]);
    expect(sourceParamRows("not json")).toEqual([]);
    expect(sourceParamRows("")).toEqual([]);
    expect(sourceParamRows(null)).toEqual([]);
  });

  it("appends macros with literal braces and keeps existing params and fragment", () => {
    const rows = [
      { name: "sub_id_1", value: "{zoneid}" },
      { name: "external_id", value: "{{ad.id}}" },
      { name: "k", value: "a b&c" },
    ];
    expect(appendSourceParams("https://t.example/c/abc", rows)).toBe(
      "https://t.example/c/abc?sub_id_1={zoneid}&external_id={{ad.id}}&k=a%20b%26c",
    );
    expect(appendSourceParams("https://t.example/c/abc?k=1#top", rows)).toBe(
      "https://t.example/c/abc?k=1&sub_id_1={zoneid}&external_id={{ad.id}}#top",
    );
  });

  it("returns the base link unchanged without rows or with an invalid base", () => {
    expect(appendSourceParams("https://t.example/c/abc", [])).toBe("https://t.example/c/abc");
    expect(appendSourceParams("", [{ name: "a", value: "{b}" }])).toBe("");
    expect(appendSourceParams("not a url", [{ name: "a", value: "{b}" }])).toBe("not a url");
  });
});

describe("source parameter to sub id mapping (B1/A5)", () => {
  it("maps a source parameter to the canonical field that aliases it", () => {
    expect(sourceParamMapping([{ name: "t1", value: "{zoneid}" }], { sub_id_1: ["t1"] })).toEqual([
      { name: "t1", field: "Sub ID 1" },
    ]);
  });

  it("marks unmapped parameters", () => {
    expect(sourceParamMapping([{ name: "x", value: "{v}" }], {})).toEqual([{ name: "x", field: null }]);
  });

  it("recognizes canonical names and JSON-string aliases", () => {
    expect(sourceParamMapping([{ name: "sub_id_2", value: "{v}" }], {})).toEqual([
      { name: "sub_id_2", field: "Sub ID 2" },
    ]);
    expect(sourceParamMapping([{ name: "t3", value: "{v}" }], '{"sub_id_3":["t3"]}')).toEqual([
      { name: "t3", field: "Sub ID 3" },
    ]);
  });
});
