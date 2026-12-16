import { describe, expect, it } from "vitest";
import { modularContentSchema } from "../../../shared/landing-modular";
import { createDefaultBlock } from "../../../shared/landing-presets";
import {
  countRoutingRules,
  detectInitialLandingContentMode,
  modularContentToPuckData,
  puckDataToModularContent,
} from "./puck-landing-adapter";

describe("puck-landing-adapter", () => {
  it("round-trips ModularContent through Puck Data without losing block props or settings", () => {
    const original = modularContentSchema.parse({
      theme: "dark-fintech",
      blocks: [
        { ...createDefaultBlock("hero", "blk_hero_1"), enabled: true, label: "Main Hero" },
        { ...createDefaultBlock("offer_box", "blk_offer_2"), enabled: false, label: "Hidden Offer" },
      ],
      floating: { stickyBarEnabled: true, stickyBarText: "Claim Bonus" },
      tracking: { metaPixelId: "px-123" },
    });

    const puckData = modularContentToPuckData(original);
    expect((puckData.root?.props as { theme?: string } | undefined)?.theme).toBe("dark-fintech");
    expect(puckData.content).toHaveLength(2);
    expect(puckData.content[0]?.props.id).toBe("blk_hero_1");
    expect(puckData.content[1]?.props.enabled).toBe(false);

    const restored = puckDataToModularContent(puckData, original);
    expect(restored.theme).toBe("dark-fintech");
    expect(restored.blocks).toHaveLength(2);
    expect(restored.blocks[0]?.id).toBe("blk_hero_1");
    expect(restored.blocks[0]?.enabled).toBe(true);
    expect(restored.blocks[1]?.enabled).toBe(false);
    expect(restored.blocks[1]?.label).toBe("Hidden Offer");
    expect(restored.floating?.stickyBarEnabled).toBe(true);
    expect(restored.tracking?.metaPixelId).toBe("px-123");
  });

  it("counts routing rules safely", () => {
    expect(countRoutingRules("")).toBe(0);
    expect(countRoutingRules("invalid-json")).toBe(0);
    expect(countRoutingRules('[{"id":"r1"},{"id":"r2"}]')).toBe(2);
  });

  it("detects initial content mode from saved fields", () => {
    expect(detectInitialLandingContentMode('{"theme":"rehub-green","blocks":[]}', "")).toBe("rich");
    expect(detectInitialLandingContentMode("", "<h1>Hello</h1>")).toBe("html");
    expect(detectInitialLandingContentMode("", "")).toBe("rich");
  });
});
