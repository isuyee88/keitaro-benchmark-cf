import { describe, expect, it } from "vitest";
import { DEFAULT_QUIZ_CONFIG } from "../../../shared/quiz-schema";
import {
  addQuizOption,
  addQuizResult,
  addQuizStep,
  removeQuizOption,
  removeQuizResult,
  removeQuizStep,
  updateQuizOptionField,
  updateQuizResultField,
  updateQuizStepField,
} from "./puck-quiz-helpers";

describe("web/src/lib/puck-quiz-helpers", () => {
  it("adds, updates, and removes steps while preserving at least 1 step", () => {
    const added = addQuizStep(DEFAULT_QUIZ_CONFIG.steps);
    expect(added).toHaveLength(DEFAULT_QUIZ_CONFIG.steps.length + 1);
    const updated = updateQuizStepField(added, added.length - 1, "question", "Updated Q?");
    expect(updated[updated.length - 1].question).toBe("Updated Q?");
    const removed = removeQuizStep(updated, updated.length - 1);
    expect(removed).toHaveLength(DEFAULT_QUIZ_CONFIG.steps.length);
    // Never remove the last remaining step
    const single = [DEFAULT_QUIZ_CONFIG.steps[0]];
    expect(removeQuizStep(single, 0)).toHaveLength(1);
  });

  it("adds, updates, and removes options inside a step while preserving at least 1 option", () => {
    const base = DEFAULT_QUIZ_CONFIG.steps[0].options;
    const added = addQuizOption(base, 0, "pro");
    expect(added).toHaveLength(base.length + 1);
    expect(added[added.length - 1].resultKey).toBe("pro");
    const updated = updateQuizOptionField(added, added.length - 1, "weight", 3);
    expect(updated[updated.length - 1].weight).toBe(3);
    const removed = removeQuizOption(updated, updated.length - 1);
    expect(removed).toHaveLength(base.length);
    expect(removeQuizOption([base[0]], 0)).toHaveLength(1);
  });

  it("adds, updates, and removes results while preserving at least 1 result", () => {
    const base = DEFAULT_QUIZ_CONFIG.results;
    const added = addQuizResult(base);
    expect(added).toHaveLength(base.length + 1);
    const updated = updateQuizResultField(added, added.length - 1, "offerId", "99");
    expect(updated[updated.length - 1].offerId).toBe("99");
    const removed = removeQuizResult(updated, updated.length - 1);
    expect(removed).toHaveLength(base.length);
    expect(removeQuizResult([base[0]], 0)).toHaveLength(1);
  });
});
