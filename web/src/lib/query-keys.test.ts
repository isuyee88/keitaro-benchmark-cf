import { describe, expect, it } from "vitest";
import { queryKeys } from "./query-keys";

describe("queryKeys single source", () => {
  it("builds entity list keys with the Mantine param object", () => {
    const params = { sort: "created_at", order: "desc" as const, page: 0, pageSize: 25 };
    expect(queryKeys.entities.list("campaigns", params)).toEqual(["entities", "campaigns", "mantine", params]);
  });

  it("adds session identity to entity detail keys only when supplied", () => {
    expect(queryKeys.entities.detail("offers", "o1")).toEqual(["entity", "offers", "o1"]);
    expect(queryKeys.entities.detail("offers", "o1", "session-x")).toEqual(["entity", "offers", "o1", "session-x"]);
  });

  it("keeps per-observation revision in click and conversion log keys", () => {
    const base = {
      since: "s",
      until: "u",
      filters: [],
      pageSize: 25,
      cursor: undefined,
      page: 0,
      sort: null,
      revision: "rev-1",
    };
    expect(queryKeys.logs.clicks(base)).toEqual(["clicks", "s", "u", [], 25, undefined, 0, null, "rev-1"]);
    expect(queryKeys.logs.conversions({ ...base, contextSnapshotIso: "ctx" })).toEqual([
      "conversions",
      "s",
      "u",
      [],
      25,
      undefined,
      0,
      null,
      "ctx",
      "rev-1",
    ]);
  });

  it("keeps the maintenance window revision in every maintenance key", () => {
    expect(queryKeys.logs.maintenance.rollupStatus("rev", 0, undefined, "q", "error")).toEqual([
      "rollup-status",
      "maintenance",
      "rev",
      0,
      undefined,
      "q",
      "error",
    ]);
    expect(queryKeys.logs.maintenance.systemAdminLogs("rev", 1, { before: "x" }, "", "")).toEqual([
      "system-admin-logs",
      "maintenance",
      "rev",
      1,
      { before: "x" },
      "",
      "",
    ]);
    expect(queryKeys.logs.maintenance.receivedPostbacks("rev", 0, undefined, "q")).toEqual([
      "maintenance-received",
      "rev",
      0,
      undefined,
      "q",
    ]);
    expect(queryKeys.logs.maintenance.traffic("rev", 0, undefined, "q")).toEqual([
      "maintenance-traffic",
      "rev",
      0,
      undefined,
      "q",
    ]);
  });

  it("builds the s2s default key and the session me key from the same factory", () => {
    expect(queryKeys.logs.s2sDefault()).toEqual([
      "s2s-logs",
      "queue",
      { since: "", until: "", entity_type: "", entity_id: "", state: "" },
      null,
    ]);
    expect(queryKeys.session.me("id-1")).toEqual(["session", "me", "id-1"]);
  });

  it("builds dashboard standalone keys from the same factory", () => {
    expect(queryKeys.dashboard.all()).toEqual(["dash"]);
    expect(queryKeys.dashboard.campaigns()).toEqual(["dash", "campaigns"]);
    expect(queryKeys.dashboard.summary("s", "u", "c")).toEqual(["dash", "summary", "s", "u", "c"]);
    expect(queryKeys.dashboard.series("hour", "s", "u", "c")).toEqual(["dash", "series", "hour", "s", "u", "c"]);
    expect(queryKeys.dashboard.compareSeries("hour", "cs", "s", "c")).toEqual([
      "dash",
      "compare-series",
      "hour",
      "cs",
      "s",
      "c",
    ]);
    expect(queryKeys.dashboard.recent("s", "u", "c")).toEqual(["dash", "recent", "s", "u", "c"]);
    expect(queryKeys.dashboard.panel("country", "s", "u", "c")).toEqual(["dash", "panel", "country", "s", "u", "c"]);
  });

  it("builds the integrations CAPI status key", () => {
    expect(queryKeys.integrations.capiStatus()).toEqual(["integrations", "capi"]);
  });

  it("builds relation list keys with identity only for session-scoped entities", () => {
    const params = { search: "q", campaignId: "c1", state: "active" };
    expect(queryKeys.entities.relationList("flows", params)).toEqual(["entities", "flows", "relation", params]);
    expect(queryKeys.entities.relationList("offers", { ...params, identity: "session-a" })).toEqual([
      "entities",
      "offers",
      "relation",
      { ...params, identity: "session-a" },
    ]);
  });
});
