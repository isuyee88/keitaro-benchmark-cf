// help.test.ts —— 站内帮助映射数据完整性（#52：帮助入口必须落到存在的内容）。
import { describe, expect, it } from "vitest";

import { entityHelpTopic, HELP_MENU, HELP_TOPICS } from "./help";

describe("#52 help topics", () => {
  it("gives every header menu entry a topic that has in-app content", () => {
    for (const entry of HELP_MENU) {
      expect(HELP_TOPICS[entry.topic]).toBeDefined();
      expect(HELP_TOPICS[entry.topic].paragraphs.length).toBeGreaterThan(0);
    }
  });

  it("maps every known entity to a help topic with content", () => {
    for (const entity of ["campaigns", "offers", "landings", "sources", "networks", "domains", "flows", "groups"]) {
      const topic = entityHelpTopic(entity);
      expect(HELP_TOPICS[topic].paragraphs.length).toBeGreaterThan(0);
    }
  });

  it("falls back to a topic with content for unknown names", () => {
    expect(HELP_TOPICS[entityHelpTopic("unknown-entity")].paragraphs.length).toBeGreaterThan(0);
  });
});
