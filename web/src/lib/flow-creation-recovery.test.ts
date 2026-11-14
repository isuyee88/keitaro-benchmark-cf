import { describe, expect, it } from "vitest";
import {
  clearFlowCreationRecovery,
  inlineFlowCreationScope,
  readFlowCreationRecovery,
  saveFlowCreationRecovery,
  standaloneFlowCreationScope,
} from "./flow-creation-recovery";

const payload = {
  create_request_id: "0db2616c-d5fa-42a4-8738-07b755e1319d",
  campaign_id: "1",
  name: "Recovered Flow",
  monitoring_tasks: [],
  rows: [],
  landing_pool: [],
  offer_pool: [],
};

function storage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

describe("scoped submitted Flow creation recovery", () => {
  it("constructs stable scopes independently of the standalone form Campaign", () => {
    expect(standaloneFlowCreationScope()).toBe("standalone");
    expect(inlineFlowCreationScope("1")).toBe("inline:1");
    expect(() => inlineFlowCreationScope("")).toThrow(/scope/i);
    expect(() => inlineFlowCreationScope("1:other")).toThrow(/scope/i);
  });

  it("uses v2 keys and isolates standalone and inline requests for the same Campaign", () => {
    const store = storage();
    saveFlowCreationRecovery("standalone", payload, store);
    const inlinePayload = { ...payload, name: "Inline pending request" };
    saveFlowCreationRecovery("inline:1", inlinePayload, store);
    expect([...store.data.keys()].sort()).toEqual(["flow-creation:v2:inline:1", "flow-creation:v2:standalone"]);
    expect(readFlowCreationRecovery("standalone", store)).toMatchObject({ payload, error: "" });
    expect(readFlowCreationRecovery("inline:1", store)).toMatchObject({ payload: inlinePayload, error: "" });
    expect(readFlowCreationRecovery("inline:2", store)).toEqual({ payload: null, error: "" });
  });

  it.each([null, "1", "2"])("standalone preserves the submitted Campaign %s without rekeying it", (campaign_id) => {
    const store = storage();
    const submitted = { ...payload, campaign_id };
    const submissionId = saveFlowCreationRecovery("standalone", submitted, store);
    expect(readFlowCreationRecovery("standalone", store)).toMatchObject({
      payload: submitted,
      error: "",
      submissionId,
    });
    expect(store.data.size).toBe(1);
  });

  it.each([null, "2"])("inline rejects Campaign %s mismatching the scope before writing", (campaign_id) => {
    const store = storage();
    expect(() => saveFlowCreationRecovery("inline:1", { ...payload, campaign_id }, store)).toThrow(/scope|Campaign/i);
    expect(store.data.size).toBe(0);
  });

  it.each(["", "1", "inline:", "inline: 1", "inline:1:other", "other"])(
    "fails closed for unsupported recovery scope %s",
    (scope) => {
      const store = storage();
      expect(() => saveFlowCreationRecovery(scope, payload, store)).toThrow(/scope/i);
      expect(readFlowCreationRecovery(scope, store).error).not.toBe("");
      expect(store.data.size).toBe(0);
    },
  );

  it.each([payload.create_request_id, "c0397c57-1c3c-4d3a-a3f9-2171f1fb3d91"])(
    "clears only the expected request and submission when a late callback carries request %s",
    (nextRequestId) => {
      const store = storage();
      const firstSubmission = saveFlowCreationRecovery("inline:1", payload, store);
      const nextPayload = { ...payload, create_request_id: nextRequestId };
      const nextSubmission = saveFlowCreationRecovery("inline:1", nextPayload, store);
      clearFlowCreationRecovery(
        "inline:1",
        { requestId: payload.create_request_id, submissionId: firstSubmission },
        store,
      );
      expect(readFlowCreationRecovery("inline:1", store)).toMatchObject({ payload: nextPayload, error: "" });
      clearFlowCreationRecovery("inline:1", { requestId: nextRequestId, submissionId: nextSubmission }, store);
      expect(readFlowCreationRecovery("inline:1", store)).toEqual({ payload: null, error: "" });
    },
  );

  it.each([
    "bad json",
    "[]",
    JSON.stringify({ version: 1, scope: "inline:1", payload, submissionId: "old" }),
    JSON.stringify({ version: 2, scope: "inline:2", payload, submissionId: "copied" }),
    JSON.stringify({
      version: 2,
      scope: "inline:1",
      payload: { ...payload, campaign_id: "2" },
      submissionId: "mismatch",
    }),
    JSON.stringify({ version: 2, scope: "inline:1", payload, submissionId: "" }),
    JSON.stringify({
      version: 2,
      scope: "inline:1",
      payload: { ...payload, monitoring_tasks: [null] },
      submissionId: "broken",
    }),
  ])("keeps corrupt records intact and blocks silent recovery for %s", (raw) => {
    const store = storage();
    const key = "flow-creation:v2:inline:1";
    store.setItem(key, raw);
    expect(readFlowCreationRecovery("inline:1", store)).toMatchObject({
      payload: null,
      error: expect.stringContaining("could not be restored"),
    });
    clearFlowCreationRecovery("inline:1", { requestId: payload.create_request_id, submissionId: "broken" }, store);
    expect(store.getItem(key)).toBe(raw);
  });

  it("rejects malformed task enums and never overwrites a valid pending recovery with invalid input", () => {
    const store = storage();
    saveFlowCreationRecovery("inline:1", payload, store);
    const before = [...store.data.entries()];
    expect(() =>
      saveFlowCreationRecovery(
        "inline:1",
        {
          ...payload,
          monitoring_tasks: [
            {
              target_type: "unknown",
              target_value: "https://example.org/",
              condition_type: "always",
              condition_value: null,
              action_type: "do_nothing",
              action_value: null,
              alternative_urls: "",
              scan_page: 0,
              interval_minutes: 1,
              state: "paused",
            },
          ],
        },
        store,
      ),
    ).toThrow();
    expect([...store.data.entries()]).toEqual(before);
  });

  it("does not clear a malformed payload even when both callback identifiers match", () => {
    const store = storage();
    const submissionId = saveFlowCreationRecovery("inline:1", payload, store);
    const key = "flow-creation:v2:inline:1";
    const corrupt = JSON.stringify({
      version: 2,
      scope: "inline:1",
      payload: { ...payload, rows: [null] },
      submissionId,
    });
    store.setItem(key, corrupt);
    clearFlowCreationRecovery("inline:1", { requestId: payload.create_request_id, submissionId }, store);
    expect(store.getItem(key)).toBe(corrupt);
    expect(readFlowCreationRecovery("inline:1", store).error).toContain("could not be restored");
  });

  it("fails before submission when storage cannot write and reports unreadable storage", () => {
    const unavailable = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readFlowCreationRecovery("standalone", unavailable).error).toContain("storage is unavailable");
    expect(() => saveFlowCreationRecovery("standalone", payload, unavailable)).toThrow("No new request was sent");
    expect(() =>
      clearFlowCreationRecovery(
        "standalone",
        { requestId: payload.create_request_id, submissionId: "old" },
        unavailable,
      ),
    ).not.toThrow();
  });
});
