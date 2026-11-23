// #446：shadow / enforce / 阈值 / kill switch 四档行为。
import { describe, it, expect } from "vitest";
import { enforceBotDecision } from "./bot-evidence";

describe("bot enforcement decision", () => {
  it("shadow never changes the decision, however high the score", () => {
    expect(enforceBotDecision(false, { score: 100 }, { evidenceMode: "shadow", evidenceThreshold: 70 }, false)).toEqual(
      {
        isBot: false,
        enforced: false,
      },
    );
  });

  it("enforce marks a click as Bot at or above the threshold", () => {
    expect(enforceBotDecision(false, { score: 70 }, { evidenceMode: "enforce", evidenceThreshold: 70 }, false)).toEqual(
      {
        isBot: true,
        enforced: true,
      },
    );
    expect(enforceBotDecision(false, { score: 69 }, { evidenceMode: "enforce", evidenceThreshold: 70 }, false)).toEqual(
      {
        isBot: false,
        enforced: false,
      },
    );
  });

  it("kill switch forces shadow even when enforce is configured", () => {
    expect(enforceBotDecision(false, { score: 100 }, { evidenceMode: "enforce", evidenceThreshold: 70 }, true)).toEqual(
      {
        isBot: false,
        enforced: false,
      },
    );
  });

  it("keeps an already-detected Bot without claiming enforcement", () => {
    expect(enforceBotDecision(true, { score: 10 }, { evidenceMode: "enforce", evidenceThreshold: 70 }, false)).toEqual({
      isBot: true,
      enforced: false,
    });
  });

  it("defaults to shadow when settings are absent", () => {
    expect(enforceBotDecision(false, { score: 100 }, {}, false)).toEqual({ isBot: false, enforced: false });
  });
});
