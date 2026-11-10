import { describe, expect, it } from "vitest";
import { FLOW_ACTION_TYPES, resolveFlowTarget } from "../../shared/flow-schema";
import { flowSchema } from "./entities";
import { toFlowConfig } from "./flow-config";
import { flowSchemaFormError, flowSchemaPayload } from "../../web/src/lib/flow-schema-form";

describe("Send to Campaign shared boundary contract", () => {
  const action = { action_type: "send_to_campaign", action_payload: "42", campaign_id: "1" };

  it("recognizes and publishes the transfer action without requiring an Offer", () => {
    expect(FLOW_ACTION_TYPES).toContain("send_to_campaign");
    expect(resolveFlowTarget({ actionType: action.action_type }, "https://tracker.test")).toEqual({
      mode: "action",
      actionType: "send_to_campaign",
    });
    expect(toFlowConfig({ id: 7, ...action })).toMatchObject({ actionType: "send_to_campaign", actionPayload: "42" });
  });

  it("round-trips a target Campaign as the action payload and normalizes surrounding whitespace", () => {
    expect(flowSchema.parse({ name: "Transfer", ...action })).toMatchObject(action);
    expect(flowSchema.safeParse({ name: "Transfer", ...action, action_payload: " 42 " }).success).toBe(true);
    expect(flowSchemaPayload({ ...action, action_payload: " 42 " }, [], "action")).toMatchObject({
      action_type: "send_to_campaign",
      action_payload: "42",
      offer_id: null,
      landing_id: null,
      rows: [],
    });
    expect(flowSchemaFormError("action", action)).toBe("");
  });

  it.each([null, "", "0", "-1", "01", "1.5", "1e2", "https://target.test", "1' OR 1=1", "12345678901234567890"])(
    "rejects a malformed target at both API and form boundaries: %j",
    (action_payload) => {
      expect(flowSchema.safeParse({ name: "Transfer", ...action, action_payload }).success).toBe(false);
      expect(flowSchemaFormError("action", { ...action, action_payload })).toContain("Campaign");
    },
  );

  it("rejects self transfer at the API and form boundaries", () => {
    const self = { ...action, action_payload: "1" };
    expect(flowSchema.safeParse({ name: "Transfer", ...self }).success).toBe(false);
    expect(flowSchemaFormError("action", self)).toContain("different Campaign");
  });

  it("keeps content Action bytes unchanged and removes transfer data when leaving Action mode", () => {
    const content = { name: "Text", action_type: "show_text", action_payload: "  42  " };
    expect(flowSchema.parse(content).action_payload).toBe("  42  ");
    expect(flowSchemaPayload(content, [], "action").action_payload).toBe("  42  ");
    expect(flowSchemaPayload(action, [], "landings")).toMatchObject({ action_type: null, action_payload: null });
  });
});
