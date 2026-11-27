import { describe, expect, it } from "vitest";
import { creationAttachCampaignId } from "./use-flow-creation";

// C3：只有「从 Campaign 内新建且提交体不带 campaign_id」时才需要补一次 attach。
describe("creationAttachCampaignId", () => {
  it("returns the Campaign id when an inline creation carries no campaign_id", () => {
    expect(creationAttachCampaignId("inline:42", null)).toBe("42");
    expect(creationAttachCampaignId("inline:42", undefined)).toBe("42");
  });

  it("does nothing when the payload already carries campaign_id (backend auto-links)", () => {
    expect(creationAttachCampaignId("inline:42", "42")).toBeNull();
  });

  it("ignores standalone creation and missing scopes", () => {
    expect(creationAttachCampaignId("standalone", null)).toBeNull();
    expect(creationAttachCampaignId(null, null)).toBeNull();
    expect(creationAttachCampaignId("inline:", null)).toBeNull();
  });
});
